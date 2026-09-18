import { truncateOnAbort } from "./truncate-on-abort.js";
import { applyMessageUpdate } from "../stores/session-store.js";
import {
  performAsyncHardDelete,
  type ClearWorkerDeps,
} from "./clear-worker.js";
import type { RunRecordStatus } from "../stores/run-store.js";

export interface RecoveryDeps extends ClearWorkerDeps {}

export interface RecoveryCronOptions {
  /**
   * How often the cron runs. Default 5 minutes.
   */
  intervalMs?: number;
  /**
   * Stale abort cutoff. Runs whose `cancel_requested = 1` were set before
   * this many ms ago AND whose status is still running/waiting_approval
   * are assumed to belong to a crashed executor and get force-cancelled
   * after re-running the truncation protocol. Default 10 minutes.
   */
  staleAbortMs?: number;
  /**
   * Stale clear cutoff. Sessions soft-deleted longer ago than this are
   * hard-deleted by the cron (in case the controller crashed between
   * `markCleared` and the worker dispatch). Default 1 hour.
   */
  staleClearMs?: number;
  /**
   * Status backfill cutoff. Runs whose status is still pending/running
   * older than this AND whose event log already contains a terminal
   * `run.status` event get backfilled to the matching terminal status.
   * Default 10 minutes.
   */
  staleStatusMs?: number;
  /**
   * Stuck-run cutoff. Runs whose status is still pending/running, whose
   * startedAt is older than this, AND whose event log has been silent
   * for the same window are assumed to have lost their executor
   * (process killed, no abort recorded, no terminal event published).
   * Default 15 minutes — comfortably above the longest legal run
   * (LLM 8s + MCP max 5min × 8 iterations ≪ 15min).
   */
  staleHeartbeatMs?: number;
  /**
   * Idle-session cutoff. Sessions whose `updatedAt` is older than this AND
   * not yet cleared are treated as abandoned, soft-deleted, then routed
   * through the same async-hard-delete path the controller uses. Default
   * 30 days. Set to `0` to disable.
   */
  idleSessionMs?: number;
  /**
   * Cap on how many idle sessions to sweep per tick so a single cron
   * iteration can't pin the DB. Default 100.
   */
  idleSessionBatch?: number;
  /**
   * Hook for tests to intercept errors instead of throwing into setInterval.
   */
  onError?: (err: unknown) => void;
}

const DEFAULT_IDLE_SESSION_MS = 30 * 24 * 60 * 60_000;
const DEFAULT_IDLE_SESSION_BATCH = 100;

/**
 * P0-3 step 6 routine 1 (design §5.2 v2.1 patch).
 *
 * For each run that has been "abort-requested" for too long while still
 * in `running` / `waiting_approval`:
 *   1. Skip if the session is gone or already cleared.
 *   2. Run the **truncation protocol** with `before_tool` (conservative:
 *      assume the crash happened after assistant emitted tool_calls but
 *      before any tool result arrived). This is the critical step — a
 *      simple status flip would leave priorTurnMessages with orphan
 *      tool_calls and make the next Anthropic-provider call return 400.
 *   3. Flip the run to `cancelled`, clear pending continuation slots.
 *
 * NOTE: there is no transaction primitive in the file-store layer yet,
 * so steps 2/3 are best-effort sequential. P0-2 step 3 will lift this
 * into a single tx for mysql.
 */
