// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  recoverIdleSessions,
  recoverStaleAborts,
  recoverStaleClears,
  recoverStatusBackfill,
  recoverStuckRuns,
} from "../../../src/server/runtime/recovery-cron";
import { messagesContainToolResult } from "../../../src/server/runtime/truncate-on-abort";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import { createInMemoryApprovalPolicyStore } from "../../../src/server/stores/approval-policy-store";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";
import {
  createInMemorySessionStore,
  createSessionRecord,
} from "../../../src/server/stores/session-store";
import type { ChatMessage } from "../../../src/llm/types";

function buildDeps() {
  return {
    sessionStore: createInMemorySessionStore(),
    runStore: createInMemoryRunStore(),
    approvalStore: createInMemoryApprovalStore(),
    approvalPolicyStore: createInMemoryApprovalPolicyStore(),
    eventStore: createInMemoryEventStore(),
  };
}

function strictAnthropicValidator(messages: ChatMessage[]): void {
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (!messagesContainToolResult(messages, tc.id)) {
          const err = new Error(
            `400 invalid_request_error: tool_use id ${tc.id} has no matching tool_result`
          );
          (err as Error & { status: number }).status = 400;
          throw err;
        }
      }
    }
  }
}

describe("recoverStaleAborts", () => {
  it("flips run to cancelled and runs truncation, leaving Anthropic-valid history", async () => {
    const deps = buildDeps();

    // Session has an in-flight run with an orphan tool_call in priorTurnMessages.
    const orphanMessages: ChatMessage[] = [
      { role: "user", content: "look at logs" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "tu_orphan",
            type: "function",
            function: { name: "rainbond_get_component_logs", arguments: "{}" },
          },
        ],
      },
    ];
    const session = createSessionRecord({
      sessionId: "cs_1",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
      priorTurnMessages: orphanMessages,
    });
    await deps.sessionStore.create(session);

    // Sanity: pre-recovery state would 400 against an Anthropic validator.
    expect(() => strictAnthropicValidator(orphanMessages)).toThrow();

    // Stale run: cancel_requested=true, status=running, started 30 minutes ago.
    const oldStartedAt = new Date(Date.now() - 30 * 60_000).toISOString();
    await deps.runStore.create({
      runId: "run_1",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "look at logs",
      status: "running",
      startedAt: oldStartedAt,
      cancelRequested: true,
    });

    const recovered = await recoverStaleAborts(deps, {
      staleAbortMs: 10 * 60_000,
    });
    expect(recovered).toBe(1);

    const runAfter = await deps.runStore.getById("run_1", "t_1");
    expect(runAfter?.status).toBe("cancelled");
    expect(runAfter?.errorMessage).toBe("recovered_after_process_crash");

    const sessionAfter = await deps.sessionStore.getById("cs_1", "t_1");
    expect(sessionAfter).not.toBeNull();
    // Truncation must have removed the orphan so Anthropic accepts it.
    expect(() =>
      strictAnthropicValidator(sessionAfter!.priorTurnMessages ?? [])
    ).not.toThrow();
    expect(sessionAfter?.pendingLlmContinuation).toBeUndefined();
    expect(sessionAfter?.pendingWorkflowAction).toBeUndefined();
  });

  it("skips runs whose session is already cleared", async () => {
    const deps = buildDeps();
    const session = createSessionRecord({
      sessionId: "cs_2",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
    });
    await deps.sessionStore.create(session);
    await deps.sessionStore.markCleared("cs_2", "t_1");
    await deps.runStore.create({
      runId: "run_2",
      tenantId: "t_1",
      sessionId: "cs_2",
      messageText: "x",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
      cancelRequested: true,
    });
    const recovered = await recoverStaleAborts(deps, {
      staleAbortMs: 10 * 60_000,
    });
    expect(recovered).toBe(0);
    const runAfter = await deps.runStore.getById("run_2", "t_1");
    // Status untouched — the cleared-recovery routine handles teardown.
    expect(runAfter?.status).toBe("running");
  });

  it("ignores fresh aborts that may still be settling normally", async () => {
    const deps = buildDeps();
    const session = createSessionRecord({
      sessionId: "cs_3",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
    });
    await deps.sessionStore.create(session);
    await deps.runStore.create({
      runId: "run_3",
      tenantId: "t_1",
      sessionId: "cs_3",
      messageText: "x",
      status: "running",
      startedAt: new Date().toISOString(),
      cancelRequested: true,
    });
    const recovered = await recoverStaleAborts(deps, {
      staleAbortMs: 10 * 60_000,
    });
    expect(recovered).toBe(0);
  });
});

