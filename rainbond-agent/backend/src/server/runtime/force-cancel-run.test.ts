import { describe, expect, it, vi } from "vitest";
import { forceCancelRun, FORCE_CANCEL_REASON } from "./force-cancel-run.js";
import {
  createInMemoryRunStore,
  createRunRecord,
  type RunStore,
  type RunRecordStatus,
} from "../stores/run-store.js";
import {
  createInMemorySessionStore,
  createSessionRecord,
  type SessionStore,
} from "../stores/session-store.js";
import type { ChatMessage } from "../../llm/types.js";

interface Harness {
  runStore: RunStore;
  sessionStore: SessionStore;
}

function makeHarness(): Harness {
  return {
    runStore: createInMemoryRunStore(),
    sessionStore: createInMemorySessionStore(),
  };
}

async function seed(
  h: Harness,
  opts: {
    runId: string;
    sessionId: string;
    status?: RunRecordStatus;
    priorTurnMessages?: ChatMessage[];
    withPending?: boolean;
  }
): Promise<void> {
  await h.sessionStore.create(
    createSessionRecord({
      sessionId: opts.sessionId,
      tenantId: "shared",
      userId: "1",
      sourceSystem: "test",
      priorTurnMessages: opts.priorTurnMessages,
      pendingLlmContinuation: opts.withPending
        ? { iteration: 1, messages: [] }
        : undefined,
      pendingWorkflowAction: opts.withPending
        ? { toolName: "rainbond_deploy", requiresApproval: true, arguments: {} }
        : undefined,
    })
  );
  await h.runStore.create(
    createRunRecord({
      runId: opts.runId,
      tenantId: "shared",
      sessionId: opts.sessionId,
      messageText: "hi",
      status: opts.status ?? "running",
    })
  );
}

describe("forceCancelRun", () => {
  it("cancels an active run and clears pending continuation slots", async () => {
    const h = makeHarness();
    await seed(h, { runId: "run_1", sessionId: "cs_1", withPending: true });
    // sanity: pending really was set before
    const before = await h.sessionStore.getById("cs_1", "shared");
    expect(before?.pendingLlmContinuation).toBeDefined();
    expect(before?.pendingWorkflowAction).toBeDefined();

    const result = await forceCancelRun(h, {
      sessionId: "cs_1",
      runId: "run_1",
      tenantId: "shared",
    });

    expect(result).toEqual({ outcome: "cancelled" });
    const run = await h.runStore.getById("run_1", "shared");
    expect(run?.status).toBe("cancelled");
    expect(run?.finishedAt).toBeTruthy();
    expect(run?.errorMessage).toBe(FORCE_CANCEL_REASON);
    const session = await h.sessionStore.getById("cs_1", "shared");
    expect(session?.pendingLlmContinuation).toBeUndefined();
    expect(session?.pendingWorkflowAction).toBeUndefined();
  });

  it("returns run_not_found for a missing run", async () => {
    const h = makeHarness();
    await h.sessionStore.create(
      createSessionRecord({
        sessionId: "cs_x",
        tenantId: "shared",
        userId: "1",
        sourceSystem: "test",
      })
    );

    const result = await forceCancelRun(h, {
      sessionId: "cs_x",
      runId: "nope",
      tenantId: "shared",
    });

    expect(result).toEqual({ outcome: "run_not_found" });
  });

  it("returns run_not_found when the run belongs to another session", async () => {
    const h = makeHarness();
    await seed(h, { runId: "run_2", sessionId: "cs_owner" });

    const result = await forceCancelRun(h, {
      sessionId: "cs_other",
      runId: "run_2",
      tenantId: "shared",
    });

    expect(result).toEqual({ outcome: "run_not_found" });
    const run = await h.runStore.getById("run_2", "shared");
    expect(run?.status).toBe("running"); // untouched
  });

  it("is idempotent: an already-terminal run is reported, not rewritten", async () => {
    const h = makeHarness();
    await seed(h, { runId: "run_3", sessionId: "cs_3", status: "completed" });

    const result = await forceCancelRun(h, {
      sessionId: "cs_3",
      runId: "run_3",
      tenantId: "shared",
    });

    expect(result).toEqual({ outcome: "already_terminal", status: "completed" });
    const run = await h.runStore.getById("run_3", "shared");
    expect(run?.status).toBe("completed");
    expect(run?.finishedAt).toBeFalsy();
  });

  it("strips orphan tool_calls from priorTurnMessages so the next turn cannot 400", async () => {
    const h = makeHarness();
    const messages: ChatMessage[] = [
      { role: "user", content: "deploy it" },
      {
        role: "assistant",
        content: "deploying",
        tool_calls: [
          { id: "t1", type: "function", function: { name: "deploy", arguments: "{}" } },
        ],
      },
      // no matching tool result → orphan tool_call left by the dead run
    ];
    await seed(h, {
      runId: "run_4",
      sessionId: "cs_4",
      priorTurnMessages: messages,
    });

    await forceCancelRun(h, {
      sessionId: "cs_4",
      runId: "run_4",
      tenantId: "shared",
    });

    const session = await h.sessionStore.getById("cs_4", "shared");
    const hasOrphan = (session?.priorTurnMessages ?? []).some(
      (m) => m.role === "assistant" && (m.tool_calls?.length ?? 0) > 0
    );
    expect(hasOrphan).toBe(false);
  });

  it("invokes requestAbort to stop a live loop before force-writing", async () => {
    const h = makeHarness();
    await seed(h, { runId: "run_5", sessionId: "cs_5" });
    const requestAbort = vi.fn().mockResolvedValue(true);

    await forceCancelRun(
      { ...h, requestAbort },
      { sessionId: "cs_5", runId: "run_5", tenantId: "shared" }
    );

    expect(requestAbort).toHaveBeenCalledWith("run_5", "shared");
    const run = await h.runStore.getById("run_5", "shared");
    expect(run?.status).toBe("cancelled");
  });

  it("still cancels when requestAbort throws (graceful signal is best-effort)", async () => {
    const h = makeHarness();
    await seed(h, { runId: "run_6", sessionId: "cs_6" });
    const requestAbort = vi.fn().mockRejectedValue(new Error("registry down"));

    const result = await forceCancelRun(
      { ...h, requestAbort },
      { sessionId: "cs_6", runId: "run_6", tenantId: "shared" }
    );

    expect(result).toEqual({ outcome: "cancelled" });
    const run = await h.runStore.getById("run_6", "shared");
    expect(run?.status).toBe("cancelled");
  });
});