export async function recoverStaleAborts(
  deps: RecoveryDeps,
  options: { staleAbortMs?: number } = {}
): Promise<number> {
  const stale = await deps.runStore.findStaleAbortRequested({
    olderThanMs: options.staleAbortMs ?? 10 * 60_000,
    statusIn: ["running", "waiting_approval"],
  });

  let recovered = 0;
  for (const run of stale) {
    const session = await deps.sessionStore.getById(
      run.sessionId,
      run.tenantId
    );
    // getById already filters out cleared sessions; nothing to do for
    // those. The hard-delete worker (or the cleared-recovery routine
    // below) finishes their teardown.
    if (!session) continue;

    // MUST run truncation, not just status update — see design §5.2 v2.1.
    const truncated = truncateOnAbort(
      session.priorTurnMessages ?? [],
      "before_tool"
    );

    await deps.runStore.update({
      ...run,
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      errorMessage: run.errorMessage ?? "recovered_after_process_crash",
    });
    // Route through applyMessageUpdate so priorTurnChars stays in sync
    // with priorTurnMessages (P0-3 step 3/4 invariant).
    await deps.sessionStore.update({
      ...applyMessageUpdate(session, truncated, {
        pendingLlmContinuation: undefined,
        pendingWorkflowAction: undefined,
      }),
      updatedAt: new Date().toISOString(),
    });
    recovered += 1;
  }
  return recovered;
}

/**
 * P0-3 step 6 routine 2: finish hard-delete for sessions whose
 * `clearedAt` is old enough that the original async worker can be
 * presumed dead.
 */
export async function recoverStaleClears(
  deps: RecoveryDeps,
  options: { staleClearMs?: number } = {}
): Promise<number> {
  const stale = await deps.sessionStore.findStaleCleared({
    olderThanMs: options.staleClearMs ?? 60 * 60_000,
  });
  let recovered = 0;
  for (const session of stale) {
    // Use a short maxWait — by definition these sessions have been
    // cleared long ago; any in-flight run is already orphaned.
    await performAsyncHardDelete(session.sessionId, session.tenantId, deps, {
      maxWaitMs: 0,
    });
    recovered += 1;
  }
  return recovered;
}

/**
 * Idle-session sweeper. Abandoned sessions (`updatedAt` older than the
 * cutoff and not yet cleared) accumulate `copilot_run` / `copilot_event`
 * rows forever because the controller's clear path is user-driven. This
 * routine routes them through the same async-hard-delete pipeline the
 * controller uses: soft-delete tombstone first (so concurrent traffic
 * sees the session as gone), then four-table teardown via
 * `performAsyncHardDelete`. If the hard-delete leg fails partway, the
 * `recoverStaleClears` routine on the next tick picks up the tombstone.
 *
 * The cap on `limit` keeps a single tick from spiking the DB when the
 * backlog is large — the next tick mops up the rest.
 */
export async function recoverIdleSessions(
  deps: RecoveryDeps,
  options: { idleSessionMs?: number; idleSessionBatch?: number } = {}
): Promise<number> {
  const idleMs = options.idleSessionMs ?? DEFAULT_IDLE_SESSION_MS;
  if (idleMs <= 0) return 0;
  const limit = options.idleSessionBatch ?? DEFAULT_IDLE_SESSION_BATCH;
  const idle = await deps.sessionStore.findIdle({
    olderThanMs: idleMs,
    limit,
  });

  let swept = 0;
  for (const session of idle) {
    // markCleared is idempotent and skips already-cleared rows. A `false`
    // here means a concurrent clear beat us — leave that session for
    // recoverStaleClears or its own clear-worker dispatch.
    const marked = await deps.sessionStore.markCleared(
      session.sessionId,
      session.tenantId
    );
    if (!marked) continue;
    // maxWaitMs: 0 — idle sessions have no in-flight runs by definition;
    // any leftover state belongs to a crash and waiting would only stall
    // the cron tick.
    await performAsyncHardDelete(session.sessionId, session.tenantId, deps, {
      maxWaitMs: 0,
    });
    swept += 1;
  }
  return swept;
}

const SSE_STATUS_TO_RUN_STATUS: Record<string, RunRecordStatus> = {
  done: "completed",
  error: "failed",
  cancelled: "cancelled",
};

