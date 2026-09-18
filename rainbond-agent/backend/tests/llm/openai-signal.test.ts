// @vitest-environment node
import { describe, expect, it } from "vitest";
import { OpenAIClient } from "../../src/llm/openai-client";

/**
 * Verify that the AbortSignal forwarded from RunAbortRegistry reaches
 * the OpenAI SDK call as the second-arg request options.
 */
describe("OpenAIClient signal propagation", () => {
  it("chat() forwards options.signal to the SDK", async () => {
    const ac = new AbortController();
    const seen: any[] = [];
    const client = new OpenAIClient({
      apiKey: "test",
      model: "gpt-4o-mini",
      baseURL: "http://localhost:9999",
    });
    // Replace the underlying SDK call with a spy.
    (client as any).client = {
      chat: {
        completions: {
          create: async (body: any, opts?: any) => {
            seen.push({ body, opts });
            return {
              choices: [
                {
                  message: { content: "ok", tool_calls: undefined },
                  finish_reason: "stop",
                },
              ],
            };
          },
        },
      },
    };
    await client.chat([{ role: "user", content: "hi" }], undefined, {
      signal: ac.signal,
      temperature: 0.2,
      maxTokens: 2048,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].opts).toBeDefined();
    expect(seen[0].opts.signal).toBe(ac.signal);
    expect(seen[0].body.temperature).toBe(0.2);
    expect(seen[0].body.max_tokens).toBe(2048);
  });

  it("streamChat() forwards options.signal to the SDK", async () => {
    const ac = new AbortController();
    const seen: any[] = [];
    const client = new OpenAIClient({
      apiKey: "test",
      model: "gpt-4o-mini",
      baseURL: "http://localhost:9999",
    });
    (client as any).client = {
      chat: {
        completions: {
          create: async (body: any, opts?: any) => {
            seen.push({ body, opts });
            return {
              [Symbol.asyncIterator]: async function* () {
                yield {
                  choices: [{ delta: { content: "x" }, finish_reason: "stop" }],
                };
              },
            };
          },
        },
      },
    };
    await client.streamChat(
      [{ role: "user", content: "hi" }],
      undefined,
      undefined,
      undefined,
      { signal: ac.signal }
    );
    expect(seen[0].opts.signal).toBe(ac.signal);
  });
});
