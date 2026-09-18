// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  COMPACTION_SUMMARY_PREFIX,
  validateCompaction,
} from "../../../src/server/runtime/compaction";
import type { ChatMessage } from "../../../src/llm/types";

function mkRaw(n: number): ChatMessage[] {
  return Array.from(
    { length: n },
    (_, i): ChatMessage => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `m${i}`,
    })
  );
}

describe("validateCompaction", () => {
  it("valid 1 system msg in 200-12000 range → valid", () => {
    const parsed: ChatMessage[] = [
      {
        role: "system",
        content: `${COMPACTION_SUMMARY_PREFIX}\n${"x".repeat(500)}`,
      },
    ];
    const result = validateCompaction(mkRaw(20), parsed);
    expect(result).toEqual({ valid: true });
  });

  it("2 messages → reject must_be_single_system_message", () => {
    const parsed: ChatMessage[] = [
      { role: "system", content: `${COMPACTION_SUMMARY_PREFIX}\n${"x".repeat(500)}` },
      { role: "system", content: "y" },
    ];
    const result = validateCompaction(mkRaw(20), parsed);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("must_be_single_system_message");
  });

  it("role assistant → reject", () => {
    const parsed: ChatMessage[] = [
      { role: "assistant", content: `${COMPACTION_SUMMARY_PREFIX}\n${"x".repeat(500)}` },
    ];
    const result = validateCompaction(mkRaw(20), parsed);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("must_be_single_system_message");
  });

  it("rejects tool calls attached to the summary message", () => {
    const parsed: ChatMessage[] = [
      {
        role: "system",
        content: `${COMPACTION_SUMMARY_PREFIX}\n${"x".repeat(500)}`,
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "query", arguments: "{}" },
          },
        ],
      },
    ];
    expect(validateCompaction(mkRaw(20), parsed)).toEqual({
      valid: false,
      reason: "summary_contains_non_text_fields",
    });
  });

  it("content > 12000 → reject exceeds_length_budget", () => {
    const parsed: ChatMessage[] = [
      { role: "system", content: `${COMPACTION_SUMMARY_PREFIX}\n${"x".repeat(12_001)}` },
    ];
    const result = validateCompaction(mkRaw(20), parsed);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("exceeds_length_budget");
  });

  it("content < 200 with raw.length >= 10 → reject suspiciously_short", () => {
    const parsed: ChatMessage[] = [{ role: "system", content: COMPACTION_SUMMARY_PREFIX }];
    const result = validateCompaction(mkRaw(15), parsed);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("suspiciously_short");
  });

  it("content < 200 with raw.length < 10 → valid (small input ok)", () => {
    const parsed: ChatMessage[] = [{ role: "system", content: COMPACTION_SUMMARY_PREFIX }];
    const result = validateCompaction(mkRaw(3), parsed);
    expect(result.valid).toBe(true);
  });

  it("null parsed → reject parser_returned_null", () => {
    const result = validateCompaction(mkRaw(3), null);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("parser_returned_null");
  });
});
