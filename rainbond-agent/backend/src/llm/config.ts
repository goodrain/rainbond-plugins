import type { LLMConfig } from "./types.js";

type ViteLikeImportMeta = ImportMeta & {
  env?: Record<string, string | undefined>;
};

// Detect environment and use appropriate env variable access
function getEnv(key: string): string | undefined {
  if (typeof window === "undefined" && typeof process !== "undefined" && process.env) {
    return process.env[key];
  }

  // Vitest runs in a Node context where import.meta.env may still contain
  // browser-side VITE_* values from local development. Prefer explicit
  // process.env in tests so fallback-mode assertions can disable keys reliably.
  if (
    typeof process !== "undefined" &&
    process.env &&
    (process.env.VITEST || process.env.NODE_ENV === "test")
  ) {
    return process.env[key];
  }

  // Browser environment (Vite)
  const viteMeta = import.meta as ViteLikeImportMeta;
  if (viteMeta && viteMeta.env) {
    return viteMeta.env[`VITE_${key}`];
  }
  // Node environment (tests)
  if (typeof process !== "undefined" && process.env) {
    return process.env[key];
  }
  return undefined;
}

// Default completion ceiling. 4096 proved too small for long multi-component
// orchestration replies — the model hits the cap mid tool-call, the truncated
// arguments JSON fails to parse, and the run dies with "Unexpected end of
// JSON input". 8192 gives long deploy plans headroom; operators can override
// per deployment via LLM_MAX_TOKENS.
export const DEFAULT_LLM_MAX_TOKENS = 8192;

export function resolveLlmMaxTokens(raw?: string): number {
  const value =
    raw ?? getEnv("LLM_MAX_TOKENS") ?? getEnv("VITE_LLM_MAX_TOKENS");
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_LLM_MAX_TOKENS;
}

export function getLLMConfig(): LLMConfig {
  const openaiApiKey =
    getEnv("OPENAI_API_KEY") || getEnv("VITE_OPENAI_API_KEY");
  const openaiModel =
    getEnv("OPENAI_MODEL") || getEnv("VITE_OPENAI_MODEL") || "gpt-4o-mini";
  const openaiBaseURL =
    getEnv("OPENAI_BASE_URL") || getEnv("VITE_OPENAI_BASE_URL");

  const anthropicApiKey =
    getEnv("ANTHROPIC_API_KEY") || getEnv("ANTHROPIC_AUTH_TOKEN");
  const anthropicModel =
    getEnv("ANTHROPIC_MODEL") || "claude-3-5-sonnet-20241022";
  const anthropicBaseURL = getEnv("ANTHROPIC_BASE_URL");

  let apiKey: string | undefined;
  let model: string;
  let baseURL: string | undefined;
  let provider: "anthropic" | "openai";

  if (openaiApiKey) {
    apiKey = openaiApiKey;
    model = openaiModel;
    baseURL = openaiBaseURL;
    provider = "openai";
  } else {
    apiKey = anthropicApiKey;
    model = anthropicModel;
    baseURL = anthropicBaseURL;
    provider = "anthropic";
  }

  // Convert relative URL to absolute URL in browser environment
  if (baseURL && typeof window !== "undefined" && baseURL.startsWith("/")) {
    baseURL = window.location.origin + baseURL;
  }

  if (!apiKey) {
    throw new Error(
      "API key is not set. Please configure ANTHROPIC_API_KEY or OPENAI_API_KEY in .env file."
    );
  }

  const thinkingFlag = (
    getEnv("LLM_THINKING_ENABLED") ||
    getEnv("VITE_LLM_THINKING_ENABLED") ||
    ""
  )
    .trim()
    .toLowerCase();
  let thinkingEnabled: boolean | undefined;
  if (
    thinkingFlag === "1" ||
    thinkingFlag === "true" ||
    thinkingFlag === "yes"
  ) {
    thinkingEnabled = true;
  } else if (
    thinkingFlag === "0" ||
    thinkingFlag === "false" ||
    thinkingFlag === "no"
  ) {
    thinkingEnabled = false;
  }
  const reasoningEffortRaw = (
    getEnv("LLM_REASONING_EFFORT") ||
    getEnv("VITE_LLM_REASONING_EFFORT") ||
    ""
  )
    .trim()
    .toLowerCase();
  const reasoningEffort: LLMConfig["reasoningEffort"] | undefined =
    reasoningEffortRaw === "low" ||
    reasoningEffortRaw === "medium" ||
    reasoningEffortRaw === "high"
      ? reasoningEffortRaw
      : undefined;

  // Allow operators to widen the global per-call timeout (e.g. for
  // slow reasoning-mode providers). Default 8s preserves prior behavior
  // for streaming chat where time-to-first-byte is the bottleneck. The
  // compaction service applies its own (much larger) override.
  const timeoutRaw =
    getEnv("LLM_REQUEST_TIMEOUT_MS") ||
    getEnv("VITE_LLM_REQUEST_TIMEOUT_MS") ||
    "";
  const parsedTimeout = Number(timeoutRaw);
  const requestTimeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : 8000;

  return {
    apiKey,
    model,
    baseURL,
    provider,
    temperature: 0.7,
    maxTokens: resolveLlmMaxTokens(),
    requestTimeoutMs,
    thinkingEnabled,
    toolArgumentsStreamMode: getEnv("LLM_TOOL_ARGUMENTS_STREAM_MODE") === "cumulative" ? "cumulative" : "delta",
    reasoningEffort,
  };
}
