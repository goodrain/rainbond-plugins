import { describe, expect, it, vi } from "vitest";
import { PersistedEventPublisher } from "./persisted-event-publisher.js";
import type { SseBroker } from "./sse-broker.js";
import type {
  TelemetryClient,
  TelemetryEvent,
} from "../telemetry/types.js";
import type { RunRecord } from "../stores/run-store.js";

function makeBroker(): SseBroker {
  return {
    publish: vi.fn(async () => {}),
    replay: vi.fn(async () => []),
    subscribe: vi.fn(() => () => {}),
  };
}

function makeTelemetry(): TelemetryClient & {
  events: TelemetryEvent[];
} {
  const events: TelemetryEvent[] = [];
  return {
    events,
    enqueue: vi.fn(async (event) => {
      events.push(event as TelemetryEvent);
    }),
    flush: vi.fn(async () => {}),
    heartbeat: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: "run_1",
    tenantId: "tenant_1",
    sessionId: "session_1",
    messageText: "hello",
    status: "completed",
    startedAt: "2026-05-21T00:00:00.000Z",
    finishedAt: "2026-05-21T00:00:02.500Z",
    ...overrides,
  };
}

async function publishAssistantMessage(
  publisher: PersistedEventPublisher,
  content: string,
  sequence: number
): Promise<void> {
  await publisher.publish({
    type: "chat.message",
    tenantId: "tenant_1",
    sessionId: "session_1",
    runId: "run_1",
    sequence,
    data: { role: "assistant", content },
  });
}

describe("PersistedEventPublisher.run.completed telemetry", () => {
  it("emits agent.run.completed when run.status SSE done arrives and run is terminal", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    expect(telemetry.events).toHaveLength(1);
    const ev = telemetry.events[0];
    expect(ev.event_kind).toBe("agent.run.completed");
    expect(ev.event_id).toBe("evt_run_1_completed");
    expect(ev.status).toBe("success");
    expect(ev.duration_ms).toBe(2500);
    expect((ev.payload as any).run_status).toBe("completed");
    expect((ev.payload as any).tool_call_count).toBe(0);
  });

  it("uses error status and classifies error code for failed run", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun({
      status: "failed",
      errorMessage: "401 Unauthorized",
    });
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "error" },
    });

    expect(telemetry.events).toHaveLength(1);
    expect(telemetry.events[0].status).toBe("error");
    expect(telemetry.events[0].error_code).toBe("auth");
    expect(telemetry.events[0].error_message).toBe("401 Unauthorized");
  });

  it("derives tool_call_count from executionState.completedToolCallIds", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun({
      executionState: {
        runId: "run_1",
        sessionId: "session_1",
        tenantId: "tenant_1",
        messages: [],
        iteration: 1,
        nextStep: { type: "final_output" } as any,
        pendingApprovals: [],
        completedToolCallIds: ["tc_1", "tc_2", "tc_3"],
        finalOutput: "done",
        status: "completed",
      },
    });
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    expect((telemetry.events[0].payload as any).tool_call_count).toBe(3);
  });

  it("dedupes a second run.status for the same run", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });
    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 8,
      data: { status: "done" },
    });

    expect(telemetry.events).toHaveLength(1);
  });

  it("does not emit when SSE status is not terminal", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => makeRun()
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "thinking" },
    });

    expect(telemetry.events).toHaveLength(0);
  });

  it("does not emit when resolveRun returns non-terminal RunRecord", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => makeRun({ status: "running" })
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    expect(telemetry.events).toHaveLength(0);
  });

  it("reportRunCompleted emits success after the controller persists the terminal status, even though the SSE run.status:done raced ahead of the store update", async () => {
    // Reproduces the production race (telemetry success-rate 0%):
    //   1. The LLM executor publishes run.status:done from inside execute()
    //      while the run row is still "running".
    //   2. The controller persists the row as "completed" afterwards.
    // The SSE-triggered path must bail at step 1 (store not terminal yet),
    // and the controller's explicit reportRunCompleted at step 2 must emit
    // the success completion exactly once.
    const telemetry = makeTelemetry();
    let storeStatus: RunRecord["status"] = "running";
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => makeRun({ status: storeStatus })
    );

    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });
    expect(telemetry.events).toHaveLength(0);

    storeStatus = "completed";
    await publisher.reportRunCompleted({
      run: makeRun({ status: "completed" }),
      sessionId: "session_1",
    });

    expect(telemetry.events).toHaveLength(1);
    const ev = telemetry.events[0];
    expect(ev.event_kind).toBe("agent.run.completed");
    expect(ev.event_id).toBe("evt_run_1_completed");
    expect(ev.status).toBe("success");
    expect(ev.duration_ms).toBe(2500);
    expect((ev.payload as any).run_status).toBe("completed");
  });

  it("reportRunCompleted does not double-emit when the SSE path already reported the run", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    // SSE path reaches a terminal store row first and emits.
    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });
    // Controller also reports it; the shared dedupe guard must suppress.
    await publisher.reportRunCompleted({ run, sessionId: "session_1" });

    expect(telemetry.events).toHaveLength(1);
  });

  it("reportRunCompleted ignores a non-terminal run record", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry
    );

    await publisher.reportRunCompleted({
      run: makeRun({ status: "running" }),
      sessionId: "session_1",
    });

    expect(telemetry.events).toHaveLength(0);
  });

  it("reportRunCompleted classifies error code for a failed run record", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry
    );

    await publisher.reportRunCompleted({
      run: makeRun({ status: "failed", errorMessage: "404 not found" }),
      sessionId: "session_1",
    });

    expect(telemetry.events).toHaveLength(1);
    expect(telemetry.events[0].status).toBe("error");
    expect(telemetry.events[0].error_code).toBe("not_found");
    expect(telemetry.events[0].error_message).toBe("404 not found");
  });

  it("reportRunCompleted never throws when telemetry enqueue rejects", async () => {
    const telemetry = makeTelemetry();
    (telemetry.enqueue as any).mockImplementation(async () => {
      throw new Error("boom");
    });
    const publisher = new PersistedEventPublisher(makeBroker(), telemetry);

    await expect(
      publisher.reportRunCompleted({
        run: makeRun(),
        sessionId: "session_1",
      })
    ).resolves.toBeUndefined();
  });

  it("never throws when telemetry enqueue rejects", async () => {
    const telemetry = makeTelemetry();
    (telemetry.enqueue as any).mockImplementation(async () => {
      throw new Error("boom");
    });
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => makeRun()
    );

    await expect(
      publisher.publish({
        type: "run.status",
        tenantId: "tenant_1",
        sessionId: "session_1",
        runId: "run_1",
        sequence: 7,
        data: { status: "done" },
      })
    ).resolves.toBeDefined();
  });
});

