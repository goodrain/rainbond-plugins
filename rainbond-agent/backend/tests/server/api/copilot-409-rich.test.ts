// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildUserMessageExcerpt,
  createCopilotController,
  describePhase,
} from "../../../src/server/controllers/copilot-controller";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import {
  createInMemoryEventStore,
  type EventRecord,
} from "../../../src/server/stores/event-store";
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

async function seedActiveRun(
  stores: ReturnType<typeof buildStores>,
  sessionId: string,
  message: string,
  status: "running" | "waiting_approval" = "running"
) {
  await stores.runStore.create({
    runId: "run_active",
    tenantId: "t_1",
    sessionId,
    messageText: message,
    status,
    startedAt: new Date().toISOString(),
    executionState: {
      iteration: 3,
      messages: [],
      pendingApprovals: [],
      completedToolCallIds: [],
      finalOutput: null,
      status: "running",
      nextStep: { type: "interruption" },
    } as any,
  });
  const session = await stores.sessionStore.getById(sessionId, "t_1");
  if (session) {
    await stores.sessionStore.update({ ...session, latestRunId: "run_active" });
  }
}

describe("createMessageRun — rich 409 conflict response", () => {
  it("returns 409 with full current_run payload when a run is in progress", async () => {
    const stores = buildStores();
    const controller = createCopilotController({ llmClient: null, ...stores });
    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    const sid = session.data.session_id;
    await seedActiveRun(stores, sid, "请帮我查一下 frontend 组件最近 1 小时的日志");

    // Add a recent trace event so describePhase has data.
    await stores.eventStore.append({
      tenantId: "t_1",
      sessionId: sid,
      runId: "run_active",
      sequence: 5,
      eventType: "chat.trace",
      payload: { data: { tool_name: "rainbond_query_apps" } },
      createdAt: new Date().toISOString(),
    });

    const res: any = await controller.createMessageRun({
      actor: baseActor,
      params: { sessionId: sid },
      body: { message: "another task" },
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("run_in_progress");
    expect(res.body.retry_after_seconds).toBe(30);
    expect(res.body.current_run).toMatchObject({
      run_id: "run_active",
      status: "running",
      iteration: 3,
    });
    expect(res.body.current_run.user_message_excerpt).toContain("frontend");
    expect(res.body.current_run.current_phase).toBe(
      "调用工具 rainbond_query_apps 中"
    );
    expect(typeof res.body.current_run.started_at).toBe("string");
  });

  it("does not 409 when the latest run has already terminated", async () => {
    const stores = buildStores();
    const controller = createCopilotController({ llmClient: null, ...stores });
    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    const sid = session.data.session_id;
    // Seed a completed run as the latest.
    await stores.runStore.create({
      runId: "run_done",
      tenantId: "t_1",
      sessionId: sid,
      messageText: "old",
      status: "completed",
      startedAt: new Date().toISOString(),
    });
    const sessionRow = await stores.sessionStore.getById(sid, "t_1");
    if (sessionRow) {
      await stores.sessionStore.update({
        ...sessionRow,
        latestRunId: "run_done",
      });
    }
    const res: any = await controller.createMessageRun({
      actor: baseActor,
      params: { sessionId: sid },
      body: { message: "new task" },
    });
    // No 409 path; happy path returns `{ data: ... }`.
    expect(res.status).toBeUndefined();
    expect(res.data?.run_id).toMatch(/^run_/);
  });

  it("waiting_approval is also a conflict (richer than just running)", async () => {
    const stores = buildStores();
    const controller = createCopilotController({ llmClient: null, ...stores });
    const session = await controller.createSession({
      actor: baseActor,
      body: {},
    });
    const sid = session.data.session_id;
    await seedActiveRun(stores, sid, "approve me", "waiting_approval");
    const res: any = await controller.createMessageRun({
      actor: baseActor,
      params: { sessionId: sid },
      body: { message: "x" },
    });
    expect(res.status).toBe(409);
    expect(res.body.current_run.status).toBe("waiting_approval");
  });
});

describe("describePhase / buildUserMessageExcerpt unit table", () => {
  function trace(eventType: string, payload: Record<string, unknown> = {}): EventRecord {
    return {
      tenantId: "t",
      sessionId: "s",
      runId: "r",
      sequence: 1,
      eventType,
      payload,
      createdAt: new Date().toISOString(),
    };
  }

  it("translates known event types", () => {
    expect(describePhase(trace("llm.assistant.delta"))).toBe("正在生成回复");
    expect(describePhase(trace("approval.requested"))).toBe("等待审批");
    expect(describePhase(trace("run.started"))).toBe("正在分析请求");
    expect(
      describePhase(
        trace("chat.trace", { data: { tool_name: "rainbond_query_apps" } })
      )
    ).toBe("调用工具 rainbond_query_apps 中");
  });

  it("falls back gracefully on unknown / null", () => {
    expect(describePhase(null)).toBe("正在分析请求");
    expect(describePhase(trace("anything.weird"))).toBe("执行中");
  });

  it("user_message_excerpt truncates at 100 chars with ellipsis", () => {
    const long = "我".repeat(200);
    const truncated = buildUserMessageExcerpt(long);
    expect(truncated.length).toBe(101); // 100 chars + ellipsis
    expect(truncated.endsWith("…")).toBe(true);
    expect(buildUserMessageExcerpt("short")).toBe("short");
    expect(buildUserMessageExcerpt(undefined)).toBe("");
  });
});
