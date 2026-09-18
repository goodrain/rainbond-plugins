// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  sanitizeScheduledTaskAssistantContent,
  ServerLlmExecutor,
} from "../../../src/server/runtime/server-llm-executor";
import type {
  ChatCallOptions,
  ChatCompletionResponse,
  ChatMessage,
  ToolDefinition,
} from "../../../src/llm/types";

class ContextBoundStreamClient {
  private readonly config = { content: "流式回复正常" };

  async chat(): Promise<ChatCompletionResponse> {
    return { content: "非流式回复", finish_reason: "stop" };
  }

  async streamChat(
    _messages: ChatMessage[],
    _tools?: ToolDefinition[],
    onChunk?: (chunk: string) => void | Promise<void>,
    _onReasoningChunk?: (chunk: string) => void | Promise<void>,
    _options?: ChatCallOptions
  ): Promise<ChatCompletionResponse> {
    await onChunk?.(this.config.content);
    return {
      content: this.config.content,
      finish_reason: "stop",
    };
  }
}

describe("ServerLlmExecutor stream client invocation", () => {
  it("keeps class method context when calling streamChat", async () => {
    const publish = vi.fn(async () => undefined);
    const executor = new ServerLlmExecutor({
      broker: {} as any,
      eventPublisher: { publish } as any,
      llmClient: new ContextBoundStreamClient(),
    } as any);

    await expect(
      executor.execute({
        actor: { tenantId: "tenant-1", enterpriseId: "ent-1" },
        sessionId: "session-1",
        runId: "run-1",
        message: "你好",
        sessionContext: {},
      } as any)
    ).resolves.toBe("completed");

    expect(
      publish.mock.calls.some(
        ([event]) =>
          event.type === "chat.message.completed" &&
          event.data.content === "流式回复正常"
      )
    ).toBe(true);
  });

  it("constrains scheduled task output to execution results without follow-up prompts", async () => {
    const publish = vi.fn(async () => undefined);
    const chat = vi.fn(async (messages: ChatMessage[]) => {
      expect(
        messages.some(
          (message) =>
            message.role === "system" &&
            typeof message.content === "string" &&
            message.content.includes("定时任务输出约束")
        )
      ).toBe(true);
      return {
        content:
          "组件 demo-2048 当前状态为 waiting，Pod 正在初始化中。\n\n建议稍等 1-2 分钟后再查看状态。\n需要我现在再检查一下吗？",
        finish_reason: "stop" as const,
      };
    });
    const executor = new ServerLlmExecutor({
      broker: {} as any,
      eventPublisher: { publish } as any,
      llmClient: { chat },
    } as any);

    await expect(
      executor.execute({
        actor: {
          tenantId: "tenant-1",
          enterpriseId: "ent-1",
          sourceSystem: "scheduled_task",
        },
        sessionId: "session-1",
        runId: "run-1",
        message: "启动组件 demo-2048",
        sessionContext: {},
      } as any)
    ).resolves.toBe("completed");

    const finalMessage = publish.mock.calls.find(
      ([event]) => event.type === "chat.message"
    )?.[0];
    expect(finalMessage.data.content).toBe(
      "组件 demo-2048 当前状态为 waiting，Pod 正在初始化中。"
    );
  });

  it("does not strip follow-up wording from normal chat output", () => {
    expect(
      sanitizeScheduledTaskAssistantContent(
        "rainbond-ui",
        "建议稍等 1-2 分钟后再查看状态。\n需要我现在再检查一下吗？"
      )
    ).toContain("需要我现在再检查一下吗");
  });
});
