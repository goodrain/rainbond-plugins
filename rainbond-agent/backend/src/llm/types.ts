export interface LLMConfig {
  apiKey: string;
  model: string;
  baseURL?: string;
  provider?: "openai" | "anthropic";
  /** Incremental by default; only use cumulative for endpoints that send snapshots. */
  toolArgumentsStreamMode?: "delta" | "cumulative";
  temperature?: number;
  maxTokens?: number;
  requestTimeoutMs?: number;
  // Thinking mode toggle for OpenAI-compatible providers that support it
  // (DeepSeek thinking_mode, Xiaomi MiMo hybrid models).
  //   true       → request body carries {thinking:{type:"enabled"}}
  //   false      → request body carries {thinking:{type:"disabled"}} —
  //                required to silence reasoning on hybrid models such as
  //                mimo-v2.5 / mimo-v2.5-pro / mimo-v2-pro / mimo-v2-omni
  //                that emit reasoning_content by default.
  //   undefined  → field omitted; provider uses its own default.
  // When the model returns reasoning_content, the run loop streams it to the
  // frontend as a collapsible "思考过程" block.
  thinkingEnabled?: boolean;
  reasoningEffort?: "low" | "medium" | "high";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  reasoning_content?: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  /**
   * Runtime-only marker (NOT persisted to db). Set true by the
   * server-side streaming path when a streamed assistant message was
   * interrupted before completion. Used by the abort truncation
   * protocol (see runtime/truncate-on-abort.ts) to drop partials from
   * priorTurnMessages. Cleared (or never set) on normally-completed
   * messages.
   */
  _partial?: boolean;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatCompletionResponse {
  content: string | null;
  reasoning_content?: string | null;
  tool_calls?: ToolCall[];
  finish_reason: "stop" | "tool_calls" | "length" | "content_filter";
}

/**
 * Per-call options for chat() / streamChat(). Currently carries the
 * external AbortSignal forwarded from RunAbortRegistry — when fired,
 * the underlying HTTP request is aborted (~ms latency).
 */
export interface ChatCallOptions {
  signal?: AbortSignal;
  /** Per-call overrides used by bounded auxiliary requests such as compaction. */
  temperature?: number;
  maxTokens?: number;
}
