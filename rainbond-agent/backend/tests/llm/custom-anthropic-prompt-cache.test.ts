import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CustomAnthropicClient,
  __resetCacheRejectionMemoryForTests,
} from "../../src/llm/custom-anthropic-client.js";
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

function sentBody(fetchMock: ReturnType<typeof vi.spyOn>, callIndex = 0) {
  const init = fetchMock.mock.calls[callIndex][1] as RequestInit;
  return JSON.parse(init.body as string);
}

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.COPILOT_PROMPT_CACHE;
  __resetCacheRejectionMemoryForTests();
});

describe("CustomAnthropicClient prompt caching", () => {
  it("marks system prompt and last message with cache_control", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(anthropicOk("ok"));

    const client = new CustomAnthropicClient(config);
    await client.chat([
      { role: "system", content: "you are an assistant" },
      { role: "user", content: "turn one" },
      { role: "assistant", content: "answer one" },
      { role: "user", content: "turn two" },
    ]);

    const body = sentBody(fetchMock);
    expect(body.system).toEqual([
      {
        type: "text",
        text: "you are an assistant",
        cache_control: { type: "ephemeral" },
      },
    ]);
    // Only the LAST message carries the moving breakpoint; earlier turns stay
    // plain strings so the request prefix is byte-stable across turns.
    expect(body.messages[0]).toEqual({ role: "user", content: "turn one" });
    expect(body.messages[1]).toEqual({ role: "assistant", content: "answer one" });
    expect(body.messages[2]).toEqual({
      role: "user",
      content: [
        {
          type: "text",
          text: "turn two",
          cache_control: { type: "ephemeral" },
        },
      ],
    });
  });

  it("sends plain shapes when COPILOT_PROMPT_CACHE=off", async () => {
    process.env.COPILOT_PROMPT_CACHE = "off";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(anthropicOk("ok"));

    const client = new CustomAnthropicClient(config);
    await client.chat([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ]);

    const body = sentBody(fetchMock);
    expect(body.system).toBe("sys");
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("retries once without cache markers when the endpoint rejects cache_control", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: "unexpected field cache_control" } }),
          { status: 400 }
        )
      )
      .mockResolvedValueOnce(anthropicOk("recovered"));

    const client = new CustomAnthropicClient(config);
    const res = await client.chat([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ]);

    expect(res.content).toBe("recovered");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = sentBody(fetchMock, 1);
    expect(retryBody.system).toBe("sys");
    expect(retryBody.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("does not blind-retry unrelated 400 errors", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "max_tokens too large" } }), {
          status: 400,
        })
      );

    const client = new CustomAnthropicClient(config);
    await expect(
      client.chat([
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ])
    ).rejects.toThrow(/API request failed: 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
