// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "../../../src/llm/openai-client";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { PersistedEventPublisher } from "../../../src/server/events/persisted-event-publisher";
import { createSseBroker } from "../../../src/server/events/sse-broker";
import { BlockEventSequenceAllocator } from "../../../src/server/events/event-sequence-allocator";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";
import { createInMemoryScheduledTaskStore } from "../../../src/server/stores/scheduled-task-store";
import { createInMemorySessionStore } from "../../../src/server/stores/session-store";

const actor = {
  tenantId: "default",
  userId: "admin-1",
  username: "admin",
  sourceSystem: "rainbond-ui",
  roles: ["enterprise_admin"],
  enterpriseId: "ent-scheduled",
  tenantName: "team-a",
  regionName: "region-a",
};

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  let value = await read();
  for (let attempt = 0; attempt < 100 && !done(value); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    value = await read();
  }
  return value;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("scheduled inspection LLM provider wiring", () => {
  it("uses the enterprise provider for assertion extraction when llmClient is undefined", async () => {
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "openai" as const,
    }));
    const chat = vi
      .spyOn(OpenAIClient.prototype, "chat")
      .mockResolvedValue({
        content: JSON.stringify({
          assertions: [
            {
              subject: "pod",
              field: "pod.ready",
              operator: "equals",
              expected: true,
              severity: "high",
              confidence: "medium",
              description: "Pod 应处于 Ready 状态",
            },
          ],
        }),
        finish_reason: "stop",
      });
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmConfigProvider: provider,
    });

    const response = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "pod-ready-check",
        prompt: "核验测试 Pod 的就绪条件",
        result_mode: "assertion",
      },
    });

    expect(response.data.assertion_extraction.status).toBe("compiling");
    expect(response.data.enabled).toBe(true);
    const compiled = await waitFor(
      () => scheduledTaskStore.getTask(actor.tenantId, response.data.task_id),
      (value) => value?.assertionExtraction?.status === "resolved"
    );
    expect(compiled?.assertions).toEqual([
      expect.objectContaining({ field: "pod.ready", expected: true, source: "llm" }),
    ]);
    expect(provider).toHaveBeenCalledWith({ enterpriseId: "ent-scheduled" });
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("keeps the requested enabled state when background assertion compilation is unresolved", async () => {
    vi.spyOn(OpenAIClient.prototype, "chat").mockResolvedValue({
      content: JSON.stringify({ assertions: [] }),
      finish_reason: "stop",
    });
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const controller = createCopilotController({
      scheduledTaskStore,
      llmConfigProvider: async () => ({
        apiKey: "provider-key",
        model: "provider-model",
        provider: "openai" as const,
      }),
    });

    const response = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "application-health-check",
        prompt: "应用运行是否正常",
        result_mode: "assertion",
        enabled: true,
        target_context: { app_id: "743", app_name: "dify" },
      },
    });

    expect(response.data.enabled).toBe(true);
    const compiled = await waitFor(
      () => scheduledTaskStore.getTask(actor.tenantId, response.data.task_id),
      (value) => value?.assertionExtraction?.status === "unresolved"
    );
    expect(compiled?.enabled).toBe(true);
    expect(compiled?.assertions).toEqual([]);

    const disabled = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: response.data.task_id },
      body: { enabled: false },
    });
    expect(disabled.data.enabled).toBe(false);

    const enabled = await controller.updateScheduledTask({
      actor: actor as any,
      params: { taskId: response.data.task_id },
      body: { enabled: true },
    });
    expect(enabled.data.enabled).toBe(true);
  });

  it("compiles assertions once before execution and does not recompile at finalization", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const eventStore = createInMemoryEventStore();
    const broker = createSseBroker(eventStore);
    const eventPublisher = new PersistedEventPublisher(
      broker,
      undefined,
      async (event) =>
        (await sessionStore.getById(event.sessionId, event.tenantId))?.context || {},
      new BlockEventSequenceAllocator(eventStore),
      async (event) => runStore.getById(event.runId, event.tenantId),
      undefined,
      async (event) => {
        if (event.type !== "chat.trace" || !(event.data as any)?.output) return;
        const session = await sessionStore.getById(event.sessionId, event.tenantId);
        const taskRunId = String(session?.context?.task_run_id || "");
        if (!taskRunId) return;
        await scheduledTaskStore.appendRunEvent({
          tenantId: event.tenantId,
          taskRunId,
          eventType: "tool.finished",
          eventData: {
            tool_name: (event.data as any).tool_name,
            tool_call_id: (event.data as any).tool_call_id,
            output_summary: (event.data as any).output,
          },
        });
      }
    );
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "openai" as const,
    }));
    let executionRound = 0;
    const chat = vi.spyOn(OpenAIClient.prototype, "chat").mockImplementation(
      async (messages) => {
        if (messages[0]?.content?.includes("定时巡检断言提取器")) {
          return {
            content: JSON.stringify({
              assertions: [
                {
                  field: "component.status",
                  operator: "in",
                  expected: ["running", "ready", "healthy"],
                  description: "组件应处于运行状态",
                },
              ],
            }),
            finish_reason: "stop",
          };
        }
        if (messages[0]?.content?.includes("AI 定时任务巡检结果 Judge")) {
          throw new Error("AI Judge should not be called after deterministic recovery");
        }
        executionRound += 1;
        if (executionRound === 1) {
          return {
            content: null,
            tool_calls: [
              {
                id: "call-status",
                type: "function",
                function: {
                  name: "rainbond_get_component_summary",
                  arguments: JSON.stringify({ service_id: "component-a" }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        }
        return {
          content: "组件 nginx 当前处于 running 状态，运行正常。",
          finish_reason: "stop",
        };
      }
    );
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_component_summary",
          inputSchema: {
            type: "object",
            properties: { service_id: { type: "string" } },
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          summary_metrics: [
            {
              subject: { kind: "component", name: "nginx", uid: "component-a" },
              metric_key: "component.status",
              value: "running",
            },
          ],
        },
        content: [],
      })),
    };
    const controller = createCopilotController({
      scheduledTaskStore,
      sessionStore,
      runStore,
      eventStore,
      broker,
      eventPublisher,
      llmConfigProvider: provider,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const task = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "legacy-component-health",
        prompt: "检查组件是否运行正常",
        result_mode: "assertion",
        target_context: { component_id: "component-a", component_name: "nginx" },
      },
    });
    expect(task.data.assertion_extraction.status).toBe("compiling");
    const compiledTask = await waitFor(
      () => scheduledTaskStore.getTask(actor.tenantId, task.data.task_id),
      (value) => value?.assertionExtraction?.status === "resolved"
    );
    expect(compiledTask?.assertions).toEqual([
      expect.objectContaining({ metric_key: "component.status" }),
    ]);

    await controller.testScheduledTask({
      actor: actor as any,
      params: { taskId: task.data.task_id },
    });
    const runs = await waitFor(
      () =>
        controller.listScheduledTaskRuns({
          actor: actor as any,
          params: { taskId: task.data.task_id },
        }),
      (value) => value.data[0]?.status === "completed"
    );

    expect(queryToolClient.callTool).toHaveBeenCalledTimes(1);
    expect(runs.data[0]).toMatchObject({
      status: "completed",
      assertions: [expect.objectContaining({ metric_key: "component.status" })],
      inspection_conclusion: expect.objectContaining({
        status: "normal",
        decision_source: "deterministic",
      }),
    });
    const extractorCalls = chat.mock.calls.filter(([messages]) =>
      messages[0]?.content?.includes("定时巡检断言提取器")
    );
    const judgeCalls = chat.mock.calls.filter(([messages]) =>
      messages[0]?.content?.includes("AI 定时任务巡检结果 Judge")
    );
    expect(extractorCalls).toHaveLength(1);
    const compilationUserPayload = JSON.parse(
      String(extractorCalls[0]?.[0]?.[1]?.content)
    );
    expect(compilationUserPayload.available_evidence).toEqual([]);
    expect(judgeCalls).toHaveLength(0);
  });

  it("uses the frozen run enterprise provider for AI Judge after the task is deleted", async () => {
    const scheduledTaskStore = createInMemoryScheduledTaskStore();
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const eventStore = createInMemoryEventStore();
    const broker = createSseBroker(eventStore);
    const eventPublisher = new PersistedEventPublisher(
      broker,
      undefined,
      async (event) =>
        (await sessionStore.getById(event.sessionId, event.tenantId))?.context || {},
      new BlockEventSequenceAllocator(eventStore),
      async (event) => runStore.getById(event.runId, event.tenantId),
      undefined,
      async (event) => {
        if (event.type !== "chat.trace" || !(event.data as any)?.output) return;
        const session = await sessionStore.getById(event.sessionId, event.tenantId);
        const taskRunId = String(session?.context?.task_run_id || "");
        if (!taskRunId) return;
        await scheduledTaskStore.appendRunEvent({
          tenantId: event.tenantId,
          taskRunId,
          eventType: "tool.finished",
          eventData: {
            tool_name: (event.data as any).tool_name,
            tool_call_id: (event.data as any).tool_call_id,
            output_summary: (event.data as any).output,
          },
        });
        await scheduledTaskStore.deleteTask(
          event.tenantId,
          String(session?.context?.task_id || "")
        );
      }
    );
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "openai" as const,
    }));
    let executionRound = 0;
    const chat = vi.spyOn(OpenAIClient.prototype, "chat").mockImplementation(
      async (messages) => {
        if (messages[0]?.content?.includes("AI 定时任务巡检结果 Judge")) {
          return {
            content: JSON.stringify({
              status: "needs_confirmation",
              confidence: "low",
              reason: "多个组件状态无法唯一归属。",
              assertions: [
                {
                  assertion_id: "ast-component-running",
                  matched: null,
                  actual: null,
                  metric_refs: [{ metric_ref_id: "3:0" }],
                  explanation: "存在多个不同组件的状态证据。",
                },
              ],
              missing_evidence: ["唯一组件身份"],
            }),
            finish_reason: "stop",
          };
        }
        executionRound += 1;
        if (executionRound === 1) {
          return {
            content: null,
            tool_calls: [
              {
                id: "call-status",
                type: "function",
                function: {
                  name: "rainbond_get_component_summary",
                  arguments: JSON.stringify({ service_id: "component-a" }),
                },
              },
            ],
            finish_reason: "tool_calls",
          };
        }
        return { content: "组件状态证据存在冲突。", finish_reason: "stop" };
      }
    );
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_component_summary",
          inputSchema: {
            type: "object",
            properties: { service_id: { type: "string" } },
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          summary_metrics: [
            {
              subject: "component",
              subject_uid: "component-a",
              metric_key: "component.status",
              value: "running",
            },
            {
              subject: "component",
              subject_uid: "component-b",
              metric_key: "component.status",
              value: "closed",
            },
          ],
        },
        content: [],
      })),
    };
    const controller = createCopilotController({
      scheduledTaskStore,
      sessionStore,
      runStore,
      eventStore,
      broker,
      eventPublisher,
      llmConfigProvider: provider,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const task = await controller.createScheduledTask({
      actor: actor as any,
      body: {
        name: "component-status-check",
        prompt: "组件必须处于运行状态",
        result_mode: "assertion",
        assertions: [
          {
            assertion_id: "ast-component-running",
            subject: "component",
            field: "component.status",
            metric_key: "component.status",
            quantifier: "single",
            operator: "in",
            expected: ["running", "ready", "healthy"],
            severity: "high",
            confidence: "high",
            description: "组件应处于运行状态",
          },
        ],
      },
    });

    await controller.testScheduledTask({
      actor: actor as any,
      params: { taskId: task.data.task_id },
    });
    const runs = await waitFor(
      () =>
        controller.listScheduledTaskRuns({
          actor: actor as any,
          params: { taskId: task.data.task_id },
        }),
      (value) => value.data[0]?.status === "completed"
    );
    const events = await scheduledTaskStore.listRunEvents(
      actor.tenantId,
      runs.data[0].task_run_id
    );

    expect(runs.data[0].actor_snapshot).toMatchObject({
      enterprise_id: "ent-scheduled",
    });
    await expect(
      scheduledTaskStore.getTask(actor.tenantId, task.data.task_id)
    ).resolves.toBeNull();
    expect(queryToolClient.callTool).toHaveBeenCalledTimes(1);
    expect(events.map((event) => event.eventType)).toContain("tool.finished");
    expect(runs.data[0]).toMatchObject({
      status: "completed",
      inspection_conclusion: expect.objectContaining({
        decision_source: "ai_judge",
      }),
    });
    const judgeCalls = chat.mock.calls.filter(([messages]) =>
      messages[0]?.content?.includes("AI 定时任务巡检结果 Judge")
    );
    expect(judgeCalls).toHaveLength(1);
    expect(provider).toHaveBeenCalledWith({ enterpriseId: "ent-scheduled" });
    expect(provider.mock.calls.every(([context]) => context?.enterpriseId === "ent-scheduled"))
      .toBe(true);
  });
});
