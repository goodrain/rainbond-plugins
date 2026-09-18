// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  COMPACTION_SUMMARY_PREFIX,
  DefaultCompactionService,
  type CompactionLlmClient,
} from "../../../src/server/runtime/compaction";
import type { ChatMessage } from "../../../src/llm/types";

function mkLongHistory(turnCount: number): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  for (let i = 0; i < turnCount; i += 1) {
    msgs.push({ role: "user", content: "请帮我查询应用 " + "x".repeat(8_000) });
    msgs.push({
      role: "assistant",
      content: "好的，正在执行 " + "y".repeat(8_000),
    });
  }
  return msgs;
}

function fakeClientReturning(
  responses: string[]
): CompactionLlmClient & { calls: number } {
  let i = 0;
  const obj = {
    calls: 0,
    chat: vi.fn(async () => {
      obj.calls += 1;
      const content = responses[i] ?? responses[responses.length - 1];
      i += 1;
      return { content, finish_reason: "stop" as const };
    }),
  };
  return obj;
}

const context = { sessionId: "s1", tenantId: "t1" };
const validSummary = () =>
  JSON.stringify([
    {
      role: "system",
      content: `${COMPACTION_SUMMARY_PREFIX}\n${"S".repeat(500)}`,
    },
  ]);

describe("DefaultCompactionService.compactIfNeeded", () => {
  it("returns original messages unchanged when chars below threshold", async () => {
    const llm = fakeClientReturning(["unused"]);
    const service = new DefaultCompactionService({ llmClient: llm });

    const msgs: ChatMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const result = await service.compactIfNeeded(msgs, context);

    expect(result.didCompact).toBe(false);
    expect(result.messages).toBe(msgs);
    expect(result.rawMessages).toBe(msgs);
    expect(llm.calls).toBe(0);
  });

  it("compacts when chars exceed threshold: returns compressed messages", async () => {
    const longMsgs = mkLongHistory(40);
    const validJson = validSummary();
    const llm = fakeClientReturning([validJson]);
    const service = new DefaultCompactionService({ llmClient: llm });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(result.didCompact).toBe(true);
    expect(result.rawMessages).toBe(longMsgs);
    expect(result.messages).not.toBe(longMsgs);
    expect(result.messages[0].role).toBe("system");
    expect(result.messages.length).toBeLessThan(longMsgs.length);
  });

  it("resolves the compaction client from the current enterprise and source system", async () => {
    const longMsgs = mkLongHistory(40);
    const llm = fakeClientReturning([
      validSummary(),
    ]);
    const resolveLlmClient = vi.fn(async () => llm);
    const service = new DefaultCompactionService({ resolveLlmClient });

    const result = await service.compactIfNeeded(longMsgs, {
      ...context,
      enterpriseId: "enterprise-1",
      sourceSystem: "feishu",
    });

    expect(result.didCompact).toBe(true);
    expect(resolveLlmClient).toHaveBeenCalledWith({
      sessionId: "s1",
      tenantId: "t1",
      enterpriseId: "enterprise-1",
      sourceSystem: "feishu",
    });
  });

  it("soft-fails and publishes a failure when the dynamic LLM config is unavailable", async () => {
    const longMsgs = mkLongHistory(40);
    const published: Array<{ type: string }> = [];
    const service = new DefaultCompactionService({
      resolveLlmClient: async () => null,
      publishTrace: (event) => published.push(event),
    });

    const result = await service.compactIfNeeded(longMsgs, {
      ...context,
      enterpriseId: "enterprise-1",
      sourceSystem: "feishu",
    });

    expect(result.didCompact).toBe(false);
    expect(result.messages).toBe(longMsgs);
    expect(published.map((event) => event.type)).toEqual([
      "compaction.started",
      "compaction.failed",
    ]);
  });

  it("publishes completion only after the successful result is reported persisted", async () => {
    const longMsgs = mkLongHistory(40);
    const validJson = validSummary();
    const llm = fakeClientReturning([validJson]);
    const published: Array<{ type: string; data: Record<string, unknown> }> = [];
    const service = new DefaultCompactionService({
      llmClient: llm,
      publishTrace: (event) => {
        published.push(event);
      },
    });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(published.map((e) => e.type)).toEqual(["compaction.started"]);
    expect(typeof published[0].data.input_chars).toBe("number");
    await service.reportPersisted(result, context);
    expect(published.map((e) => e.type)).toEqual([
      "compaction.started",
      "compaction.completed",
    ]);
    expect(typeof published[1].data.output_chars).toBe("number");
  });

  it("soft fallback on LLM validation failure: returns original messages, publishes compaction.failed", async () => {
    const longMsgs = mkLongHistory(40);
    const llm = fakeClientReturning(["tiny", "still tiny"]);
    const published: Array<{ type: string }> = [];
    const service = new DefaultCompactionService({
      llmClient: llm,
      publishTrace: (event) => {
        published.push(event);
      },
    });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(result.didCompact).toBe(false);
    expect(result.messages).toBe(longMsgs);
    expect(published.map((e) => e.type)).toEqual([
      "compaction.started",
      "compaction.failed",
    ]);
  });

  it("retry on first validation failure: succeeds on second attempt", async () => {
    const longMsgs = mkLongHistory(40);
    const badJson = "tiny";
    const goodJson = validSummary();
    const llm = fakeClientReturning([badJson, goodJson]);
    const service = new DefaultCompactionService({ llmClient: llm });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(llm.calls).toBe(2);
    expect(result.didCompact).toBe(true);
    expect(result.messages[0].role).toBe("system");
  });

  it("soft fallback when LLM throws: returns original messages without propagating exception", async () => {
    const longMsgs = mkLongHistory(40);
    const llm: CompactionLlmClient = {
      chat: vi.fn().mockRejectedValue(new Error("Request timed out.")),
    };
    const published: Array<{ type: string }> = [];
    const service = new DefaultCompactionService({
      llmClient: llm,
      publishTrace: (event) => {
        published.push(event);
      },
    });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(result.didCompact).toBe(false);
    expect(result.messages).toBe(longMsgs);
    expect(published.some((e) => e.type === "compaction.failed")).toBe(true);
  });
});