describe("recoverStaleClears", () => {
  it("hard-deletes sessions whose clearedAt is past the cutoff", async () => {
    const deps = buildDeps();
    const session = createSessionRecord({
      sessionId: "cs_old",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
    });
    await deps.sessionStore.create(session);
    await deps.sessionStore.markCleared("cs_old", "t_1");
    // Backdate clearedAt so it falls into the stale window.
    const stale = await deps.sessionStore.findStaleCleared({ olderThanMs: -1 });
    expect(stale).toHaveLength(1);
    // Swap for an old timestamp via update.
    const aged = {
      ...stale[0],
      clearedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    };
    await deps.sessionStore.update(aged);

    await deps.runStore.create({
      runId: "run_old",
      tenantId: "t_1",
      sessionId: "cs_old",
      messageText: "x",
      status: "completed",
      startedAt: new Date().toISOString(),
    });

    const recovered = await recoverStaleClears(deps, {
      staleClearMs: 60 * 60_000,
    });
    expect(recovered).toBe(1);
    const survivors = await deps.sessionStore.findStaleCleared({
      olderThanMs: -1,
    });
    expect(survivors).toEqual([]);
    expect(await deps.runStore.listBySession("cs_old", "t_1")).toEqual([]);
  });

  it("leaves freshly-cleared sessions alone", async () => {
    const deps = buildDeps();
    const session = createSessionRecord({
      sessionId: "cs_new",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
    });
    await deps.sessionStore.create(session);
    await deps.sessionStore.markCleared("cs_new", "t_1");
    const recovered = await recoverStaleClears(deps, {
      staleClearMs: 60 * 60_000,
    });
    expect(recovered).toBe(0);
  });
});

describe("recoverStatusBackfill", () => {
  // Z1: scan for runs whose status is still pending/running but whose
  // event log already contains a terminal run.status event. These are
  // legacy zombies (B3 era) — the executor finished but never persisted
  // the run.status flip.

  async function appendRunStatus(
    deps: ReturnType<typeof buildDeps>,
    runId: string,
    tenantId: string,
    sessionId: string,
    sequence: number,
    status: string,
    createdAt: string = new Date().toISOString()
  ) {
    await deps.eventStore.append({
      tenantId,
      sessionId,
      runId,
      sequence,
      eventType: "run.status",
      payload: {
        type: "run.status",
        tenantId,
        sessionId,
        runId,
        sequence,
        timestamp: createdAt,
        data: { status },
      },
      createdAt,
    });
  }

  it("backfills running run to completed when terminal 'done' event exists", async () => {
    const deps = buildDeps();
    const oldStarted = new Date(Date.now() - 30 * 60_000).toISOString();
    await deps.runStore.create({
      runId: "run_z1",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: oldStarted,
    });
    await appendRunStatus(deps, "run_z1", "t_1", "cs_1", 1, "thinking");
    await appendRunStatus(
      deps,
      "run_z1",
      "t_1",
      "cs_1",
      5,
      "done",
      "2026-05-08T13:00:00.000Z"
    );

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(1);

    const runAfter = await deps.runStore.getById("run_z1", "t_1");
    expect(runAfter?.status).toBe("completed");
    expect(runAfter?.finishedAt).toBe("2026-05-08T13:00:00.000Z");
    expect(runAfter?.errorMessage).toBe("recovered_from_event_log");
  });

  it("backfills to failed when terminal 'error' event exists", async () => {
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z2",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "pending",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    await appendRunStatus(deps, "run_z2", "t_1", "cs_1", 3, "error");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(1);
    const runAfter = await deps.runStore.getById("run_z2", "t_1");
    expect(runAfter?.status).toBe("failed");
  });

  it("backfills to cancelled when terminal 'cancelled' event exists", async () => {
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z3",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    await appendRunStatus(deps, "run_z3", "t_1", "cs_1", 2, "cancelled");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(1);
    const runAfter = await deps.runStore.getById("run_z3", "t_1");
    expect(runAfter?.status).toBe("cancelled");
  });

  it("uses the last terminal event when multiple exist", async () => {
    // Pathological — should not happen in practice but be deterministic.
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z4",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    await appendRunStatus(deps, "run_z4", "t_1", "cs_1", 3, "error");
    await appendRunStatus(deps, "run_z4", "t_1", "cs_1", 8, "done");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(1);
    const runAfter = await deps.runStore.getById("run_z4", "t_1");
    expect(runAfter?.status).toBe("completed");
  });

  it("ignores runs whose events have no terminal status", async () => {
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z5",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    await appendRunStatus(deps, "run_z5", "t_1", "cs_1", 1, "thinking");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(0);
    const runAfter = await deps.runStore.getById("run_z5", "t_1");
    expect(runAfter?.status).toBe("running");
  });

  it("ignores runs whose status is already terminal", async () => {
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z6",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "completed",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    await appendRunStatus(deps, "run_z6", "t_1", "cs_1", 5, "done");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(0);
  });

  it("ignores fresh runs younger than the cutoff", async () => {
    const deps = buildDeps();
    await deps.runStore.create({
      runId: "run_z7",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date().toISOString(),
    });
    await appendRunStatus(deps, "run_z7", "t_1", "cs_1", 5, "done");

    const recovered = await recoverStatusBackfill(deps, {
      staleStatusMs: 10 * 60_000,
    });
    expect(recovered).toBe(0);
  });
});

