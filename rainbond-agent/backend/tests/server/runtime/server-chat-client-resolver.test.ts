// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { CustomAnthropicClient } from "../../../src/llm/custom-anthropic-client";
import { OpenAIClient } from "../../../src/llm/openai-client";
import type { ServerChatClient } from "../../../src/server/runtime/server-llm-executor";
import {
  createServerChatClient,
  createServerChatClientResolver,
} from "../../../src/server/runtime/server-chat-client-resolver";

const explicitClient: ServerChatClient = {
  chat: vi.fn(async () => ({ content: "explicit", finish_reason: "stop" })),
};

describe("server chat client resolver", () => {
  it("prefers an explicit client without calling the config provider", async () => {
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "openai" as const,
    }));
    const resolver = createServerChatClientResolver({
      llmClient: explicitClient,
      llmConfigProvider: provider,
    });

    await expect(resolver.resolve({ enterpriseId: "ent-1" })).resolves.toBe(
      explicitClient
    );
    expect(provider).not.toHaveBeenCalled();
  });

  it("treats explicit null as disabling all config resolution", async () => {
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "openai" as const,
    }));
    const fallbackConfig = vi.fn(() => ({
      apiKey: "fallback-key",
      model: "fallback-model",
      provider: "openai" as const,
    }));
    const resolver = createServerChatClientResolver({
      llmClient: null,
      llmConfigProvider: provider,
      fallbackConfig,
    });

    await expect(resolver.resolve({ enterpriseId: "ent-1" })).resolves.toBeNull();
    expect(provider).not.toHaveBeenCalled();
    expect(fallbackConfig).not.toHaveBeenCalled();
  });

  it("passes enterprise and source system to the provider", async () => {
    const provider = vi.fn(async () => ({
      apiKey: "provider-key",
      model: "provider-model",
      provider: "anthropic" as const,
    }));
    const resolver = createServerChatClientResolver({
      llmConfigProvider: provider,
    });

    const client = await resolver.resolve({
      enterpriseId: "ent-runtime",
      sourceSystem: "feishu",
    });

    expect(client).toBeInstanceOf(CustomAnthropicClient);
    expect(provider).toHaveBeenCalledWith({
      enterpriseId: "ent-runtime",
      sourceSystem: "feishu",
    });
  });

  it("returns null when the provider throws instead of using the fallback", async () => {
    const provider = vi.fn(async () => {
      throw new Error("console unavailable");
    });
    const fallbackConfig = vi.fn(() => ({
      apiKey: "fallback-key",
      model: "fallback-model",
      provider: "openai" as const,
    }));
    const resolver = createServerChatClientResolver({
      llmConfigProvider: provider,
      fallbackConfig,
    });

    await expect(resolver.resolve({ enterpriseId: "ent-1" })).resolves.toBeNull();
    expect(fallbackConfig).not.toHaveBeenCalled();
  });

  it("uses and caches the fallback config when no explicit source is configured", async () => {
    const fallbackConfig = vi.fn(() => ({
      apiKey: "fallback-key",
      model: "fallback-model",
      provider: "openai" as const,
    }));
    const resolver = createServerChatClientResolver({ fallbackConfig });

    const first = await resolver.resolve({ enterpriseId: "ent-1" });
    const second = await resolver.resolve({ enterpriseId: "ent-2" });

    expect(first).toBeInstanceOf(OpenAIClient);
    expect(second).toBe(first);
    expect(fallbackConfig).toHaveBeenCalledTimes(1);
  });

  it("creates OpenAI-compatible clients for every non-anthropic provider", () => {
    expect(
      createServerChatClient({
        apiKey: "openai-key",
        model: "openai-model",
        provider: "openai",
      })
    ).toBeInstanceOf(OpenAIClient);
  });
});
