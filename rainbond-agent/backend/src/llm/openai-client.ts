import OpenAI from "openai";
import type {
  LLMConfig,
  ChatMessage,
  ToolDefinition,
  ChatCompletionResponse,
  ChatCallOptions,
} from "./types.js";

// Endpoints (by baseURL) that rejected `stream_options.include_usage`. Some
// OpenAI-compatible proxies 400 on the field; usage logging is pure
// observability, so after one rejection we stop sending it to that endpoint
// for the process lifetime instead of failing or double-requesting.
const streamOptionsRejectingEndpoints = new Set<string>();

/** Test-only: clear the sticky stream_options rejection memory. */
export function __resetStreamOptionsRejectionMemoryForTests(): void {
  streamOptionsRejectingEndpoints.clear();
}

// Strip orphan tool_calls from assistant messages: every tool_call_id must
// be answered by a subsequent role:"tool" message, otherwise OpenAI/DeepSeek
// reject the request with HTTP 400. Orphans appear when a run paused at
// approval (or crashed) before the tool result was produced and the user
// later resumed the session with a new turn.
export function sanitizeOrphanToolCalls(messages: ChatMessage[]): ChatMessage[] {
  const respondedIds = new Set<string>();
  for (const msg of messages) {
    if (msg.role === "tool" && msg.tool_call_id) {
      respondedIds.add(String(msg.tool_call_id));
    }
  }

  return messages.map((msg) => {
    if (msg.role !== "assistant" || !Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) {
      return msg;
    }
    const kept = msg.tool_calls.filter((tc: any) => tc && tc.id && respondedIds.has(String(tc.id)));
    if (kept.length === msg.tool_calls.length) {
      return msg;
    }
    const next: ChatMessage = { ...msg };
    if (kept.length === 0) {
      delete (next as any).tool_calls;
    } else {
      (next as any).tool_calls = kept;
    }
    return next;
  });
}

type StreamedToolCallAccumulator = {
  id?: string;
  type?: "function";
  function: {
    name: string;
    arguments: string;
  };
};

function mergeStreamedText(current: string, next: string): string {
  if (!current) return next;
  if (!next || next === current || current.startsWith(next)) return current;
  if (next.startsWith(current)) return next;
  return current + next;
}

function mergeToolCallDelta(
  acc: StreamedToolCallAccumulator[],
  partialToolCalls: any[],
  argumentsMode: "delta" | "cumulative" = "delta"
) {
  partialToolCalls.forEach((partialToolCall) => {
    const index =
      typeof partialToolCall?.index === "number"
        ? partialToolCall.index
        : acc.length;

    const current =
      acc[index] ||
      {
        function: {
          name: "",
          arguments: "",
        },
      };

    if (typeof partialToolCall?.id === "string" && partialToolCall.id) {
      current.id = partialToolCall.id;
    }

    if (partialToolCall?.type === "function") {
      current.type = "function";
    }

    if (typeof partialToolCall?.function?.name === "string") {
      current.function.name = mergeStreamedText(
        current.function.name,
        partialToolCall.function.name
      );
    }

    if (typeof partialToolCall?.function?.arguments === "string") {
      // JSON deltas must be preserved byte-for-byte, including repeated braces.
      current.function.arguments = argumentsMode === "cumulative"
        ? partialToolCall.function.arguments
        : current.function.arguments + partialToolCall.function.arguments;
    }

    acc[index] = current;
  });
}

function finalizeToolCalls(
  acc: StreamedToolCallAccumulator[]
): ChatCompletionResponse["tool_calls"] {
  const toolCalls = acc
    .filter((item) => item && item.id && item.function && item.function.name)
    .map((item) => ({
      id: item.id as string,
      type: "function" as const,
      function: {
        name: item.function.name,
        arguments: item.function.arguments,
      },
    }));

  return toolCalls.length > 0 ? toolCalls : undefined;
}

