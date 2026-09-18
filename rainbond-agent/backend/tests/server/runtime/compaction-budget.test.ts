// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../src/llm/types";
import {
  COMPACTION_SUMMARY_PREFIX,
  COMPACTION_TRIGGER_TOKENS,
  COMPACTION_RETAIN_TOKENS,
  EFFECTIVE_CONTEXT_LIMIT_TOKENS,
  MIN_COMPACTION_SAVED_TOKENS,
  MIN_COMPACTION_SAVINGS_RATIO,
  DefaultCompactionService,
  DEFAULT_COMPACTION_CONFIG,
  estimateCompactionTokens,
  selectCompactionRegion,
  type CompactionLlmClient,
} from "../../../src/server/runtime/compaction";

function history(turns: number, charsPerMessage = 2_000): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: "system", content: "base-system" },
  ];
  for (let index = 0; index < turns; index += 1) {
    messages.push({ role: "user", content: `user-${index} ${"问".repeat(charsPerMessage)}` });
    messages.push({ role: "assistant", content: `answer-${index} ${"答".repeat(charsPerMessage)}` });
  }
  return messages;
}

function summaryClient(
  finishReason: "stop" | "length" = "stop"
): CompactionLlmClient & { calls: number } {
  const client = {
    calls: 0,
    chat: vi.fn(async () => {
      client.calls += 1;
      return {
        content: JSON.stringify([
          {
            role: "system",
            content: `${COMPACTION_SUMMARY_PREFIX}\n${"摘要".repeat(120)}`,
          },
        ]),
        finish_reason: finishReason,
      };
    }),
  };
  return client;
}

describe("compaction token budget", () => {
  it("uses the fixed 256K context policy", () => {
    expect(EFFECTIVE_CONTEXT_LIMIT_TOKENS).toBe(256_000);
    expect(COMPACTION_TRIGGER_TOKENS).toBe(120_000);
    expect(COMPACTION_RETAIN_TOKENS).toBe(32_000);
    expect(MIN_COMPACTION_SAVED_TOKENS).toBe(4_000);
    expect(MIN_COMPACTION_SAVINGS_RATIO).toBe(0.05);
    expect(DEFAULT_COMPACTION_CONFIG).toMatchObject({
      triggerTokens: 120_000,
      retainTokens: 32_000,
      minSavedTokens: 4_000,
      minSavingsRatio: 0.05,
    });
  });

  it("prices CJK more conservatively than ASCII", () => {
    expect(
      estimateCompactionTokens([{ role: "user", content: "测".repeat(120) }])
    ).toBeGreaterThan(
      estimateCompactionTokens([{ role: "user", content: "a".repeat(120) }])
    );
  });

  it("selects old history using only the retained-token budget", () => {
    const messages = history(5);
    const selection = selectCompactionRegion(messages, {
      retainTokens: 1_000,
    });

    expect(selection).not.toBeNull();
    expect(selection!.fixedSystem).toEqual([messages[0]]);
    expect(selection!.early.length).toBeGreaterThan(0);
    expect(selection!.recent[0].role).toBe("user");
    expect(selection!.retainedUserTurns).toBe(1);
  });

  it("does not split an assistant tool call from its tool result", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "base-system" },
      { role: "user", content: "old " + "x".repeat(4_000) },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "query", arguments: "{}" },
          },
        ],
      },
      { role: "tool", tool_call_id: "call-1", content: "result" },
      { role: "assistant", content: "done" },
      { role: "user", content: "latest" },
      { role: "assistant", content: "answer" },
    ];

    const selection = selectCompactionRegion(messages, {
      retainTokens: 20,
    });

    expect(selection).not.toBeNull();
    expect(selection!.early.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(selection!.recent.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
  });
});

