// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";
import {
  createCurrentUserCacheState,
  createMutatingCallGuardState,
} from "../../../src/server/runtime/mutating-call-guard";

function createExecutor(): any {
  return new ServerLlmExecutor({
    broker: { replay: vi.fn(async () => []) },
    eventPublisher: { publish: vi.fn(async () => undefined) },
  } as any);
}

function buildToolCall(
  name: string,
  args: Record<string, unknown>,
  id: string
) {
  return {
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  };
}

function buildMcpContext(client: any, toolNames: string[]) {
  return {
    client,
    readOnlyDefinitions: [],
    mutableDefinitions: [],
    byName: new Map(
      toolNames.map((name) => [name, { name, inputSchema: {} }])
    ),
  };
}

const executeParams = {
  actor: { tenantId: "tenant-1", userId: "user-1" },
  sessionId: "session-1",
  runId: "run-1",
  message: "部署 dify",
  sessionContext: {},
};

function loopParamsFor(toolCall: any) {
  return {
    state: {
      messages: [],
      completedMutationTargets: [],
      failedDestructiveTargets: [],
    } as any,
    iteration: 1,
    response: { content: null, finish_reason: "tool_calls" },
    toolCalls: [toolCall],
    toolIndex: 0,
    toolCall,
  };
}

describe("ServerLlmExecutor mutating dedup guard", () => {
  it("intercepts an identical successful mutating call without re-hitting MCP", async () => {
    const executor = createExecutor();
    const mutatingCallGuardState = createMutatingCallGuardState();
    const tool = "rainbond_check_component";
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: { ok: true, msg_show: "dependency linked" },
      })),
    };
    const args = { service_id: "svc-1", region_name: "rg" };

    const first = await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(buildToolCall(tool, args, "call-1")),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      mutatingCallGuardState,
    });
    expect(first.type).toBe("tool_output");
    expect(client.callTool).toHaveBeenCalledTimes(1);

    // Same args, different key order → still deduped.
    const second = await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(
        buildToolCall(
          tool,
          { region_name: "rg", service_id: "svc-1" },
          "call-2"
        )
      ),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      mutatingCallGuardState,
    });

    expect(client.callTool).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(second.content);
    expect(payload.deduplicated).toBe(true);
    expect(payload.previous_result_summary).toContain("dependency linked");
  });

  it("allows a retry when the prior mutating call failed", async () => {
    const executor = createExecutor();
    const mutatingCallGuardState = createMutatingCallGuardState();
    const tool = "rainbond_check_component";
    const client = {
      callTool: vi.fn(async () => ({
        isError: true,
        structuredContent: { error: "transient" },
      })),
    };
    const args = { service_id: "svc-1" };

    await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(buildToolCall(tool, args, "call-1")),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      mutatingCallGuardState,
    });

    await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(buildToolCall(tool, args, "call-2")),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      mutatingCallGuardState,
    });

    // Both attempts reach MCP because the first failed (not recorded).
    expect(client.callTool).toHaveBeenCalledTimes(2);
  });
});

describe("ServerLlmExecutor get_current_user cache", () => {
  it("serves the second get_current_user from the per-run cache", async () => {
    const executor = createExecutor();
    const currentUserCacheState = createCurrentUserCacheState();
    const tool = "rainbond_get_current_user";
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: { user_id: "u-1", nick_name: "alice" },
      })),
    };

    await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(buildToolCall(tool, {}, "call-1")),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      currentUserCacheState,
    });

    const second = await executor.handleRunLoopToolCall({
      executeParams,
      loopParams: loopParamsFor(buildToolCall(tool, {}, "call-2")),
      mcpToolContext: buildMcpContext(client, [tool]),
      toolResultCache: new Map(),
      pollingGuardState: { targets: new Map() },
      currentUserCacheState,
    });

    // Only the first call reaches MCP; the second is served from cache.
    expect(client.callTool).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(second.content);
    expect(payload.structuredContent.user_id).toBe("u-1");
    expect(payload.cache_note).toContain("缓存结果");
  });
});
