// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import {
  __resetRunAbortRegistryForTests,
  initRunAbortRegistry,
} from "../../../src/server/runtime/run-abort-registry";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";
import { createInMemorySessionStore } from "../../../src/server/stores/session-store";

const baseActor = {
  tenantId: "t_1",
  userId: "u_1",
  username: "alice",
  sourceSystem: "ops-console",
  roles: [] as string[],
};

function buildStores() {
  return {
    sessionStore: createInMemorySessionStore(),
    runStore: createInMemoryRunStore(),
    approvalStore: createInMemoryApprovalStore(),
    eventStore: createInMemoryEventStore(),
  };
}

async function flushPendingTimers() {
  // Yield to let the queued setTimeout(..., 0) run.
  await new Promise((r) => setTimeout(r, 10));
}

describe("DELETE /api/v1/copilot/sessions/:sessionId — clear protocol", () => {
  it("returns 202 with cleared_at + ack and tombstones the session", async () => {
    const stores = buildStores();
    initRunAbortRegistry(stores.runStore);
    const controller = createCopilotController({ llmClient: null, ...stores });

    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    const res: any = await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: session.data.session_id },
    });
    expect(res.status).toBe(202);
    expect(res.body.ack).toBe(true);
    expect(typeof res.body.cleared_at).toBe("string");

    // Soft-delete invariant: subsequent reads see not-found.
    const after = await stores.sessionStore.getById(
      session.data.session_id,
      "t_1"
    );
    expect(after).toBeNull();
    __resetRunAbortRegistryForTests();
  });

  it("is idempotent — second DELETE returns 204", async () => {
    const stores = buildStores();
    initRunAbortRegistry(stores.runStore);
    const controller = createCopilotController({ llmClient: null, ...stores });

    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: session.data.session_id },
    });
    const second: any = await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: session.data.session_id },
    });
    expect(second.status).toBe(204);
    __resetRunAbortRegistryForTests();
  });

  it("fires the abort signal for an in-flight run before tombstoning", async () => {
    const stores = buildStores();
    initRunAbortRegistry(stores.runStore);
    const controller = createCopilotController({ llmClient: null, ...stores });

    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    // Seed an in-flight run directly to avoid spinning the executor.
    await stores.runStore.create({
      runId: "run_x",
      tenantId: "t_1",
      sessionId: session.data.session_id,
      messageText: "long task",
      status: "running",
      startedAt: new Date().toISOString(),
    });
    // Make the session point at it so the controller's listBySession finds it.
    const stored = await stores.sessionStore.getById(
      session.data.session_id,
      "t_1"
    );
    if (stored) {
      await stores.sessionStore.update({ ...stored, latestRunId: "run_x" });
    }

    await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: session.data.session_id },
    });
    expect(await stores.runStore.getCancelRequested("run_x", "t_1")).toBe(
      true
    );
    __resetRunAbortRegistryForTests();
  });

  it("after clear, sending a new message no longer sees the old session (caller can mint fresh one)", async () => {
    const stores = buildStores();
    initRunAbortRegistry(stores.runStore);
    const controller = createCopilotController({
      llmClient: { chat: vi.fn(async () => ({ content: "ok", finish_reason: "stop" })) } as any,
      ...stores,
    });

    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: session.data.session_id },
    });
    // Confirm: sessionService.getSession throws → caller would mint a new session.
    await expect(
      controller.createMessageRun({
        actor: baseActor,
        params: { sessionId: session.data.session_id },
        body: { message: "still there?" },
      })
    ).rejects.toThrow(/Session not found/);
    __resetRunAbortRegistryForTests();
  });

  it("schedules async hard-delete that wipes events, approvals, runs, session", async () => {
    const stores = buildStores();
    initRunAbortRegistry(stores.runStore);
    const controller = createCopilotController({ llmClient: null, ...stores });

    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    const sid = session.data.session_id;
    await stores.runStore.create({
      runId: "run_h",
      tenantId: "t_1",
      sessionId: sid,
      messageText: "x",
      status: "completed",
      startedAt: new Date().toISOString(),
    });
    await stores.eventStore.append({
      tenantId: "t_1",
      sessionId: sid,
      runId: "run_h",
      sequence: 1,
      eventType: "run.status",
      payload: { status: "done" },
      createdAt: new Date().toISOString(),
    });
    await stores.approvalStore.create({
      approvalId: "ap_h",
      tenantId: "t_1",
      sessionId: sid,
      runId: "run_h",
      skillId: "x",
      description: "x",
      risk: "high",
      status: "pending",
      requestedBy: "u_1",
      requestedAt: new Date().toISOString(),
    });
    await controller.deleteSession({
      actor: baseActor,
      params: { sessionId: sid },
    });
    await flushPendingTimers();

    expect(await stores.runStore.listBySession(sid, "t_1")).toEqual([]);
    expect(await stores.eventStore.listByRun("run_h", "t_1")).toEqual([]);
    expect(
      await stores.approvalStore.listPendingBySession(sid, "t_1")
    ).toEqual([]);
    // Session row physically gone.
    const stale = await stores.sessionStore.findStaleCleared({
      olderThanMs: -1,
    });
    expect(stale).toEqual([]);
    __resetRunAbortRegistryForTests();
  });
});