describe("PersistedEventPublisher.reportSkillSelected (GAP-B: select_skill_* coverage)", () => {
  it("emits agent.skill.called for an LLM-expanded sub-skill", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(makeBroker(), telemetry);

    await publisher.reportSkillSelected({
      workflowId: "rainbond-fullstack-bootstrap",
      workflowName: "Rainbond Fullstack Bootstrap",
      sessionId: "session_1",
      runId: "run_1",
      source: "select_skill",
      context: { view: "team" },
    });

    expect(telemetry.events).toHaveLength(1);
    const ev = telemetry.events[0];
    expect(ev.event_kind).toBe("agent.skill.called");
    expect(ev.name).toBe("rainbond-fullstack-bootstrap");
    expect(ev.status).toBe("success");
    expect((ev.payload as any).workflow_name).toBe("Rainbond Fullstack Bootstrap");
    expect((ev.payload as any).source).toBe("select_skill");
    expect((ev.context as any).view).toBe("team");
  });

  it("counts distinct sub-skills within one run but dedupes a repeat", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(makeBroker(), telemetry);

    await publisher.reportSkillSelected({
      workflowId: "rainbond-fullstack-bootstrap",
      sessionId: "session_1",
      runId: "run_1",
    });
    await publisher.reportSkillSelected({
      workflowId: "rainbond-fullstack-troubleshooter",
      sessionId: "session_1",
      runId: "run_1",
    });
    // Re-expanding the same skill in the same run must not double-count.
    await publisher.reportSkillSelected({
      workflowId: "rainbond-fullstack-bootstrap",
      sessionId: "session_1",
      runId: "run_1",
    });

    expect(telemetry.events).toHaveLength(2);
    expect(telemetry.events.map((e) => e.name).sort()).toEqual([
      "rainbond-fullstack-bootstrap",
      "rainbond-fullstack-troubleshooter",
    ]);
  });

  it("ignores an empty workflowId", async () => {
    const telemetry = makeTelemetry();
    const publisher = new PersistedEventPublisher(makeBroker(), telemetry);

    await publisher.reportSkillSelected({
      workflowId: "",
      sessionId: "session_1",
      runId: "run_1",
    });

    expect(telemetry.events).toHaveLength(0);
  });

  it("never throws when telemetry enqueue rejects", async () => {
    const telemetry = makeTelemetry();
    (telemetry.enqueue as any).mockImplementation(async () => {
      throw new Error("boom");
    });
    const publisher = new PersistedEventPublisher(makeBroker(), telemetry);

    await expect(
      publisher.reportSkillSelected({
        workflowId: "rainbond-fullstack-bootstrap",
        sessionId: "session_1",
        runId: "run_1",
      })
    ).resolves.toBeUndefined();
  });
});

