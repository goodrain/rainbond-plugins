import type {
  LLMConfig,
  ChatMessage,
  ToolDefinition,
  ChatCompletionResponse,
  ChatCallOptions,
} from "./types.js";

/**
 * Connection-level transport failures worth retrying. Excludes AbortError
 * (user/timeout cancellation — must propagate). "fetch failed" is undici's
 * wrapper for ECONNRESET/socket errors, notably when a kept-alive socket the
 * server already closed gets reused (instant failure). The MCP client retries
 * the same class; this brings the LLM call to parity so a single stale-socket
 * blip no longer aborts the whole run.
 */
function isTransientConnError(err: unknown): boolean {
  if (!err || (err as { name?: string }).name === "AbortError") {
    return false;
  }
  const msg = (
    err instanceof Error ? err.message : String(err)
  ).toLowerCase();
  return /fetch failed|econnreset|etimedout|econnrefused|socket hang up|network error|terminated/.test(
    msg
  );
}

async function fetchWithConnRetry(
  url: string,
  init: RequestInit,
  attempts = 3,
  baseDelayMs = 300
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      lastErr = err;
      if (!isTransientConnError(err) || attempt === attempts - 1) {
        throw err;
      }
      console.warn(
        `[anthropic-client] transient connection error (attempt ${
          attempt + 1
        }/${attempts}), retrying: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      await new Promise((resolve) =>
        setTimeout(resolve, baseDelayMs * Math.pow(2, attempt))
      );
    }
  }
  throw lastErr;
}

/**
 * Anthropic prompt caching: mark the system prompt and the last conversation
 * message with cache_control breakpoints. The provider then caches the request
 * prefix (tools + system + prior turns); on the next agent-loop turn the prefix
 * is unchanged up to the previous breakpoint, so it is read from cache (~90%
 * input-token discount + lower latency). With skill narratives the system
 * prompt alone can exceed 50k tokens, so this dominates per-turn cost.
 *
 * Escape hatches:
 * - COPILOT_PROMPT_CACHE=off disables the markers entirely (for
 *   Anthropic-compatible proxies that reject unknown fields).
 * - If the endpoint returns a 400 that mentions cache_control, the request is
 *   retried once without markers so incompatible proxies degrade gracefully
 *   instead of failing the run.
 */
function isPromptCacheDisabled(): boolean {
  return (
    typeof process !== "undefined" &&
    (process.env?.COPILOT_PROMPT_CACHE || "").toLowerCase() === "off"
  );
}

const CACHE_CONTROL = { type: "ephemeral" } as const;

type AnthropicTextBlock = {
  type: "text";
  text: string;
  cache_control?: typeof CACHE_CONTROL;
};

type AnthropicMessage = {
  role: "user" | "assistant";
  content: string | AnthropicTextBlock[];
};

function isCacheControlRejection(status: number, errorText: string): boolean {
  return status === 400 && /cache_control|cache control/i.test(errorText);
}

/**
 * Sticky memory of endpoints (keyed by baseURL) that have rejected
 * cache_control. The first 400(cache_control) degrades to the uncached shape
 * AND records the endpoint here; every later request to the same endpoint then
 * sends the uncached shape on the FIRST try. Without this, an endpoint that
 * never supports cache_control would make every LLM call fail-then-retry,
 * doubling its request count for the whole process lifetime.
 *
 * Module-level so all clients sharing a baseURL share the learning. Process-
 * scoped (no persistence) — a restart re-learns on the first call, which is
 * the cheap path.
 */
const cacheControlRejectingEndpoints = new Set<string>();

/** Test-only: clear the sticky rejection memory between cases. */
export function __resetCacheRejectionMemoryForTests(): void {
  cacheControlRejectingEndpoints.clear();
}

export class CustomAnthropicClient {
  private config: LLMConfig;

  constructor(config: LLMConfig) {
    this.config = config;
  }

  async chat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: ChatCallOptions
  ): Promise<ChatCompletionResponse> {
    const timeoutMs = this.config.requestTimeoutMs ?? 8000;
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), timeoutMs)
      : undefined;

    // Forward external abort signal (run-level AbortController) into the
    // internal controller so user "stop" requests interrupt fetch immediately.
    // Paired add/removeEventListener (cleanup in finally) is mandatory —
    // run-level signal can fan out to many LLM/MCP calls and would otherwise
    // accumulate listeners and trip MaxListenersExceededWarning.
    const externalSignal = options?.signal;
    const onExternalAbort =
      externalSignal && controller
        ? () => {
            if (!controller.signal.aborted) controller.abort();
          }
        : undefined;
    if (externalSignal && onExternalAbort) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort);
      }
    }

    try {
      console.log("Calling Anthropic API (custom client):", {
        baseURL: this.config.baseURL,
        model: this.config.model,
        messageCount: messages.length,
        toolCount: tools?.length || 0,
      });

      // Join all system messages so per-turn recall context is preserved.
      const systemMessage = messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n");
      const plainMessages: AnthropicMessage[] = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "assistant" : ("user" as const),
          content: m.content || "",
        }));

      // Convert tools to Anthropic format
      const anthropicTools = tools?.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        input_schema: tool.function.parameters,
      }));

      const buildRequestBody = (withCache: boolean) => {
        let system: string | AnthropicTextBlock[] = systemMessage;
        let outMessages: AnthropicMessage[] = plainMessages;
        if (withCache) {
          if (systemMessage) {
            system = [
              { type: "text", text: systemMessage, cache_control: CACHE_CONTROL },
            ];
          }
          // Moving breakpoint on the last non-empty message: the prefix up to
          // the previous turn's breakpoint stays byte-identical, so each turn
          // re-reads the cached prefix and extends the cache by one turn.
          for (let i = plainMessages.length - 1; i >= 0; i--) {
            const content = plainMessages[i].content;
            if (typeof content === "string" && content) {
              outMessages = plainMessages.map((m, idx) =>
                idx === i
                  ? {
                      role: m.role,
                      content: [
                        {
                          type: "text" as const,
                          text: content,
                          cache_control: CACHE_CONTROL,
                        },
                      ],
                    }
                  : m
              );
              break;
            }
          }
        }
        return {
          model: this.config.model,
          max_tokens: options?.maxTokens ?? this.config.maxTokens ?? 4096,
          system,
          messages: outMessages,
          ...(anthropicTools && anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
          temperature: options?.temperature ?? this.config.temperature,
        };
      };

      const baseURL = this.config.baseURL || "https://api.anthropic.com";
      const url = `${baseURL}/v1/messages`;

      // Skip caching markers entirely if this endpoint already rejected
      // cache_control once: sending the uncached shape on the first try avoids
      // the per-request fail-then-retry penalty for incompatible proxies.
      const cacheEnabled =
        !isPromptCacheDisabled() && !cacheControlRejectingEndpoints.has(baseURL);

      const headers = {
        "Content-Type": "application/json",
        "x-api-key": this.config.apiKey,
        "anthropic-version": "2023-06-01",
      };

      console.log("Sending request to:", url, {
        promptCache: cacheEnabled,
      });

      const sendOnce = async (withCache: boolean) =>
        fetchWithConnRetry(url, {
          method: "POST",
          headers,
          body: JSON.stringify(buildRequestBody(withCache)),
          signal: controller?.signal,
        });

      let response = await sendOnce(cacheEnabled);

      console.log("Response status:", response.status);

      if (!response.ok) {
        const errorText = await response.text();
        if (cacheEnabled && isCacheControlRejection(response.status, errorText)) {
          // Anthropic-compatible proxy that rejects cache_control: degrade to
          // the uncached request shape instead of failing the run, and remember
          // this endpoint so future requests skip the cached shape up front.
          cacheControlRejectingEndpoints.add(baseURL);
          console.warn(
            "[anthropic-client] endpoint rejected cache_control, retrying without prompt caching"
          );
          response = await sendOnce(false);
          if (!response.ok) {
            const retryErrorText = await response.text();
            console.error("API error response:", retryErrorText);
            throw new Error(
              `API request failed: ${response.status} ${retryErrorText}`
            );
          }
        } else {
          console.error("API error response:", errorText);
          throw new Error(`API request failed: ${response.status} ${errorText}`);
        }
      }

      const data = await response.json();

      console.log("Anthropic API response received:", {
        stopReason: data.stop_reason,
        contentBlocks: data.content?.length || 0,
        inputTokens: data.usage?.input_tokens,
        cacheReadTokens: data.usage?.cache_read_input_tokens,
        cacheWriteTokens: data.usage?.cache_creation_input_tokens,
      });

      // Convert response to OpenAI-compatible format
      let content = "";
      let tool_calls: any[] | undefined;

      for (const block of data.content || []) {
        if (block.type === "text") {
          content += block.text;
        } else if (block.type === "tool_use") {
          if (!tool_calls) tool_calls = [];
          tool_calls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.input),
            },
          });
        }
      }

      return {
        content: content || null,
        reasoning_content: null,
        tool_calls,
        finish_reason: data.stop_reason as any,
      };
    } catch (error: any) {
      // Distinguish "user/upstream aborted" from "our internal timeout fired".
      // If external signal is aborted, surface a real AbortError (named) so
      // run-loop catches and runs the truncation protocol — NOT the
      // "request timed out" path below, which would mask the user's intent.
      if (error?.name === "AbortError") {
        if (externalSignal?.aborted) {
          const abortErr = new Error("Request aborted by run-level signal");
          (abortErr as Error & { name: string }).name = "AbortError";
          throw abortErr;
        }
        throw new Error(`LLM request timed out after ${timeoutMs}ms`);
      }
      console.error("Anthropic API error:", {
        message: error.message,
        stack: error.stack,
      });
      throw error;
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      // CRITICAL: paired removeEventListener prevents listener leak.
      // Run-level AbortSignal is shared across many LLM/MCP calls;
      // unbalanced add/remove would trip MaxListenersExceededWarning.
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  async streamChat(
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    _onChunk?: (chunk: string) => void | Promise<void>,
    _onReasoningChunk?: (chunk: string) => void | Promise<void>,
    options?: ChatCallOptions
  ): Promise<ChatCompletionResponse> {
    return this.chat(messages, tools, options);
  }
}
