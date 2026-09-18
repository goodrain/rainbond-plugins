// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  ROUND_BUDGET_FALLBACK_MESSAGE,
  buildWrapUpInstructionMessage,
  runWrapUpTurn,
} from "../../../src/server/runtime/round-budget-wrapup";
import type { ChatMessage } from "../../../src/llm/types";

describe("buildWrapUpInstructionMessage", () => {
  it("produces a system instruction asking for the 三段 progress snapshot", () => {
    const msg = buildWrapUpInstructionMessage();
    expect(msg.role).toBe("system");
    expect(typeof msg.content).toBe("string");
    const content = msg.content as string;
    expect(content).toContain("已完成");
    expect(content).toContain("待办");
    expect(content).toContain("如何继续");
    expect(content).toContain("继续");
  });
});

describe("runWrapUpTurn", () => {
  const baseMessages: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "部署 dify" },
    { role: "assistant", content: "建了一半" },
  ];

  it("calls the LLM with tools disabled and returns its text", async () => {
    let capturedTools: unknown;
    const text = await runWrapUpTurn({
      messages: baseMessages,
      chat: async (_messages, tools) => {
        capturedTools = tools;
        return { content: "已完成: A\n待办: B\n如何继续: 回复继续" } as any;
      },
    });

    // 收尾轮必须禁用工具（只许文本输出）。
    expect(capturedTools).toBeUndefined();
    expect(text).toContain("已完成");
  });

  it("appends the wrap-up instruction after the existing history", async () => {
    let seen: ChatMessage[] = [];
    await runWrapUpTurn({
      messages: baseMessages,
      chat: async (messages) => {
        seen = messages;
        return { content: "ok" } as any;
      },
    });

    const last = seen[seen.length - 1];
    expect(last.role).toBe("system");
    expect(last.content).toContain("待办");
    // 原始历史不被破坏。
    expect(seen[1].content).toBe("部署 dify");
  });

  it("falls back to the fixed message when the wrap-up LLM call throws", async () => {
    const text = await runWrapUpTurn({
      messages: baseMessages,
      chat: async () => {
        throw new Error("LLM provider down");
      },
    });
    expect(text).toBe(ROUND_BUDGET_FALLBACK_MESSAGE);
  });

  it("falls back when the wrap-up returns empty content", async () => {
    const text = await runWrapUpTurn({
      messages: baseMessages,
      chat: async () => ({ content: "   " } as any),
    });
    expect(text).toBe(ROUND_BUDGET_FALLBACK_MESSAGE);
  });

  it("does not mutate the caller's message array", async () => {
    const original = [...baseMessages];
    await runWrapUpTurn({
      messages: baseMessages,
      chat: async () => ({ content: "ok" } as any),
    });
    expect(baseMessages).toEqual(original);
  });
});
