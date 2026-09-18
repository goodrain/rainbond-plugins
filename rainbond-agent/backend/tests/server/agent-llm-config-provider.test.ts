import { describe, expect, it, vi } from "vitest";
import {
  buildLlmConfigFromRuntimeBean,
  createConsoleLlmConfigProvider,
} from "../../src/server/runtime/llm-config-provider.js";

describe("agent llm config provider", () => {
  it("builds an OpenAI config from Console runtime config", () => {
    const config = buildLlmConfigFromRuntimeBean({
      OPENAI_API_KEY: "sk-runtime",
      OPENAI_MODEL: "gpt-4o-mini",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
      LLM_THINKING_ENABLED: "true",
      LLM_REASONING_EFFORT: "high",
    });

    expect(config).toMatchObject({
      apiKey: "sk-runtime",
      model: "gpt-4o-mini",
      baseURL: "https://api.openai.com/v1",
      provider: "openai",
      thinkingEnabled: true,
      reasoningEffort: "high",
    });
  });

  it("falls back without issuing a request when no enterpriseId is supplied", async () => {
    const fetchImpl = vi.fn() as any;
    const fallback = vi.fn(() => ({
      apiKey: "sk-env",
      model: "env-model",
      provider: "openai" as const,
    }));

    const provider = createConsoleLlmConfigProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      fallback,
      cacheTtlMs: 1000,
    });

    await expect(provider()).resolves.toMatchObject({ apiKey: "sk-env" });
    await expect(provider({ enterpriseId: "  " })).resolves.toMatchObject({
      apiKey: "sk-env",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("falls back when Console config is missing or unusable", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: { bean: { OPENAI_MODEL: "missing-key" } } }),
    })) as any;
    const fallback = vi.fn(() => ({
      apiKey: "sk-env",
      model: "env-model",
      provider: "openai" as const,
    }));

    const provider = createConsoleLlmConfigProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      fallback,
      cacheTtlMs: 1000,
    });

    await expect(
      provider({ enterpriseId: "5ae43b0db81042d0ba8005386022d1c5" })
    ).resolves.toMatchObject({
      apiKey: "sk-env",
      model: "env-model",
    });
  });

  it("uses the original internal runtime contract and caches within the ttl", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: {
          bean: {
            OPENAI_API_KEY: "sk-runtime",
            OPENAI_MODEL: "runtime-model",
          },
        },
      }),
    })) as any;

    const provider = createConsoleLlmConfigProvider({
      consoleBaseUrl: "http://console:7070/",
      fetchImpl,
      fallback: () => {
        throw new Error("fallback should not be used");
      },
      cacheTtlMs: 60_000,
    });

    await provider({ enterpriseId: "ent-1" });
    await provider({ enterpriseId: "ent-1" });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(
      "http://console:7070/console/internal/agent-llm-config/runtime"
    );
    expect(fetchImpl.mock.calls[0][1].headers["X-Internal-Token"]).toBe("ent-1");
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBeUndefined();
    expect(fetchImpl.mock.calls[0][1].headers.Cookie).toBeUndefined();
  });

  it("does not depend on Feishu delegation credentials", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: { bean: { OPENAI_API_KEY: "sk-runtime", OPENAI_MODEL: "model" } },
      }),
    })) as any;
    const provider = createConsoleLlmConfigProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      fallback: () => {
        throw new Error("fallback should not be used");
      },
    });

    await expect(provider({ enterpriseId: "ent-1" })).resolves.toMatchObject({
      apiKey: "sk-runtime",
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("uses the Feishu identity duration without extending the Web cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-22T00:00:00.000Z"));
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: { bean: { OPENAI_API_KEY: "sk-runtime", OPENAI_MODEL: "model" } },
      }),
    })) as any;
    const resolveCacheTtlMs = vi.fn(async ({ sourceSystem }) =>
      sourceSystem === "feishu" ? 24 * 60 * 60 * 1000 : undefined
    );
    const provider = createConsoleLlmConfigProvider({
      consoleBaseUrl: "http://console:7070",
      fetchImpl,
      fallback: () => {
        throw new Error("fallback should not be used");
      },
      cacheTtlMs: 60_000,
      resolveCacheTtlMs,
    });

    await provider({ enterpriseId: "ent-1", sourceSystem: "feishu" });
    await provider({ enterpriseId: "ent-1", sourceSystem: "rainbond-ui" });
    vi.advanceTimersByTime(2 * 60_000);
    await provider({ enterpriseId: "ent-1", sourceSystem: "feishu" });
    await provider({ enterpriseId: "ent-1", sourceSystem: "rainbond-ui" });

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(resolveCacheTtlMs).toHaveBeenCalledWith({
      enterpriseId: "ent-1",
      sourceSystem: "feishu",
    });
    vi.useRealTimers();
  });
});