describe("budget-driven compaction flow", () => {
  const context = { sessionId: "session", tenantId: "tenant" };

  it("really compacts a five-turn history above the fixed pressure threshold", async () => {
    const client = summaryClient();
    const events: string[] = [];
    const service = new DefaultCompactionService({
      config: {
        triggerTokens: 1,
        retainTokens: 1_000,
        minSavedTokens: 1,
        minSavingsRatio: 0.001,
      },
      llmClient: client,
      publishTrace: (event) => events.push(event.type),
    });

    const result = await service.compactIfNeeded(history(5), context);

    expect(client.calls).toBe(1);
    expect(result.status).toBe("compacted");
    expect(result.didCompact).toBe(true);
    expect(result.messages[0].content).toBe("base-system");
    expect(result.messages[1].content).toContain(COMPACTION_SUMMARY_PREFIX);
    expect(events).toEqual(["compaction.started"]);

    if (result.status === "compacted") {
      await service.reportPersisted(result, context);
    }
    expect(events).toEqual(["compaction.started", "compaction.completed"]);
  });

  it("passes the bounded output and temperature settings to the summarizer", async () => {
    const client = summaryClient();
    const service = new DefaultCompactionService({
      config: {
        triggerTokens: 1,
        retainTokens: 1_000,
        minSavedTokens: 1,
        minSavingsRatio: 0.001,
        llmTemperature: 0.2,
        llmMaxTokens: 2_048,
      },
      llmClient: client,
    });

    await service.compactIfNeeded(history(5), context);

    expect(client.chat).toHaveBeenCalledWith(
      expect.any(Array),
      undefined,
      expect.objectContaining({ temperature: 0.2, maxTokens: 2_048 })
    );
  });

  it("skips a single oversized turn without publishing a false completion", async () => {
    const client = summaryClient();
    const events: string[] = [];
    const service = new DefaultCompactionService({
      config: { triggerTokens: 1, retainTokens: 1 },
      llmClient: client,
      publishTrace: (event) => events.push(event.type),
    });

    const result = await service.compactIfNeeded(history(1, 10_000), context);

    expect(result.status).toBe("skipped");
    expect(result.reason).toBe("nothing_to_compact");
    expect(result.didCompact).toBe(false);
    expect(client.calls).toBe(0);
    expect(events).toEqual([]);
  });

  it("rejects a truncated summary response", async () => {
    const client = summaryClient("length");
    const events: string[] = [];
    const service = new DefaultCompactionService({
      config: { triggerTokens: 1, retainTokens: 1_000 },
      llmClient: client,
      publishTrace: (event) => events.push(event.type),
    });

    const result = await service.compactIfNeeded(history(5), context);

    expect(result.status).toBe("failed");
    expect(result.reason).toContain("finish_reason:length");
    expect(result.didCompact).toBe(false);
    expect(events).toEqual(["compaction.started", "compaction.failed"]);
  });

  it("does not count a result below the fixed minimum savings", async () => {
    const client = summaryClient();
    const events: string[] = [];
    const service = new DefaultCompactionService({
      config: { triggerTokens: 1, retainTokens: 1 },
      llmClient: client,
      publishTrace: (event) => events.push(event.type),
    });

    const result = await service.compactIfNeeded(history(2, 30), context);

    expect(result.status).toBe("skipped");
    expect(result.reason).toBe("insufficient_savings");
    expect(result.didCompact).toBe(false);
    expect(events).toEqual(["compaction.started", "compaction.failed"]);
  });

  it("merges an earlier checkpoint into one replacement checkpoint", async () => {
    const messages = history(3);
    messages.splice(1, 0, {
      role: "system",
      content: `${COMPACTION_SUMMARY_PREFIX}\nold checkpoint`,
    });
    const service = new DefaultCompactionService({
      config: {
        triggerTokens: 1,
        retainTokens: 1_000,
        minSavedTokens: 1,
        minSavingsRatio: 0.001,
      },
      llmClient: summaryClient(),
    });

    const result = await service.compactIfNeeded(messages, context);

    expect(result.status).toBe("compacted");
    expect(result.messages.filter(isSummaryMessage)).toHaveLength(1);
  });

  it("does not rewrite an old checkpoint when no completed user turn is compactable", async () => {
    const client = summaryClient();
    const messages: ChatMessage[] = [
      { role: "system", content: "基".repeat(200_000) },
      {
        role: "system",
        content: `${COMPACTION_SUMMARY_PREFIX}\nold checkpoint`,
      },
      { role: "user", content: "继续" },
      { role: "assistant", content: "done" },
      { role: "user", content: "随机新增5个环境变量" },
      { role: "assistant", content: "done" },
    ];
    const service = new DefaultCompactionService({ llmClient: client });

    const result = await service.compactIfNeeded(messages, context);

    expect(result.status).toBe("skipped");
    expect(result.reason).toBe("nothing_to_compact");
    expect(client.calls).toBe(0);
  });
});

function isSummaryMessage(message: ChatMessage): boolean {
  return (
    message.role === "system" &&
    typeof message.content === "string" &&
    message.content.startsWith(COMPACTION_SUMMARY_PREFIX)
  );
}
