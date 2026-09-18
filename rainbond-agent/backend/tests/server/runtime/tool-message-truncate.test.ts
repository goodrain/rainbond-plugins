import { describe, it, expect } from "vitest";

import { truncateToolMessageContent } from "../../../src/server/runtime/tool-message-truncate.js";

describe("truncateToolMessageContent", () => {
  it("returns content unchanged when within budget", () => {
    const content = JSON.stringify({ status: "ok", count: 3 });
    expect(truncateToolMessageContent(content)).toBe(content);
  });

  it("preserves head and tail when content exceeds budget", () => {
    const head = "HEAD_MARKER".padEnd(5_000, "a");
    const tail = "z".repeat(2_000) + "TAIL_MARKER";
    const content = head + "x".repeat(20_000) + tail;

    const result = truncateToolMessageContent(content, { budget: 6_000 });

    expect(result.startsWith("HEAD_MARKER")).toBe(true);
    expect(result.endsWith("TAIL_MARKER")).toBe(true);
    expect(result).toMatch(/truncated \d+ chars/);
    expect(result.length).toBeLessThan(content.length);
  });

  it("includes the tool name in the truncation hint when provided", () => {
    const content = "x".repeat(10_000);
    const result = truncateToolMessageContent(content, {
      budget: 1_000,
      toolName: "rainbond_get_component_build_logs",
    });

    expect(result).toContain("rainbond_get_component_build_logs");
  });

  it("uses default budget when none is supplied", () => {
    const content = "y".repeat(20_000);
    const result = truncateToolMessageContent(content);

    expect(result.length).toBeLessThan(content.length);
    expect(result).toMatch(/truncated/);
  });

  it("rewrites build_logs truncation hint to mention tail/grep parameters", () => {
    const content = "x".repeat(50_000);
    const result = truncateToolMessageContent(content, {
      toolName: "rainbond_get_component_build_logs",
    });

    expect(result).toMatch(/tail\b/);
    expect(result).toMatch(/grep\b/);
    // The old generic "narrower arguments" wording should be gone for this tool.
    expect(result).not.toContain("narrower arguments to refetch");
  });

  it("for build_logs JSON with items array, drops middle items instead of slicing characters", () => {
    const items = Array.from({ length: 200 }, (_, i) => ({
      message: `log line ${i}`.padEnd(200, " "),
      time: `t-${i}`,
    }));
    const payload = JSON.stringify({
      isError: false,
      structuredContent: {
        team_name: "demo",
        items,
        total: items.length,
      },
    });

    const result = truncateToolMessageContent(payload, {
      toolName: "rainbond_get_component_build_logs",
    });

    // Result must still be valid JSON whose items array is shorter than the original
    // and biased toward the tail (where build errors typically live).
    const parsed = JSON.parse(result);
    const remainingItems = parsed.structuredContent.items;
    expect(Array.isArray(remainingItems)).toBe(true);
    expect(remainingItems.length).toBeLessThan(items.length);
    expect(remainingItems.length).toBeGreaterThan(0);
    // Last item of remaining must be the last item of the original (tail preserved).
    expect(remainingItems[remainingItems.length - 1].time).toBe(`t-${items.length - 1}`);
    // Should advertise dropped items and the refetch parameters.
    expect(parsed.structuredContent._truncated).toBe(true);
    expect(parsed.structuredContent._dropped_items_count).toBeGreaterThan(0);
    expect(parsed.structuredContent._truncation_hint).toMatch(/tail\b/);
  });

  it("falls back to char truncation when content is not parseable JSON", () => {
    const content = "not json " + "x".repeat(40_000);
    const result = truncateToolMessageContent(content, {
      toolName: "rainbond_get_component_build_logs",
    });

    expect(result.length).toBeLessThan(content.length);
    expect(result.startsWith("not json")).toBe(true);
    expect(result).toMatch(/truncated/);
  });

  it("passes a largest-real-module-sized read_skill_module payload through whole", () => {
    // Largest current bootstrap module is ~18.5k chars; a silently truncated
    // rules module is worse than an unread one, so the per-tool budget must
    // keep real modules intact.
    const moduleContent = "# Creation rules\n" + "rule line\n".repeat(2_000);
    expect(moduleContent.length).toBeGreaterThan(18_500);
    const result = truncateToolMessageContent(moduleContent, {
      toolName: "read_skill_module",
    });
    expect(result).toBe(moduleContent);
  });
});
