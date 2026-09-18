import type { LLMConfig } from "../../llm/types.js";
import { resolveLlmMaxTokens } from "../../llm/config.js";

type FetchLike = typeof fetch;

/**
 * Per-call context for the LLM config provider.
 *
 * This preserves the existing cluster-internal runtime contract. Feishu user
 * delegation is authenticated separately and must not affect LLM availability.
 */
export interface LlmConfigProviderContext {
  enterpriseId?: string;
  sourceSystem?: string;
}

export type LlmConfigProvider = (
  ctx?: LlmConfigProviderContext
) => Promise<LLMConfig>;

interface ConsoleLlmConfigProviderOptions {
  consoleBaseUrl: string;
  fetchImpl?: FetchLike;
  fallback: () => LLMConfig;
  cacheTtlMs?: number;
  resolveCacheTtlMs?: (
    ctx?: LlmConfigProviderContext
  ) => Promise<number | undefined> | number | undefined;
}

type RuntimeBean = Record<string, unknown>;

function trimTrailingSlash(input: string): string {
  return input.endsWith("/") ? input.slice(0, -1) : input;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readBool(value: unknown): boolean | undefined {
  const text = readString(value).toLowerCase();
  if (["1", "true", "yes", "on"].includes(text)) return true;
  if (["0", "false", "no", "off"].includes(text)) return false;
  if (typeof value === "boolean") return value;
  return undefined;
}

function readReasoningEffort(
  value: unknown
): LLMConfig["reasoningEffort"] | undefined {
  const text = readString(value).toLowerCase();
  return text === "low" || text === "medium" || text === "high"
    ? text
    : undefined;
}

export function buildLlmConfigFromRuntimeBean(bean: RuntimeBean): LLMConfig | null {
  const apiKey = readString(bean.OPENAI_API_KEY);
  if (!apiKey) {
    return null;
  }

  const baseURL = readString(bean.OPENAI_BASE_URL);
  const thinkingEnabled = readBool(bean.LLM_THINKING_ENABLED);
  const reasoningEffort = readReasoningEffort(bean.LLM_REASONING_EFFORT);

  return {
    apiKey,
    model: readString(bean.OPENAI_MODEL) || "gpt-4o-mini",
    ...(baseURL ? { baseURL } : {}),
    provider: "openai",
    toolArgumentsStreamMode: (readString(bean.LLM_TOOL_ARGUMENTS_STREAM_MODE) || process.env.LLM_TOOL_ARGUMENTS_STREAM_MODE) === "cumulative" ? "cumulative" : "delta",
    temperature: 0.7,
    maxTokens: resolveLlmMaxTokens(),
    ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export function createConsoleLlmConfigProvider(
  options: ConsoleLlmConfigProviderOptions
): LlmConfigProvider {
  const fetchImpl = options.fetchImpl || fetch;
  const rawCacheTtlMs = options.cacheTtlMs ?? 60_000;
  const defaultCacheTtlMs =
    Number.isFinite(rawCacheTtlMs) && rawCacheTtlMs > 0
      ? rawCacheTtlMs
      : 60_000;
  const cache = new Map<string, { config: LLMConfig; cachedAt: number }>();

  return async (ctx) => {
    const enterpriseId = readString(ctx?.enterpriseId);
    // Without enterprise scope there is no safe runtime configuration lookup.
    if (!enterpriseId) {
      return options.fallback();
    }

    const sourceSystem = readString(ctx?.sourceSystem).toLowerCase();
    const cacheLane = sourceSystem === "feishu" ? "feishu" : "default";
    const cacheKey = `${enterpriseId}:${cacheLane}`;
    const resolvedCacheTtlMs = await options.resolveCacheTtlMs?.(ctx);
    const cacheTtlMs =
      typeof resolvedCacheTtlMs === "number" &&
      Number.isFinite(resolvedCacheTtlMs) &&
      resolvedCacheTtlMs > 0
        ? resolvedCacheTtlMs
        : defaultCacheTtlMs;
    const cached = cache.get(cacheKey);
    if (cached && Date.now() < cached.cachedAt + cacheTtlMs) {
      return cached.config;
    }
    try {
      const response = await fetchImpl(
        `${trimTrailingSlash(options.consoleBaseUrl)}/console/internal/agent-llm-config/runtime`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Internal-Token": enterpriseId,
          },
        }
      );
      if (!response.ok) {
        return options.fallback();
      }
      const payload = (await response.json()) as {
        data?: { bean?: RuntimeBean };
      };
      const config = buildLlmConfigFromRuntimeBean(payload?.data?.bean || {});
      if (!config) {
        return options.fallback();
      }
      cache.set(cacheKey, {
        config,
        cachedAt: Date.now(),
      });
      return config;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[llm-config] console runtime config unavailable: ${message}`);
      return options.fallback();
    }
  };
}
