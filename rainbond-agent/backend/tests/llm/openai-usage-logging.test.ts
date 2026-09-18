// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OpenAIClient,
  __resetStreamOptionsRejectionMemoryForTests,
} from "../../src/llm/openai-client";

function makeClient(): OpenAIClient {
  return new OpenAIClient({
    apiKey: "test",
    model: "gpt-4o-mini",
    baseURL: "http://localhost:9999",
  });
}

async function* streamOf(chunks: unknown[]) {
  for (const chunk of chunks) {
    yield chunk;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  __resetStreamOptionsRejectionMemoryForTests();
});

describe("OpenAIClient usage logging", () => {
  it("streamChat requests include_usage and logs usage from the final chunk", async () => {
    const client = makeClient();
    const seen: any[] = [];
    (client as any).client = {
      chat: {
        completions: {
          create: async (body: any) => {
            seen.push(body);
            return streamOf([
              { choices: [{ delta: { content: "hi" } }] },
              { choices: [{ delta: {}, finish_reason: "stop" }] },
              {
                choices: [],
                usage: {
                  prompt_tokens: 1000,
                  completion_tokens: 20,
                  prompt_tokens_details: { cached_tokens: 900 },
                },
              },
            ]);
          },
        },
      },
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const res = await client.streamChat([{ role: "user", content: "hi" }]);

    expect(res.content).toBe("hi");
    expect(seen[0].stream_options).toEqual({ include_usage: true });
    const usageLog = logSpy.mock.calls.find(
      (c) => c[0] === "OpenAI API stream completed:"
    );
    expect(usageLog?.[1]).toEqual({
      promptTokens: 1000,
      completionTokens: 20,
      cachedTokens: 900,
    });
  });

  it("falls back to DeepSeek prompt_cache_hit_tokens when details are absent", async () => {
    const client = makeClient();
    (client as any).client = {
      chat: {
        completions: {
          create: async () =>
            streamOf([
              { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] },
              {
                choices: [],
                usage: {
                  prompt_tokens: 500,
                  completion_tokens: 10,
                  prompt_cache_hit_tokens: 480,
                },
              },
            ]),
        },
      },
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await client.streamChat([{ role: "user", content: "hi" }]);

    const usageLog = logSpy.mock.calls.find(
      (c) => c[0] === "OpenAI API stream completed:"
    );
    expect(usageLog?.[1]).toEqual({
      promptTokens: 500,
      completionTokens: 10,
      cachedTokens: 480,
    });
  });

  it("retries without stream_options when the endpoint rejects it, then stops asking", async () => {
    const client = makeClient();
    const seen: any[] = [];
    (client as any).client = {
      chat: {
        completions: {
          create: async (body: any) => {
            seen.push(body);
            if (body.stream_options) {
              throw new Error(
                "400 unknown field: stream_options is not supported"
              );
            }
            return streamOf([
              { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] },
            ]);
          },
        },
      },
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const first = await client.streamChat([{ role: "user", content: "hi" }]);
    expect(first.content).toBe("ok");
    // first call: with stream_options (rejected) + retry without
    expect(seen).toHaveLength(2);
    expect(seen[0].stream_options).toBeDefined();
    expect(seen[1].stream_options).toBeUndefined();

    const second = await client.streamChat([{ role: "user", content: "hi" }]);
    expect(second.content).toBe("ok");
    // second call: sticky memory — straight to no-stream_options, single call
    expect(seen).toHaveLength(3);
    expect(seen[2].stream_options).toBeUndefined();
  });

  it("does not blind-retry unrelated stream errors", async () => {
    const client = makeClient();
    let calls = 0;
    (client as any).client = {
      chat: {
        completions: {
          create: async () => {
            calls++;
            throw new Error("401 invalid api key");
          },
        },
      },
    };

    await expect(
      client.streamChat([{ role: "user", content: "hi" }])
    ).rejects.toThrow(/401/);
    expect(calls).toBe(1);
  });
});