describe("recoverIdleSessions", () => {
  async function ageSession(
    deps: ReturnType<typeof buildDeps>,
    sessionId: string,
    tenantId: string,
    updatedAt: string
  ) {
    const fresh = (await deps.sessionStore.getById(sessionId, tenantId))!;
    await deps.sessionStore.update({ ...fresh, updatedAt });
  }

  it("hard-deletes abandoned active sessions and their related rows", async () => {
    const deps = buildDeps();
    const session = createSessionRecord({
      sessionId: "cs_idle",
      tenantId: "t_1",
      userId: "u_1",
      sourceSystem: "ops-console",
      priorTurnMessages: [{ role: "user", content: "hi" }],
    });
    await deps.sessionStore.create(session);
    // Push updatedAt 60 days into the past.
    await ageSession(
      deps,
      "cs_idle",
      "t_1",
      new Date(Date.now() - 60 * 24 * 60 * 60_000).toISOString()
    );

    // Related rows that must be reaped together.
    await deps.runStore.create({
      runId: "run_idle",
      tenantId: "t_1",
      sessionId: "cs_idle",
      messageText: "hi",
      status: "completed",
      startedAt: new Date(Date.now() - 60 * 24 * 60 * 60_000).toISOString(),
    });
    await deps.eventStore.append({
      tenantId: "t_1",
      sessionId: "cs_idle",
      runId: "run_idle",
      sequence: 1,
      eventType: "run.status",
      payload: { type: "run.status", data: { status: "done" } },
      createdAt: new Date().toISOString(),
    });

    const swept = await recoverIdleSessions(deps, {
      idleSessionMs: 30 * 24 * 60 * 60_000,
    });
    expect(swept).toBe(1);
    expect(await deps.sessionStore.getById("cs_idle", "t_1")).toBeNull();
    expect(await deps.runStore.listBySession("cs_idle", "t_1")).toEqual([]);
    expect(await deps.eventStore.listByRun("run_idle", "t_1")).toEqual([]);
  });

  it("leaves recently-active sessions alone", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_recent",
        tenantId: "t_1",
        userId: "u_recent",
        sourceSystem: "ops-console",
      })
    );
    const swept = await recoverIdleSessions(deps, {
      idleSessionMs: 30 * 24 * 60 * 60_000,
    });
    expect(swept).toBe(0);
    expect(await deps.sessionStore.getById("cs_recent", "t_1")).not.toBeNull();
  });

  it("ignores already-cleared sessions (owned by recoverStaleClears)", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_already_cleared",
        tenantId: "t_1",
        userId: "u_2",
        sourceSystem: "ops-console",
      })
    );
    await ageSession(
      deps,
      "cs_already_cleared",
      "t_1",
      new Date(Date.now() - 60 * 24 * 60 * 60_000).toISOString()
    );
    await deps.sessionStore.markCleared("cs_already_cleared", "t_1");
    const swept = await recoverIdleSessions(deps, {
      idleSessionMs: 30 * 24 * 60 * 60_000,
    });
    expect(swept).toBe(0);
  });

  it("disables sweeper when idleSessionMs <= 0", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_disabled",
        tenantId: "t_1",
        userId: "u_3",
        sourceSystem: "ops-console",
      })
    );
    await ageSession(
      deps,
      "cs_disabled",
      "t_1",
      new Date(Date.now() - 365 * 24 * 60 * 60_000).toISOString()
    );
    const swept = await recoverIdleSessions(deps, { idleSessionMs: 0 });
    expect(swept).toBe(0);
    expect(await deps.sessionStore.getById("cs_disabled", "t_1")).not.toBeNull();
  });

  it("respects idleSessionBatch and processes the rest on the next tick", async () => {
    const deps = buildDeps();
    const aged = new Date(Date.now() - 60 * 24 * 60 * 60_000).toISOString();
    for (let i = 0; i < 3; i += 1) {
      await deps.sessionStore.create(
        createSessionRecord({
          sessionId: `cs_batch_${i}`,
          tenantId: "t_1",
          userId: `u_batch_${i}`,
          sourceSystem: "ops-console",
        })
      );
      await ageSession(deps, `cs_batch_${i}`, "t_1", aged);
    }

    const first = await recoverIdleSessions(deps, {
      idleSessionMs: 30 * 24 * 60 * 60_000,
      idleSessionBatch: 2,
    });
    expect(first).toBe(2);

    const second = await recoverIdleSessions(deps, {
      idleSessionMs: 30 * 24 * 60 * 60_000,
      idleSessionBatch: 2,
    });
    expect(second).toBe(1);
  });
});

