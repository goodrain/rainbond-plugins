import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomAnthropicClient } from "../../src/llm/custom-anthropic-client.js";
import type { LLMConfig } from "../../src/llm/types.js";

const config: LLMConfig = {
  apiKey: "test-key",
  baseURL: "https://example.invalid",
  model: "claude-test",
  provider: "anthropic",
  temperature: 0.7,
  maxTokens: 1024,
} as LLMConfig;

function anthropicOk(text: string): Response {
  return new Response(
    JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CustomAnthropicClient connection retry", () => {
  it("retries a transient 'fetch failed' and then succeeds", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(anthropicOk("hello"));

    const client = new CustomAnthropicClient(config);
    const res = await client.chat([{ role: "user", content: "hi" }]);

    expect(res.content).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry an AbortError", async () => {
    const abortErr = new Error("aborted");
    (abortErr as Error & { name: string }).name = "AbortError";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(abortErr);

    const client = new CustomAnthropicClient(config);
    await expect(client.chat([{ role: "user", content: "hi" }])).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
