// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  messagesContainToolResult,
  truncateOnAbort,
} from "../../../src/server/runtime/truncate-on-abort";
import type { ChatMessage } from "../../../src/llm/types";

const tc = (id: string) => ({
  id,
  type: "function" as const,
  function: { name: "x", arguments: "{}" },
});

describe("truncateOnAbort", () => {
  it("Case E: empty messages → no-op", () => {
    expect(truncateOnAbort([], "before_llm")).toEqual([]);
  });

  it("Case A1: last assistant has all-orphan tool_calls → strip and drop empty", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "do" },
      { role: "assistant", content: null, tool_calls: [tc("c1"), tc("c2")] },
    ];
    const out = truncateOnAbort(msgs, "after_llm");
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(msgs[0]);
  });

  it("Case A1: all-orphan but assistant has content → keep msg, strip tool_calls", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: "thinking...",
        tool_calls: [tc("c1")],
      },
    ];
    const out = truncateOnAbort(msgs, "after_llm");
    expect(out).toHaveLength(2);
    expect(out[1].tool_calls).toBeUndefined();
    expect(out[1].content).toBe("thinking...");
  });

  it("Case A2: partial orphan → keep paired tool_calls, strip orphan", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c1"), tc("c2")],
      },
      {
        role: "tool",
        content: "ok",
        tool_call_id: "c1",
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c3"), tc("c4")],
      },
    ];
    // Add a result for c3 only — c4 is orphan.
    const augmented: ChatMessage[] = [
      ...msgs,
      { role: "tool", content: "ok", tool_call_id: "c3" },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c5"), tc("c6")],
      },
      { role: "tool", content: "ok", tool_call_id: "c5" },
    ];
    // The last assistant has c5 (paired) and c6 (would be orphan), but the
    // last message is a tool — we want to test trailing assistant.
    // Use simpler input:
    const simple: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c1"), tc("c2")],
      },
      { role: "tool", content: "ok", tool_call_id: "c1" },
      // Now another assistant trailing with one orphan one paired
      {
        role: "assistant",
        content: "step",
        tool_calls: [tc("c3"), tc("c4")],
      },
      { role: "tool", content: "ok", tool_call_id: "c3" },
    ];
    // For the truncation test we want a trailing assistant with mixed orphans:
    const trailing: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: "step",
        tool_calls: [tc("c1"), tc("c2"), tc("c3")],
      },
    ];
    // Pre-existing tool result for c1 only (e.g. inserted by earlier turn)
    const withMixed: ChatMessage[] = [
      { role: "tool", content: "ok", tool_call_id: "c1" },
      ...trailing,
    ];
    const out = truncateOnAbort(withMixed, "after_llm");
    const lastAssistant = out[out.length - 1];
    expect(lastAssistant.role).toBe("assistant");
    expect(lastAssistant.tool_calls).toHaveLength(1);
    expect(lastAssistant.tool_calls?.[0].id).toBe("c1");
  });

  it("Case B: trailing complete assistant text is preserved", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    expect(truncateOnAbort(msgs, "after_llm")).toEqual(msgs);
  });

  it("Case B-stream: trailing partial assistant is dropped", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "partial...", _partial: true } as ChatMessage,
    ];
    const out = truncateOnAbort(msgs, "during_stream");
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe("user");
  });

  it("Case C: trailing user with before_llm reason → pop user", () => {
    const msgs: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "abandon-this" },
    ];
    const out = truncateOnAbort(msgs, "before_llm");
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe("system");
  });

  it("Case D: trailing tool message gets a synthetic '[cancelled]' assistant close so the next user turn does not jam onto an open assistant", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c1")],
      },
      { role: "tool", content: "ok", tool_call_id: "c1" },
    ];
    const out = truncateOnAbort(msgs, "during_tool");
    expect(out).toHaveLength(msgs.length + 1);
    // First N entries unchanged.
    expect(out.slice(0, msgs.length)).toEqual(msgs);
    // Trailing synthetic close.
    const last = out[out.length - 1];
    expect(last.role).toBe("assistant");
    expect(typeof last.content).toBe("string");
    expect(last.content).toMatch(/\[.*取消.*\]/);
    expect((last as any).tool_calls).toBeUndefined();
    expect((last as any).reasoning_content).toBeUndefined();
  });

  it("synthetic close is appended once even if truncate is called twice (idempotent)", () => {
    const msgs: ChatMessage[] = [
      { role: "user", content: "do" },
      {
        role: "assistant",
        content: null,
        tool_calls: [tc("c1")],
      },
      { role: "tool", content: "ok", tool_call_id: "c1" },
    ];
    const once = truncateOnAbort(msgs, "during_tool");
    const twice = truncateOnAbort(once, "during_tool");
    expect(twice).toEqual(once);
  });

  it("messagesContainToolResult detects pairing", () => {
    const msgs: ChatMessage[] = [
      { role: "tool", content: "ok", tool_call_id: "c1" },
    ];
    expect(messagesContainToolResult(msgs, "c1")).toBe(true);
    expect(messagesContainToolResult(msgs, "c2")).toBe(false);
  });
});
