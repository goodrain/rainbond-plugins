// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";
import { createPollingGuardState } from "../../../src/server/runtime/polling-guard";

function createExecutor(): any {
  return new ServerLlmExecutor({
    broker: { replay: vi.fn(async () => []) },
    eventPublisher: { publish: vi.fn(async () => undefined) },
  } as any);
}

function buildToolCall(name: string, args: Record<string, unknown>, id: string) {
  return {
    id,
    type: "function" as const,
    function: {
      name,
      arguments: JSON.stringify(args),
    },
  };
}

function buildMcpContext(client: any) {
  const toolNames = [
    "rainbond_get_component_summary",
    "rainbond_get_component_build_logs",
  ];
  return {
    client,
    readOnlyDefinitions: [],
    mutableDefinitions: [],
    byName: new Map(toolNames.map((name) => [name, { name, inputSchema: {} }])),
  };
}

describe("ServerLlmExecutor polling guard", () => {
  it("does not call the same polling MCP type twice while a component is still building", async () => {
    const executor = createExecutor();
    const pollingGuardState = createPollingGuardState();
    const client = {
      callTool: vi.fn(async () => ({
        structuredContent: {
          pending: true,
          logs: [],
        },
      })),
    };
    const executeParams = {
      actor: { tenantId: "tenant-1", userId: "user-1" },
      sessionId: "session-1",
      runId: "run-1",
      message: "看一下构建日志",
      sessionContext: {},
    };

    const firstCall = buildToolCall(
      "rainbond_get_component_build_logs",
      { service_id: "svc-react", event_id: "event-1" },
      "call-1"
    );
    await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: {
        state: {} as any,
        iteration: 1,
        response: { content: null, finish_reason: "tool_calls" },
        toolCalls: [firstCall],
        toolIndex: 0,
        toolCall: firstCall,
      },
      mcpToolContext: buildMcpContext(client),
      toolResultCache: new Map(),
      pollingGuardState,
    });

    const secondCall = buildToolCall(
      "rainbond_get_component_build_logs",
      { service_id: "svc-react", event_id: "event-1" },
      "call-2"
    );
    const result = await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: {
        state: {} as any,
        iteration: 2,
        response: { content: null, finish_reason: "tool_calls" },
        toolCalls: [secondCall],
        toolIndex: 0,
        toolCall: secondCall,
      },
      mcpToolContext: buildMcpContext(client),
      toolResultCache: new Map(),
      pollingGuardState,
    });

    expect(client.callTool).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.content)).toMatchObject({
      polling_deferred: true,
      polling_type: "build_logs",
      service_id: "svc-react",
      event_id: "event-1",
    });
  });
});