/**
 * Catches zombies that none of the other rules can: the executor process
 * died (K8s restart / OOM / deploy) without anyone clicking abort, and
 * with no terminal SSE event ever making it to copilot_event. Run rows
 * stay at pending/running indefinitely, breaking the 409 concurrent-run
 * check on every subsequent message (see frontend 409 conflict UI).
 *
 * Detection combines two signals to avoid false positives on legitimately
 * long runs:
 *   1. `startedAt` is older than `staleHeartbeatMs` — comfortably beyond
 *      the longest legal run (LLM 8s + MCP max 5min + ≤8 iterations is
 *      bounded at ~10min, default cutoff 15min gives 50% headroom).
 *   2. The latest event in copilot_event for this run is also older than
 *      the same window (or there are no events at all) — i.e. nothing
 *      alive is pushing for this run.
 *
 * `waiting_approval` is intentionally excluded: users may legitimately
 * pause for hours at an approval gate. Those zombies fall through to the
 * 30-day idleSession sweep.
 */
export async function recoverStuckRuns(
  deps: RecoveryDeps,
  options: { staleHeartbeatMs?: number } = {}
): Promise<number> {
  const olderThanMs = options.staleHeartbeatMs ?? 15 * 60_000;
  const cutoffMs = Date.now() - olderThanMs;
  const candidates = await deps.runStore.findByStatusOlderThan({
    olderThanMs,
    statusIn: ["pending", "running"],
  });

  let recovered = 0;
  for (const run of candidates) {
    // Session vanished or already soft-deleted → stale-clear sweep owns
    // teardown; do not touch the run row here.
    const session = await deps.sessionStore.getById(
      run.sessionId,
      run.tenantId
    );
    if (!session) continue;

    // Liveness check: most recent event for this run. If anything landed
    // within the heartbeat window, the executor is still actually running
    // — leave it alone.
    const latestEvents = await deps.eventStore.listByRun(
      run.runId,
      run.tenantId,
      { limit: 1, order: "desc" }
    );
    if (latestEvents.length > 0) {
      const latestMs = new Date(latestEvents[0].createdAt).getTime();
      if (Number.isFinite(latestMs) && latestMs > cutoffMs) continue;
    }

    // Same truncation protocol the other recovery rules use — without
    // this, the next sendMessage would reuse priorTurnMessages with an
    // orphan tool_call and Anthropic would 400 the request.
    const truncated = truncateOnAbort(
      session.priorTurnMessages ?? [],
      "before_tool"
    );

    await deps.runStore.update({
      ...run,
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      errorMessage: run.errorMessage ?? "recovered_from_stuck_run",
    });
    await deps.sessionStore.update({
      ...applyMessageUpdate(session, truncated, {
        pendingLlmContinuation: undefined,
        pendingWorkflowAction: undefined,
      }),
      updatedAt: new Date().toISOString(),
    });
    recovered += 1;
  }
  return recovered;
}

/**
 * Z1: backfill `runs.status` from the event log when the executor
 * persisted a terminal `run.status` SSE event but never flipped the
 * RunRecord. Legacy zombies (B3 era) plus a defensive safety net for
 * any future skew between executor exits and the runStore write.
 *
 * Idempotent — already-terminal runs are filtered out by the store
 * query, so re-runs do nothing.
 */
export async function recoverStatusBackfill(
  deps: RecoveryDeps,
  options: { staleStatusMs?: number } = {}
): Promise<number> {
  const candidates = await deps.runStore.findByStatusOlderThan({
    olderThanMs: options.staleStatusMs ?? 10 * 60_000,
    statusIn: ["pending", "running"],
  });

  let recovered = 0;
  for (const run of candidates) {
    const events = await deps.eventStore.listByRun(run.runId, run.tenantId, {
      order: "desc",
    });
    const terminalEvent = events.find((evt) => {
      if (evt.eventType !== "run.status") return false;
      const status = (evt.payload as { data?: { status?: string } })?.data
        ?.status;
      return typeof status === "string" && status in SSE_STATUS_TO_RUN_STATUS;
    });
    if (!terminalEvent) continue;

    const sseStatus = (
      terminalEvent.payload as { data?: { status?: string } }
    )?.data?.status as string;
    const nextStatus = SSE_STATUS_TO_RUN_STATUS[sseStatus];

    await deps.runStore.update({
      ...run,
      status: nextStatus,
      finishedAt: run.finishedAt ?? terminalEvent.createdAt,
      errorMessage: run.errorMessage ?? "recovered_from_event_log",
    });
    recovered += 1;
  }
  return recovered;
}