describe("recoverStuckRuns", () => {
  // Catches runs that the existing cron rules miss: the executor process died
  // (K8s restart / OOM / deploy) without anyone clicking abort and without
  // any terminal SSE event making it to copilot_event. The run row stays at
  // pending/running indefinitely, breaking the 409 concurrent-run check on
  // every subsequent message. We detect these by combining two signals: the
  // run started far enough in the past that it cannot legitimately still be
  // running (LLM timeout 8s + MCP max 5min + N iterations ≪ 15min), AND the
  // event log has been silent for the same window — i.e. nothing alive is
  // pushing events for this run.

  async function appendEvent(
    deps: ReturnType<typeof buildDeps>,
    runId: string,
    tenantId: string,
    sessionId: string,
    sequence: number,
    eventType: string,
    createdAt: string
  ) {
    await deps.eventStore.append({
      tenantId,
      sessionId,
      runId,
      sequence,
      eventType,
      payload: { type: eventType, data: {} },
      createdAt,
    });
  }

  it("recovers a running run with no events at all", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_stuck_1",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_stuck_1",
      tenantId: "t_1",
      sessionId: "cs_stuck_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(1);

    const runAfter = await deps.runStore.getById("run_stuck_1", "t_1");
    expect(runAfter?.status).toBe("cancelled");
    expect(runAfter?.errorMessage).toBe("recovered_from_stuck_run");
    expect(runAfter?.finishedAt).toBeTruthy();
  });

  it("recovers a pending run with only old events", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_stuck_2",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    const oldStart = new Date(Date.now() - 30 * 60_000).toISOString();
    await deps.runStore.create({
      runId: "run_stuck_2",
      tenantId: "t_1",
      sessionId: "cs_stuck_2",
      messageText: "hi",
      status: "pending",
      startedAt: oldStart,
    });
    await appendEvent(
      deps,
      "run_stuck_2",
      "t_1",
      "cs_stuck_2",
      1,
      "chat.trace",
      oldStart
    );

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(1);
    expect((await deps.runStore.getById("run_stuck_2", "t_1"))?.status).toBe(
      "cancelled"
    );
  });

  it("truncates orphan tool_calls so subsequent sends are Anthropic-valid", async () => {
    const deps = buildDeps();
    const orphanMessages: ChatMessage[] = [
      { role: "user", content: "look" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "tu_orphan",
            type: "function",
            function: { name: "rainbond_get_component_logs", arguments: "{}" },
          },
        ],
      },
    ];
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_stuck_3",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
        priorTurnMessages: orphanMessages,
      })
    );
    await deps.runStore.create({
      runId: "run_stuck_3",
      tenantId: "t_1",
      sessionId: "cs_stuck_3",
      messageText: "look",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    expect(() => strictAnthropicValidator(orphanMessages)).toThrow();

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(1);

    const sessionAfter = await deps.sessionStore.getById("cs_stuck_3", "t_1");
    expect(() =>
      strictAnthropicValidator(sessionAfter!.priorTurnMessages ?? [])
    ).not.toThrow();
    expect(sessionAfter?.pendingLlmContinuation).toBeUndefined();
    expect(sessionAfter?.pendingWorkflowAction).toBeUndefined();
  });

  it("skips a running run whose event log has a recent heartbeat", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_live",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_live",
      tenantId: "t_1",
      sessionId: "cs_live",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });
    // A trace event 2 minutes ago — the run is actively executing.
    await appendEvent(
      deps,
      "run_live",
      "t_1",
      "cs_live",
      4,
      "chat.trace",
      new Date(Date.now() - 2 * 60_000).toISOString()
    );

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(0);
    expect((await deps.runStore.getById("run_live", "t_1"))?.status).toBe(
      "running"
    );
  });

  it("skips a fresh running run younger than the cutoff", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_fresh",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_fresh",
      tenantId: "t_1",
      sessionId: "cs_fresh",
      messageText: "hi",
      status: "running",
      // Started 5 min ago — well within the 15 min legitimate window.
      startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    });

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(0);
  });

  it("does not touch waiting_approval — users may legitimately pause for hours", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_wait",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_wait",
      tenantId: "t_1",
      sessionId: "cs_wait",
      messageText: "hi",
      status: "waiting_approval",
      startedAt: new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
    });

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(0);
    expect((await deps.runStore.getById("run_wait", "t_1"))?.status).toBe(
      "waiting_approval"
    );
  });

  it("skips runs already in a terminal status", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_done",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_done",
      tenantId: "t_1",
      sessionId: "cs_done",
      messageText: "hi",
      status: "completed",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(0);
  });

  it("skips runs whose session is already cleared (owned by stale-clear sweep)", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_cleared",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.sessionStore.markCleared("cs_cleared", "t_1");
    await deps.runStore.create({
      runId: "run_cleared",
      tenantId: "t_1",
      sessionId: "cs_cleared",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });

    const recovered = await recoverStuckRuns(deps, {
      staleHeartbeatMs: 15 * 60_000,
    });
    expect(recovered).toBe(0);
    // Status untouched — clear-worker / stale-clear handles teardown.
    expect((await deps.runStore.getById("run_cleared", "t_1"))?.status).toBe(
      "running"
    );
  });

  it("is idempotent — a second tick with no new zombies does nothing", async () => {
    const deps = buildDeps();
    await deps.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_idem",
        tenantId: "t_1",
        userId: "u_1",
        sourceSystem: "ops-console",
      })
    );
    await deps.runStore.create({
      runId: "run_idem",
      tenantId: "t_1",
      sessionId: "cs_idem",
      messageText: "hi",
      status: "running",
      startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    });

    expect(
      await recoverStuckRuns(deps, { staleHeartbeatMs: 15 * 60_000 })
    ).toBe(1);
    expect(
      await recoverStuckRuns(deps, { staleHeartbeatMs: 15 * 60_000 })
    ).toBe(0);
  });
});
