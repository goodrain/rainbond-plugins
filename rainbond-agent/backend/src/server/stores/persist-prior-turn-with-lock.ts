import type { ChatMessage } from "../../llm/types.js";
import {
  estimateCompactionTokens,
  type CompactionContext,
  type CompactionOutcome,
  type CompactionService,
} from "../runtime/compaction.js";
import { capPriorTurnMessages } from "../runtime/prior-turn-history.js";
import {
  applyMessageUpdate,
  computeMessageChars,
  type SessionRecord,
  type SessionStore,
} from "./session-store.js";

/**
 * Writes priorTurnMessages for a completed turn, with two responsibilities:
 *
 * 1. Post-turn compaction: if a CompactionService is wired, runs
 *    compactIfNeeded() synchronously before the DB write. Compaction happens
 *    AFTER the LLM has already streamed its response to the user, so it adds
 *    no latency to the response itself.  Because we own the write at this
 *    point there is no race condition — the old pre-turn async/sync_forced
 *    paths and their optimistic-lock losses are eliminated.
 *
 * 2. Optimistic-lock write: the 409 chain keeps one run active at a time, but
 *    recovery-cron sweeps can still race.  updateWithVersion retries once on
 *    conflict, then falls back to a raw update so the turn's history is never
 *    dropped.
 */
export type PersistOutcome =
  | "wrote"
  | "wrote_after_retry"
  | "fallback_after_conflicts"
  | "missing_session"
  | "stale_session";

export interface PersistPriorTurnInput {
  sessionStore: SessionStore;
  sessionId: string;
  tenantId: string;
  enterpriseId?: string;
  sourceSystem?: string;
  runId?: string;
  completedMessages: ChatMessage[];
  compactionService?: CompactionService | null;
  logger?: { warn?: (msg: string, ctx?: Record<string, unknown>) => void };
}

export async function persistPriorTurnWithLock(
  input: PersistPriorTurnInput
): Promise<PersistOutcome> {
  const {
    sessionStore,
    sessionId,
    tenantId,
    enterpriseId,
    sourceSystem,
    runId,
    completedMessages,
    compactionService,
    logger,
  } = input;

  const initialSession = await sessionStore.getById(sessionId, tenantId);
  if (!initialSession) return "missing_session";
  if (!isCurrentRun(initialSession, runId)) return "stale_session";

  // Step 1: run compaction after the LLM response, before persisting. A
  // completed event is deferred until one of the writes below succeeds.
  const compResult = compactionService
    ? await compactionService.compactIfNeeded(completedMessages, {
        sessionId,
        tenantId,
        enterpriseId,
        sourceSystem,
      })
    : null;

  const candidateMessages = compResult?.messages ?? completedMessages;
  const messagesToSave = compResult?.didCompact
    ? candidateMessages
    : capPriorTurnMessages(candidateMessages);
  const compactionContext: CompactionContext = {
    sessionId,
    tenantId,
    enterpriseId,
    sourceSystem,
  };

  // Step 2: fetch fresh session for optimistic lock + compactionCount.
  // Fetch AFTER compaction so the lock timestamp reflects the latest state.
  const session = await sessionStore.getById(sessionId, tenantId);
  if (!session) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_missing_before_persist"
    );
    return "missing_session";
  }
  if (!isCurrentRun(session, runId)) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_changed_before_persist"
    );
    return "stale_session";
  }

  const buildPatch = (s: SessionRecord): Partial<SessionRecord> => ({
    priorTurnMessages: messagesToSave,
    priorTurnChars: computeMessageChars(messagesToSave),
    priorTurnTokenEstimate: estimateCompactionTokens(messagesToSave),
    ...(compResult?.didCompact
      ? {
          compactionState: "compacted" as const,
          priorTurnMessagesRaw: compResult.rawMessages,
          compactionCount: (s.compactionCount ?? 0) + 1,
        }
      : {}),
  });

  // Step 3: write with optimistic lock; retry once on conflict.
  const wroteFirst = await sessionStore.updateWithVersion(
    sessionId,
    tenantId,
    session.updatedAt,
    buildPatch(session)
  );
  if (wroteFirst) {
    await reportPersisted(compactionService, compResult, compactionContext);
    return "wrote";
  }

  const second = await sessionStore.getById(sessionId, tenantId);
  if (!second) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_missing_during_persist_retry"
    );
    return "missing_session";
  }
  if (!isCurrentRun(second, runId)) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_changed_during_persist_retry"
    );
    return "stale_session";
  }
  const wroteSecond = await sessionStore.updateWithVersion(
    sessionId,
    tenantId,
    second.updatedAt,
    buildPatch(second)
  );
  if (wroteSecond) {
    await reportPersisted(compactionService, compResult, compactionContext);
    return "wrote_after_retry";
  }

  logger?.warn?.(
    "persistPriorTurnWithLock: optimistic lock conflict twice, falling back to raw update",
    { sessionId, tenantId }
  );
  const third = await sessionStore.getById(sessionId, tenantId);
  if (!third) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_missing_before_persist_fallback"
    );
    return "missing_session";
  }
  if (!isCurrentRun(third, runId)) {
    await reportPersistenceFailed(
      compactionService,
      compResult,
      compactionContext,
      "session_changed_before_persist_fallback"
    );
    return "stale_session";
  }
  await sessionStore.update(applyMessageUpdate(third, messagesToSave, buildPatch(third)));
  await reportPersisted(compactionService, compResult, compactionContext);
  return "fallback_after_conflicts";
}

function isCurrentRun(session: SessionRecord, runId: string | undefined): boolean {
  return (
    !session.clearedAt &&
    (!runId || !session.latestRunId || session.latestRunId === runId)
  );
}

async function reportPersisted(
  service: CompactionService | null | undefined,
  outcome: CompactionOutcome | null,
  context: CompactionContext
): Promise<void> {
  if (!outcome?.didCompact || !service?.reportPersisted) return;
  await service.reportPersisted(outcome, context);
}

async function reportPersistenceFailed(
  service: CompactionService | null | undefined,
  outcome: CompactionOutcome | null,
  context: CompactionContext,
  reason: string
): Promise<void> {
  if (!outcome?.didCompact || !service?.reportPersistenceFailed) return;
  await service.reportPersistenceFailed(outcome, context, reason);
}