export class OpenAIClient {
  private client: OpenAI;
  private config: LLMConfig;

  constructor(config: LLMConfig) {
    this.config = config;
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      timeout: config.requestTimeoutMs ?? 8000,
      // SDK retries connection-level errors (incl. undici "fetch failed" from
      // a reused stale keep-alive socket) before establishing the stream.
      // Explicit so a transient blip retries instead of aborting the run.
      maxRetries: 3,
      dangerouslyAllowBrowser: true, // Required for browser environment
    });
  }

  // Thinking-mode extras passed via the OpenAI-compatible request body.
  // The OpenAI SDK's typed surface won't recognize `thinking` /
  // `reasoning_effort`, but providers like DeepSeek and Xiaomi MiMo accept
  // them transparently. Three-state semantics on `thinkingEnabled`:
  //   true       → send {type:"enabled"}  (force thinking on)
  //   false      → send {type:"disabled"} (force thinking off — required for
  //                hybrid models like mimo-v2.5 that think by default)
  //   undefined  → omit the field         (let model use its own default)
  private buildThinkingExtras(): Record<string, unknown> {
    const extras: Record<string, unknown> = {};
    if (this.config.thinkingEnabled === true) {
      extras.thinking = { type: "enabled" };
    } else if (this.config.thinkingEnabled === false) {
      extras.thinking = { type: "disabled" };
    }
    if (this.config.reasoningEffort) {
      extras.reasoning_effort = this.config.reasoningEffort;
    }
    return extras;
  }

  async chat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: ChatCallOptions
  ): Promise<ChatCompletionResponse> {
    try {
      const sanitized = sanitizeOrphanToolCalls(messages);
      const droppedOrphans = sanitized.length === messages.length
        ? messages.reduce((sum, m, i) => {
            const before = (m as any).tool_calls?.length || 0;
            const after = (sanitized[i] as any).tool_calls?.length || 0;
            return sum + (before - after);
          }, 0)
        : 0;

      console.log("Calling OpenAI API:", {
        baseURL: this.config.baseURL,
        model: this.config.model,
        messageCount: sanitized.length,
        toolCount: tools?.length || 0,
        droppedOrphanToolCalls: droppedOrphans,
      });

      const response = await this.client.chat.completions.create(
        {
          model: this.config.model,
          messages: sanitized as OpenAI.Chat.ChatCompletionMessageParam[],
          tools: tools as OpenAI.Chat.ChatCompletionTool[] | undefined,
          temperature: options?.temperature ?? this.config.temperature ?? 0.7,
          max_tokens: options?.maxTokens ?? this.config.maxTokens,
          ...this.buildThinkingExtras(),
        },
        options?.signal ? { signal: options.signal } : undefined
      );

      // cachedTokens: OpenAI-format implicit prompt caching, when the provider
      // supports it. OpenAI reports usage.prompt_tokens_details.cached_tokens;
      // DeepSeek reports prompt_cache_hit_tokens. 0/undefined on providers
      // without implicit caching — this log line is how we tell which one the
      // configured endpoint actually is.
      const usage = response.usage as
        | (NonNullable<typeof response.usage> & {
            prompt_cache_hit_tokens?: number;
          })
        | undefined;
      console.log("OpenAI API response received:", {
        hasChoices: !!response.choices,
        choicesCount: response.choices?.length || 0,
        promptTokens: usage?.prompt_tokens,
        completionTokens: usage?.completion_tokens,
        cachedTokens:
          usage?.prompt_tokens_details?.cached_tokens ??
          usage?.prompt_cache_hit_tokens,
      });

      if (!response.choices || response.choices.length === 0) {
        throw new Error("No response from LLM");
      }

      const choice = response.choices[0];
      const message = choice.message;
      const reasoningContent =
        typeof (message as any).reasoning_content === "string"
          ? (message as any).reasoning_content
          : null;

      return {
        content: message.content,
        reasoning_content: reasoningContent,
        tool_calls: message.tool_calls as any,
        finish_reason: choice.finish_reason as any,
      };
    } catch (error: any) {
      console.error("OpenAI API error:", {
        message: error.message,
        status: error.status,
        type: error.type,
        code: error.code,
      });
      throw error;
    }
  }

  async streamChat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    onChunk?: (chunk: string) => void | Promise<void>,
    onReasoningChunk?: (chunk: string) => void | Promise<void>,
    options?: ChatCallOptions
  ): Promise<ChatCompletionResponse> {
    const baseURL = this.config.baseURL || "openai-default";
    // stream_options.include_usage makes the final stream chunk carry token
    // usage (incl. implicit-cache hits) — that's our only window into whether
    // the configured endpoint actually prefix-caches. Some OpenAI-compatible
    // proxies reject the field, so remember rejections per endpoint and stop
    // asking; usage logging is observability, never worth failing a run for.
    const wantUsage = !streamOptionsRejectingEndpoints.has(baseURL);
    const createStream = (withUsage: boolean) =>
      this.client.chat.completions.create(
        {
          model: this.config.model,
          messages: sanitizeOrphanToolCalls(messages) as OpenAI.Chat.ChatCompletionMessageParam[],
          tools: tools as OpenAI.Chat.ChatCompletionTool[] | undefined,
          temperature: options?.temperature ?? this.config.temperature ?? 0.7,
          max_tokens: options?.maxTokens ?? this.config.maxTokens,
          stream: true,
          ...(withUsage ? { stream_options: { include_usage: true } } : {}),
          ...this.buildThinkingExtras(),
        },
        options?.signal ? { signal: options.signal } : undefined
      );

    let stream: Awaited<ReturnType<typeof createStream>>;
    try {
      stream = await createStream(wantUsage);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (wantUsage && /stream_options/i.test(message)) {
        streamOptionsRejectingEndpoints.add(baseURL);
        console.warn(
          "[openai-client] endpoint rejected stream_options.include_usage, retrying without; usage logging unavailable on this endpoint"
        );
        stream = await createStream(false);
      } else {
        throw err;
      }
    }

    let content = "";
    let reasoning_content = "";
    const toolCallAccumulators: StreamedToolCallAccumulator[] = [];
    let finish_reason: any = "stop";
    let streamUsage:
      | (OpenAI.CompletionUsage & { prompt_cache_hit_tokens?: number })
      | undefined;

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;

      if (delta?.content) {
        content += delta.content;
        if (onChunk) {
          await onChunk(delta.content);
        }
      }

      if (typeof (delta as any)?.reasoning_content === "string") {
        const reasoningDelta = (delta as any).reasoning_content;
        reasoning_content += reasoningDelta;
        if (onReasoningChunk && reasoningDelta) {
          await onReasoningChunk(reasoningDelta);
        }
      }

      if (delta?.tool_calls) {
        mergeToolCallDelta(toolCallAccumulators, delta.tool_calls, this.config.toolArgumentsStreamMode);
      }

      if (chunk.choices[0]?.finish_reason) {
        finish_reason = chunk.choices[0].finish_reason;
      }

      // With include_usage the final chunk has empty choices and a usage
      // object; the delta reads above are all optional-chained so it is safe.
      if ((chunk as { usage?: typeof streamUsage }).usage) {
        streamUsage = (chunk as { usage?: typeof streamUsage }).usage;
      }
    }

    if (streamUsage) {
      console.log("OpenAI API stream completed:", {
        promptTokens: streamUsage.prompt_tokens,
        completionTokens: streamUsage.completion_tokens,
        cachedTokens:
          streamUsage.prompt_tokens_details?.cached_tokens ??
          streamUsage.prompt_cache_hit_tokens,
      });
    }

    return {
      content: content || null,
      reasoning_content: reasoning_content || null,
      tool_calls: finalizeToolCalls(toolCallAccumulators),
      finish_reason,
    };
  }
}
