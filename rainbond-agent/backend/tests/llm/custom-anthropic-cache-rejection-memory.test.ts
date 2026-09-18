import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CustomAnthropicClient,
  __resetCacheRejectionMemoryForTests,
} from "../../src/llm/custom-anthropic-client.js";
import type { LLMConfig } from "../../src/llm/types.js";

const config: LLMConfig = {
  apiKey: "test-key",
  baseURL: "https://sticky.invalid",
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

function cacheRejection(): Response {
  return new Response(
    JSON.stringify({ error: { message: "unexpected field cache_control" } }),
    { status: 400 }
  );
}

function sentBody(fetchMock: ReturnType<typeof vi.spyOn>, callIndex: number) {
  const init = fetchMock.mock.calls[callIndex][1] as RequestInit;
  return JSON.parse(init.body as string);
}

afterEach(() => {
  vi.restoreAllMocks();
  __resetCacheRejectionMemoryForTests();
});

describe("CustomAnthropicClient cache-rejection memory", () => {
  it("remembers a cache_control rejection so the next call skips the cached shape", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      // Call 1: rejected (cache_control) then uncached retry succeeds.
      .mockResolvedValueOnce(cacheRejection())
      .mockResolvedValueOnce(anthropicOk("recovered"))
      // Call 2: must succeed on the FIRST request (no retry needed).
      .mockResolvedValueOnce(anthropicOk("second"));

    const client = new CustomAnthropicClient(config);
    const messages = [
      { role: "system" as const, content: "sys" },
      { role: "user" as const, content: "hi" },
    ];

    const first = await client.chat(messages);
    expect(first.content).toBe("recovered");

    const second = await client.chat(messages);
    expect(second.content).toBe("second");

    // 2 fetches for the first call (fail + retry) + 1 for the second = 3 total.
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // The third fetch (second chat) must already send the uncached shape:
    // system is a plain string, not a cache_control text-block array.
    const secondCallBody = sentBody(fetchMock, 2);
    expect(secondCallBody.system).toBe("sys");
    expect(secondCallBody.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("shares the memory across clients with the same baseURL", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(cacheRejection())
      .mockResolvedValueOnce(anthropicOk("recovered"))
      .mockResolvedValueOnce(anthropicOk("second"));

    const messages = [
      { role: "system" as const, content: "sys" },
      { role: "user" as const, content: "hi" },
    ];

    await new CustomAnthropicClient(config).chat(messages);
    await new CustomAnthropicClient(config).chat(messages);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentBody(fetchMock, 2).system).toBe("sys");
  });
});
