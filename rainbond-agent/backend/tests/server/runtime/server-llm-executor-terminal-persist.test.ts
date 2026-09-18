// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";
import type { ChatMessage } from "../../../src/llm/types";

const params = {
  actor: { tenantId: "t_1" },
  sessionId: "cs_1",
  runId: "run_1",
} as any;

function createExecutor(persistTurnHistory?: ReturnType<typeof vi.fn>): any {
  const deps = {
    broker: {} as any,
    eventPublisher: {} as any,
    ...(persistTurnHistory ? { persistTurnHistory } : {}),
  };
  return new ServerLlmExecutor(deps as any);
}

describe("ServerLlmExecutor.persistMessagesOnTerminalFailure", () => {
  it("persists completed tool work and strips the trailing orphan tool_calls", async () => {
    const persistTurnHistory = vi.fn(async () => undefined);
    const executor = createExecutor(persistTurnHistory);

    const messages: ChatMessage[] = [
      { role: "user", content: "部署 chatwoot" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_ok",
            type: "function",
            function: {
              name: "rainbond_create_component_from_image",
              arguments: '{"image":"redis:alpine"}',
            },
          },
        ],
      },
      {
        role: "tool",
        content: '{"ok":true}',
        name: "rainbond_create_component_from_image",
        tool_call_id: "call_ok",
      },
      {
        // Run died while this tool_call was in flight (e.g. truncated JSON):
        // no tool result exists, so it must be stripped before persisting.
        role: "assistant",
        content: "继续创建 Rails",
        tool_calls: [
          {
            id: "call_orphan",
            type: "function",
            function: {
              name: "rainbond_create_component_from_source",
              arguments: '{"git_url":"https://github.com/chat',
            },
          },
        ],
      },
    ];

    await executor.persistMessagesOnTerminalFailure(params, { messages });

    expect(persistTurnHistory).toHaveBeenCalledTimes(1);
    const persisted = persistTurnHistory.mock.calls[0][0] as any;
    expect(persisted.sessionId).toBe("cs_1");
    const out = persisted.messages as ChatMessage[];
    // 已完成的 mutating 调用（assistant tool_calls + tool result）必须保留
    expect(out.some((m) => m.role === "tool" && m.tool_call_id === "call_ok")).toBe(true);
    // 尾部孤儿 tool_calls 必须被剥离，剩下的历史对 OpenAI 兼容端合法
    const last = out[out.length - 1];
    expect(last.role).toBe("assistant");
    expect(last.content).toBe("继续创建 Rails");
    expect(last.tool_calls).toBeUndefined();
  });

  it("is a no-op without messages or without the persistTurnHistory dep", async () => {
    const persistTurnHistory = vi.fn(async () => undefined);
    const executor = createExecutor(persistTurnHistory);
    await executor.persistMessagesOnTerminalFailure(params, null);
    await executor.persistMessagesOnTerminalFailure(params, { messages: [] });
    expect(persistTurnHistory).not.toHaveBeenCalled();

    const bare = createExecutor();
    await expect(
      bare.persistMessagesOnTerminalFailure(params, {
        messages: [{ role: "user", content: "hi" }],
      })
    ).resolves.toBeUndefined();
  });

  it("never throws when persistence itself fails", async () => {
    const persistTurnHistory = vi.fn(async () => {
      throw new Error("db down");
    });
    const executor = createExecutor(persistTurnHistory);
    await expect(
      executor.persistMessagesOnTerminalFailure(params, {
        messages: [{ role: "user", content: "hi" }],
      })
    ).resolves.toBeUndefined();
  });
});
