import { truncateOnAbort } from "./truncate-on-abort.js";
import { applyMessageUpdate } from "../stores/session-store.js";
import type { RunStore, RunRecordStatus } from "../stores/run-store.js";
import type { SessionStore } from "../stores/session-store.js";

/**
 * Error message stamped on runs cancelled through the user-initiated
 * "force clear" affordance (the 409 conflict panel's "强制清除并重发").
 * Distinct from the recovery cron's `recovered_after_process_crash` /
 * `recovered_from_stuck_run` so telemetry can tell apart an operator/
 * user force-clear from an automatic background reap.
 */
export const FORCE_CANCEL_REASON = "force_cancelled_by_user";

const TERMINAL_STATUSES: ReadonlySet<RunRecordStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

export interface ForceCancelDeps {
  runStore: RunStore;
  sessionStore: SessionStore;
  /**
   * Optional best-effort graceful stop. When the run's executor is still
   * alive on this process, this should signal its AbortController so the
   * in-flight LLM/MCP fetch is interrupted before we force-write the
   * terminal status (saves the loop from spending another LLM call). For
   * a zombie run (executor process gone) this is a no-op beyond persisting
   * `cancel_requested`; the durable terminal write below is what unlocks
   * the session either way.
   */
  requestAbort?: (runId: string, tenantId: string) => Promise<unknown>;
}

export type ForceCancelOutcome =
  | { outcome: "run_not_found" }
  | { outcome: "already_terminal"; status: RunRecordStatus }
  | { outcome: "cancelled" };

/**
 * Synchronously force-cancel a wedged or active run so the session
 * unlocks immediately instead of waiting 10–15 minutes for the recovery
 * cron. Runs the SAME truncation protocol as `recoverStaleAborts`
 * (truncateOnAbort with `before_tool` + clear pending continuation slots)
 * before flipping the run to `cancelled` — a bare status flip would leave
 * `priorTurnMessages` with orphan tool_calls and make the next
 * Anthropic-provider call return 400.
 *
 * Idempotent: a run already in a terminal state is reported as
 * `already_terminal` and never rewritten.
 */
export async function forceCancelRun(
  deps: ForceCancelDeps,
  params: {
    sessionId: string;
    runId: string;
    tenantId: string;
    reason?: string;
  }
): Promise<ForceCancelOutcome> {
  const run = await deps.runStore.getById(params.runId, params.tenantId);
  if (!run || run.sessionId !== params.sessionId) {
    return { outcome: "run_not_found" };
  }
  if (TERMINAL_STATUSES.has(run.status)) {
    return { outcome: "already_terminal", status: run.status };
  }

  // Graceful stop of any live loop on this pod (interrupts its in-flight
  // fetch + persists cancel_requested). Best-effort: the durable terminal
  // write below is the source of truth, so a missing registry or a DB
  // hiccup here must not block the unlock.
  if (deps.requestAbort) {
    try {
      await deps.requestAbort(params.runId, params.tenantId);
    } catch {
      // intentionally swallowed — see above
    }
  }

  const reason = params.reason ?? FORCE_CANCEL_REASON;
  const finishedAt = new Date().toISOString();
  const session = await deps.sessionStore.getById(
    params.sessionId,
    params.tenantId
  );

  // Mark the run terminal. New object, never mutate the fetched record.
  await deps.runStore.update({
    ...run,
    status: "cancelled",
    cancelRequested: true,
    finishedAt,
    errorMessage: run.errorMessage ?? reason,
  });

  // When the session is still live, run the truncation protocol and clear
  // the pending continuation/action slots so the next message starts from
  // a clean state. A cleared/hard-deleted session has no message state to
  // repair — terminating the run row above already unlocks it.
  if (session) {
    const truncated = truncateOnAbort(
      session.priorTurnMessages ?? [],
      "before_tool"
    );
    await deps.sessionStore.update({
      ...applyMessageUpdate(session, truncated, {
        pendingLlmContinuation: undefined,
        pendingWorkflowAction: undefined,
      }),
      updatedAt: finishedAt,
    });
  }

  return { outcome: "cancelled" };
}
