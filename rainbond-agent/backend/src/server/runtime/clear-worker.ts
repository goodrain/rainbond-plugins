import type { ApprovalStore } from "../stores/approval-store.js";
import type { EventStore } from "../stores/event-store.js";
import type { RunStore } from "../stores/run-store.js";
import type { SessionStore } from "../stores/session-store.js";
import type { TransactionRunner } from "../db/transaction-runner.js";
import type { ApprovalPolicyStore } from "../stores/approval-policy-store.js";

/**
 * Dependencies the async hard-delete worker needs. We pass them in
 * explicitly so the worker stays decoupled from server bootstrap and is
 * straightforward to unit-test.
 */
export interface ClearWorkerDeps {
  sessionStore: SessionStore;
  runStore: RunStore;
  approvalStore: ApprovalStore;
  approvalPolicyStore: ApprovalPolicyStore;
  eventStore: EventStore;
  /**
   * P0-2 step 3 (design §3 decision 5 boundary "clear async-hard-delete"):
   * optional. When provided, the four DELETEs run in a single transaction
   * so a mid-clear crash can't leak orphan rows. When absent (memory/file
   * modes), the worker falls back to best-effort sequential deletes —
   * unchanged from prior behavior.
   */
  txRunner?: TransactionRunner;
}

export interface PerformAsyncHardDeleteOptions {
  /**
   * Maximum time to wait for any in-flight run on the session to settle
   * before falling through to hard-delete. The design accepts orphan
   * writes after this cutoff (events TTL cleans them up later).
   */
  maxWaitMs?: number;
  pollIntervalMs?: number;
  /**
   * Optional override for `Date.now`/`setTimeout` so tests can drive the
   * worker deterministically without real wall-clock waits.
   */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * P0-3 step 2 (design §4.1): hard-delete a soft-deleted session and all
 * related rows in best-effort sequential order:
 *   events first → approvals → runs → session
 *
 * Before deleting, we wait for any in-flight run to actually settle. The
 * normal path (after abort signal propagation in step 1) is < 2s; we
 * cap at 35s = MCP timeout (30s) + 5s buffer. After the cap we proceed
 * regardless and tolerate orphan writes — the executor will see its
 * `UPDATE` affect 0 rows and silently fail, which is harmless because
 * the session is already gone.
 *
 * Idempotent: if the session is already physically gone, every step is
 * a no-op (delete-by-session returns 0; hardDelete returns false).
 */
export async function performAsyncHardDelete(
  sessionId: string,
  tenantId: string,
  deps: ClearWorkerDeps,
  options: PerformAsyncHardDeleteOptions = {}
): Promise<void> {
  const maxWaitMs = options.maxWaitMs ?? 35_000;
  const pollIntervalMs = options.pollIntervalMs ?? 200;
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  const start = now();
  while (now() - start < maxWaitMs) {
    const runs = await deps.runStore.listBySession(sessionId, tenantId);
    const inFlight = runs.find(
      (r) => r.status === "running" || r.status === "waiting_approval"
    );
    if (!inFlight) break;
    await sleep(pollIntervalMs);
  }

  // Transactional path when the runner is available (mysql modes). Order
  // matches design §3 decision 5: events → approvals → runs → session,
  // exactly the dependency direction.
  if (deps.txRunner) {
    await deps.txRunner.run(async (tx) => {
      await tx.approvalPolicy.revokeBySession(
        tenantId,
        sessionId,
        new Date().toISOString()
      );
      await tx.event.deleteBySession(sessionId, tenantId);
      await tx.approval.deleteBySession(sessionId, tenantId);
      await tx.run.deleteBySession(sessionId, tenantId);
      await tx.session.hardDelete(sessionId, tenantId);
    });

    // In `file+mysql` double-write mode the txRunner only touches mysql
    // (the only store with a transaction primitive), so the file primary
    // would keep an orphan soft-deleted row forever. Mirror the same four
    // deletes through the wrapped stores: each call writes to the file
    // primary first (cleaning the orphan) and shadows to mysql, where the
    // rows are already gone — those shadow ops are no-ops because every
    // delete primitive is idempotent (deleteBySession returns 0,
    // hardDelete returns false). Memory/file-only modes never reach this
    // branch (they take the sequential path below), so this stays scoped
    // to the bug case without regressing them.
    await deps.eventStore.deleteBySession(sessionId, tenantId);
    await deps.approvalPolicyStore.revokeBySession(
      tenantId,
      sessionId,
      new Date().toISOString()
    );
    await deps.approvalStore.deleteBySession(sessionId, tenantId);
    await deps.runStore.deleteBySession(sessionId, tenantId);
    await deps.sessionStore.hardDelete(sessionId, tenantId);
    return;
  }

  // Best-effort sequential delete (memory / file backends). This was the
  // pre-step-3 behavior; we keep it unchanged so non-mysql modes are not
  // regressed by the abstraction.
  await deps.approvalPolicyStore.revokeBySession(
    tenantId,
    sessionId,
    new Date().toISOString()
  );
  await deps.eventStore.deleteBySession(sessionId, tenantId);
  await deps.approvalStore.deleteBySession(sessionId, tenantId);
  await deps.runStore.deleteBySession(sessionId, tenantId);
  await deps.sessionStore.hardDelete(sessionId, tenantId);
}
