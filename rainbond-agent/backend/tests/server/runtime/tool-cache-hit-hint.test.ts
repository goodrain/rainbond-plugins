import { describe, it, expect } from "vitest";

import { appendCacheHitHint } from "../../../src/server/runtime/tool-cache-hit-hint.js";

describe("appendCacheHitHint", () => {
  it("appends a cache-hit notice with elapsed seconds and tool name", () => {
    const result = appendCacheHitHint("ORIGINAL_PAYLOAD", {
      toolName: "rainbond_get_component_build_logs",
      cachedAtMs: 1_000,
      nowMs: 6_500,
    });

    expect(result.startsWith("ORIGINAL_PAYLOAD")).toBe(true);
    expect(result).toContain("cache hit");
    expect(result).toContain("rainbond_get_component_build_logs");
    expect(result).toContain("6s ago");
  });

  it("suggests tail/grep when the tool is build_logs", () => {
    const result = appendCacheHitHint("payload", {
      toolName: "rainbond_get_component_build_logs",
      cachedAtMs: 0,
      nowMs: 1_000,
    });

    expect(result).toMatch(/tail/);
    expect(result).toMatch(/grep/);
  });

  it("falls back to a generic refine hint for unknown tools", () => {
    const result = appendCacheHitHint("payload", {
      toolName: "rainbond_query_components",
      cachedAtMs: 0,
      nowMs: 0,
    });

    expect(result).toContain("change arguments to refetch");
  });

  it("clamps negative elapsed time to 0", () => {
    const result = appendCacheHitHint("payload", {
      toolName: "rainbond_get_component_logs",
      cachedAtMs: 5_000,
      nowMs: 1_000,
    });

    expect(result).toContain("0s ago");
  });
});