/**
 * One-shot recovery sweep to run at process boot, before/while the server
 * starts accepting traffic.
 *
 * The interval cron only fires its first tick after a full `intervalMs`
 * (default 5 min) and most of its rules need a 10-15 min staleness window,
 * so after a crash/restart an orphaned run stays `running` — and the
 * session stays 409-locked — for 10-15 min before self-healing. This sweep
 * closes that window: it runs immediately and with a 0 threshold.
 *
 * Why a 0 threshold is safe: run executors live in process memory and do
 * not survive a restart, so on a fresh boot this process owns zero
 * in-flight runs. Any run still in `pending`/`running` is therefore
 * orphaned by the previous process's exit and can be reaped at once.
 * `recoverStuckRuns` keeps its event-liveness check, so a run that the
 * (single) live process is still actively streaming is left alone.
 *
 * Best-effort: a failure here (e.g. MySQL still cold-starting) is logged
 * and swallowed — the interval cron is the backstop. Never throws.
 */
export async function runStartupRecovery(
  deps: RecoveryDeps,
  options: { onError?: (err: unknown) => void } = {}
): Promise<number> {
  const onError =
    options.onError ??
    ((err: unknown) => {
      console.error("[recovery-startup] sweep failed", err);
    });
  let recovered = 0;
  try {
    // Backfill first so a run whose terminal SSE event was persisted gets
    // its real status, rather than being blanket-cancelled below.
    recovered += await recoverStatusBackfill(deps, { staleStatusMs: 0 });
    recovered += await recoverStuckRuns(deps, { staleHeartbeatMs: 0 });
  } catch (err) {
    onError(err);
  }
  return recovered;
}

/**
 * Schedule both recovery routines on a setInterval. Returns a stop
 * function that clears the interval.
 *
 * Server bootstrap calls this once after the stores are ready. Tests
 * (and production callers that prefer external schedulers) can disable
 * via env var or simply not call the start function.
 */
export function startRecoveryCron(
  deps: RecoveryDeps,
  options: RecoveryCronOptions = {}
): () => void {
  const intervalMs = options.intervalMs ?? 5 * 60_000;
  const onError =
    options.onError ??
    ((err: unknown) => {
      // Avoid crashing the host process — the cron will retry next tick.
      console.error("[recovery-cron] iteration failed", err);
    });

  const tick = async () => {
    try {
      await recoverStaleAborts(deps, {
        staleAbortMs: options.staleAbortMs,
      });
    } catch (err) {
      onError(err);
    }
    try {
      await recoverStaleClears(deps, {
        staleClearMs: options.staleClearMs,
      });
    } catch (err) {
      onError(err);
    }
    try {
      await recoverStatusBackfill(deps, {
        staleStatusMs: options.staleStatusMs,
      });
    } catch (err) {
      onError(err);
    }
    try {
      await recoverStuckRuns(deps, {
        staleHeartbeatMs: options.staleHeartbeatMs,
      });
    } catch (err) {
      onError(err);
    }
    try {
      await recoverIdleSessions(deps, {
        idleSessionMs: options.idleSessionMs,
        idleSessionBatch: options.idleSessionBatch,
      });
    } catch (err) {
      onError(err);
    }
  };

  const handle = setInterval(() => {
    void tick();
  }, intervalMs);
  // Don't keep the event loop alive solely for the cron — important in
  // tests and short-lived script invocations.
  if (typeof handle.unref === "function") handle.unref();

  return () => clearInterval(handle);
}
