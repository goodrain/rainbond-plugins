import { describe, it, expect } from "vitest";
import { sanitizeOrphanToolCalls } from "../../src/llm/openai-client";
import type { ChatMessage } from "../../src/llm/types";

describe("sanitizeOrphanToolCalls", () => {
  it("keeps tool_calls answered by a following tool message", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "deploy" },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "tc_1", type: "function", function: { name: "x", arguments: "{}" } },
        ],
      } as any,
      { role: "tool", tool_call_id: "tc_1", content: "ok" } as any,
    ];
    expect(sanitizeOrphanToolCalls(messages)).toEqual(messages);
  });

  it("drops orphan tool_calls entirely when none answered", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "deploy" },
      {
        role: "assistant",
        content: "thinking",
        tool_calls: [
          { id: "tc_orphan", type: "function", function: { name: "x", arguments: "{}" } },
        ],
      } as any,
      { role: "user", content: "again" },
    ];
    const out = sanitizeOrphanToolCalls(messages);
    expect((out[1] as any).tool_calls).toBeUndefined();
    expect(out[1].content).toBe("thinking");
  });

  it("keeps only answered ids when assistant batched calls", () => {
    const messages: ChatMessage[] = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "tc_a", type: "function", function: { name: "a", arguments: "{}" } },
          { id: "tc_b", type: "function", function: { name: "b", arguments: "{}" } },
        ],
      } as any,
      { role: "tool", tool_call_id: "tc_a", content: "ok" } as any,
    ];
    const out = sanitizeOrphanToolCalls(messages);
    const calls = (out[0] as any).tool_calls;
    expect(calls).toHaveLength(1);
    expect(calls[0].id).toBe("tc_a");
  });

  it("returns same reference for messages without tool_calls", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const out = sanitizeOrphanToolCalls(messages);
    expect(out[0]).toBe(messages[0]);
    expect(out[1]).toBe(messages[1]);
  });
});