describe("PersistedEventPublisher.answer telemetry (agent.answer.created)", () => {
  it("emits agent.answer.created with the final assistant message captured from the event stream", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    // The final answer arrives as a chat.message before the terminal run.status.
    await publishAssistantMessage(
      publisher,
      "你的应用启动失败是因为端口未监听。",
      6
    );
    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    expect(telemetry.events).toHaveLength(2);
    const completed = telemetry.events[0];
    const answer = telemetry.events[1];
    expect(completed.event_kind).toBe("agent.run.completed");
    expect(answer.event_kind).toBe("agent.answer.created");
    expect(answer.event_id).toBe("evt_run_1_answer");
    expect(answer.run_id).toBe("run_1");
    expect(answer.session_id).toBe("session_1");
    expect(answer.status).toBe("success");
    expect((answer.payload as any).answer_text).toBe(
      "你的应用启动失败是因为端口未监听。"
    );
    expect((answer.payload as any).answer_truncated).toBe(false);
    expect((answer.payload as any).answer_length).toBe(
      "你的应用启动失败是因为端口未监听。".length
    );
  });

  it("keeps the latest assistant message when several stream in one run", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publishAssistantMessage(publisher, "中间思考过程", 4);
    await publishAssistantMessage(publisher, "最终给用户的答复", 6);
    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "done" },
    });

    const answer = telemetry.events.find(
      (e) => e.event_kind === "agent.answer.created"
    );
    expect((answer!.payload as any).answer_text).toBe("最终给用户的答复");
  });

  it("truncates an over-limit answer and flags answer_truncated with the original length", async () => {
    const telemetry = makeTelemetry();
    const longAnswer = "a".repeat(9000);
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publishAssistantMessage(publisher, longAnswer, 6);
    await publisher.reportRunCompleted({ run, sessionId: "session_1" });

    const answer = telemetry.events.find(
      (e) => e.event_kind === "agent.answer.created"
    );
    expect(answer).toBeDefined();
    expect((answer!.payload as any).answer_text).toHaveLength(8000);
    expect((answer!.payload as any).answer_truncated).toBe(true);
    expect((answer!.payload as any).answer_length).toBe(9000);
  });

  it("does not emit an answer for a failed run", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun({ status: "failed", errorMessage: "boom" });
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publishAssistantMessage(publisher, "部分输出", 6);
    await publisher.publish({
      type: "run.status",
      tenantId: "tenant_1",
      sessionId: "session_1",
      runId: "run_1",
      sequence: 7,
      data: { status: "error" },
    });

    expect(
      telemetry.events.some((e) => e.event_kind === "agent.answer.created")
    ).toBe(false);
  });

  it("does not emit an answer when no assistant message was captured", async () => {
    const telemetry = makeTelemetry();
    const run = makeRun();
    const publisher = new PersistedEventPublisher(
      makeBroker(),
      telemetry,
      undefined,
      undefined,
      async () => run
    );

    await publisher.reportRunCompleted({ run, sessionId: "session_1" });

    expect(
      telemetry.events.some((e) => e.event_kind === "agent.answer.created")
    ).toBe(false);
  });
});
