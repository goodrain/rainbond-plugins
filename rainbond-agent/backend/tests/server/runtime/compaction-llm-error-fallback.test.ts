// @vitest-environment node
//
// LLM exceptions during compaction must not propagate to the caller —
// the turn must continue with uncompressed history.
//
// Contract under test:
//   1. performCompaction: LLM throws → returns {ok:false, reason:'llm_threw:...'}
//   2. compactIfNeeded: LLM throws → returns original msgs (soft fallback),
//      emits compaction.failed, does NOT throw
//   3. compactIfNeeded: validation fails on both attempts → same soft fallback

import { describe, expect, it, vi } from "vitest";
import {
  DefaultCompactionService,
  DEFAULT_COMPACTION_CONFIG,
  performCompaction,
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

function throwingClient(
  message: string
): CompactionLlmClient & { calls: number } {
  const obj = {
    calls: 0,
    chat: vi.fn(async () => {
      obj.calls += 1;
      throw new Error(message);
    }),
  };
  return obj;
}

const context = { sessionId: "s1", tenantId: "t1" };

describe("LLM exception during compaction: soft fallback", () => {
  it("performCompaction: LLM throws → ok:false with llm_threw reason, never propagates", async () => {
    const longMsgs = mkLongHistory(40);
    const llm = throwingClient("Request timed out.");

    const result = await performCompaction(
      longMsgs,
      DEFAULT_COMPACTION_CONFIG,
      llm
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^llm_threw:/);
      expect(result.reason).toContain("Request timed out.");
    }
    expect(llm.calls).toBeGreaterThanOrEqual(1);
  });

  it("compactIfNeeded: LLM throws → returns original msgs, emits compaction.failed, does not throw", async () => {
    const longMsgs = mkLongHistory(40);
    const llm = throwingClient("Request timed out.");
    const traceEvents: { type: string; data: Record<string, unknown> }[] = [];

    const service = new DefaultCompactionService({
      llmClient: llm,
      publishTrace: (e) => {
        traceEvents.push({ type: e.type, data: e.data });
      },
    });

    let threw: unknown = null;
    let result;
    try {
      result = await service.compactIfNeeded(longMsgs, context);
    } catch (err) {
      threw = err;
    }

    expect(threw).toBeNull();
    expect(result!.didCompact).toBe(false);
    expect(result!.messages).toBe(longMsgs);

    const failed = traceEvents.find((e) => e.type === "compaction.failed");
    expect(failed).toBeDefined();
    expect(String(failed!.data.reason)).toMatch(/llm_threw|Request timed out/);
  });

  it("compactIfNeeded: both validation attempts fail → soft fallback, compaction.failed emitted", async () => {
    const longMsgs = mkLongHistory(40);
    const llm: CompactionLlmClient = {
      chat: vi.fn().mockResolvedValue({
        content: "tiny",
        finish_reason: "stop",
      }),
    };
    const traceEvents: { type: string }[] = [];

    const service = new DefaultCompactionService({
      llmClient: llm,
      publishTrace: (e) => {
        traceEvents.push({ type: e.type });
      },
    });

    const result = await service.compactIfNeeded(longMsgs, context);

    expect(result.didCompact).toBe(false);
    expect(result.messages).toBe(longMsgs);
    expect(traceEvents.map((e) => e.type)).toEqual([
      "compaction.started",
      "compaction.failed",
    ]);
  });
});
