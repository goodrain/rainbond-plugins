// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CustomAnthropicClient } from "../../src/llm/custom-anthropic-client";

/**
 * Wraps a real AbortSignal with listener counters so we can assert
 * paired add/remove on every code path.
 *
 * Approach: subclass AbortController and override the signal's
 * addEventListener/removeEventListener to track active listener count.
 * We work with the real EventTarget so the underlying abort propagation
 * still works inside the client.
 */
function trackedSignal() {
  const ac = new AbortController();
  let active = 0;
  const origAdd = ac.signal.addEventListener.bind(ac.signal);
  const origRemove = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = ((type: string, listener: any, options?: any) => {
    if (type === "abort") active += 1;
    return origAdd(type, listener, options);
  }) as typeof ac.signal.addEventListener;
  ac.signal.removeEventListener = ((type: string, listener: any, options?: any) => {
    if (type === "abort") active -= 1;
    return origRemove(type, listener, options);
  }) as typeof ac.signal.removeEventListener;
  return { ac, getActive: () => active };
}

function buildSuccessfulFetch() {
  return async (_url: any, init: RequestInit) => {
    return new Response(
      JSON.stringify({
        stop_reason: "end_turn",
        content: [{ type: "text", text: "hi" }],
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      }
    );
  };
}

describe("CustomAnthropicClient signal propagation + listener leak prevention", () => {
  it("applies per-call temperature and output-token overrides", async () => {
    const original = global.fetch;
    let requestBody: any;
    global.fetch = (async (_url: any, init: RequestInit) => {
      requestBody = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          stop_reason: "end_turn",
          content: [{ type: "text", text: "hi" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as any;
    try {
      const client = new CustomAnthropicClient({
        apiKey: "k",
        model: "claude-haiku-4",
        baseURL: "http://localhost:9999",
      });
      await client.chat([{ role: "user", content: "hi" }], undefined, {
        temperature: 0.2,
        maxTokens: 2048,
      });
      expect(requestBody.temperature).toBe(0.2);
      expect(requestBody.max_tokens).toBe(2048);
    } finally {
      global.fetch = original;
    }
  });

  it("paired addEventListener / removeEventListener on success path (count before == count after)", async () => {
    const original = global.fetch;
    global.fetch = buildSuccessfulFetch() as any;
    try {
      const { ac, getActive } = trackedSignal();
      const before = getActive();
      const client = new CustomAnthropicClient({
        apiKey: "k",
        model: "claude-haiku-4",
        baseURL: "http://localhost:9999",
        requestTimeoutMs: 5000,
      });
      await client.chat([{ role: "user", content: "hi" }], undefined, {
        signal: ac.signal,
      });
      const after = getActive();
      expect(after).toBe(before);
      expect(after).toBe(0);
    } finally {
      global.fetch = original;
    }
  });

  it("paired add/remove even when external signal aborts mid-flight", async () => {
    const original = global.fetch;
    const { ac, getActive } = trackedSignal();
    // fetch that hangs until its own signal aborts.
    global.fetch = (async (_url: any, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const sig = init.signal as AbortSignal;
        const onAbort = () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        };
        if (sig.aborted) onAbort();
        else sig.addEventListener("abort", onAbort, { once: true });
      });
    }) as any;
    try {
      const client = new CustomAnthropicClient({
        apiKey: "k",
        model: "claude-haiku-4",
        baseURL: "http://localhost:9999",
        requestTimeoutMs: 30000,
      });
      const promise = client.chat([{ role: "user", content: "hi" }], undefined, {
        signal: ac.signal,
      });
      // Abort externally.
      setTimeout(() => ac.abort(), 5);
      await expect(promise).rejects.toThrow();
      // After abort, the client's listener must have been removed in finally.
      expect(getActive()).toBe(0);
    } finally {
      global.fetch = original;
    }
  });

  it("multiple sequential calls do not accumulate listeners", async () => {
    const original = global.fetch;
    global.fetch = buildSuccessfulFetch() as any;
    try {
      const { ac, getActive } = trackedSignal();
      const client = new CustomAnthropicClient({
        apiKey: "k",
        model: "claude-haiku-4",
        baseURL: "http://localhost:9999",
        requestTimeoutMs: 5000,
      });
      for (let i = 0; i < 5; i += 1) {
        await client.chat([{ role: "user", content: "hi" }], undefined, {
          signal: ac.signal,
        });
      }
      expect(getActive()).toBe(0);
    } finally {
      global.fetch = original;
    }
  });
});
