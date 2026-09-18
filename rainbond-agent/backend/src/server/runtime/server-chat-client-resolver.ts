import { CustomAnthropicClient } from "../../llm/custom-anthropic-client.js";
import { getLLMConfig } from "../../llm/config.js";
import { OpenAIClient } from "../../llm/openai-client.js";
import type {
  ChatCompletionResponse,
  ChatCallOptions,
  ChatMessage,
  LLMConfig,
  ToolDefinition,
} from "../../llm/types.js";

export interface ServerChatClient {
  chat: (
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: ChatCallOptions
  ) => Promise<ChatCompletionResponse>;
  streamChat?: (
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    onChunk?: (chunk: string) => void | Promise<void>,
    onReasoningChunk?: (chunk: string) => void | Promise<void>,
    options?: { signal?: AbortSignal }
  ) => Promise<ChatCompletionResponse>;
}

export interface ServerChatClientResolver {
  resolve(input?: {
    enterpriseId?: string;
    sourceSystem?: string;
  }): Promise<ServerChatClient | null>;
}

export interface CreateServerChatClientResolverOptions {
  llmClient?: ServerChatClient | null;
  llmConfigProvider?: (ctx?: {
    enterpriseId?: string;
    sourceSystem?: string;
  }) => Promise<LLMConfig>;
  fallbackConfig?: () => LLMConfig;
}

export function createServerChatClient(config: LLMConfig): ServerChatClient {
  return config.provider === "anthropic"
    ? new CustomAnthropicClient(config)
    : new OpenAIClient(config);
}

export function createServerChatClientResolver(
  options: CreateServerChatClientResolverOptions = {}
): ServerChatClientResolver {
  let fallbackClient: ServerChatClient | null | undefined;

  return {
    async resolve(input = {}) {
      if (options.llmClient !== undefined) {
        return options.llmClient;
      }

      if (options.llmConfigProvider) {
        try {
          return createServerChatClient(
            await options.llmConfigProvider({
              enterpriseId: input.enterpriseId,
              sourceSystem: input.sourceSystem,
            })
          );
        } catch {
          return null;
        }
      }

      if (fallbackClient !== undefined) {
        return fallbackClient;
      }

      try {
        fallbackClient = createServerChatClient(
          (options.fallbackConfig || getLLMConfig)()
        );
      } catch {
        fallbackClient = null;
      }
      return fallbackClient;
    },
  };
}
