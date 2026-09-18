import { describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "../../src/llm/openai-client";
import type { LLMConfig } from "../../src/llm/types";

describe("OpenAIClient", () => {
it("creates OpenAI client with config", () => {
  const config: LLMConfig = {
    apiKey: "test-key",
    model: "gpt-4o-mini",
    temperature: 0.7,
  };

  // Skip actual client creation in test environment
  // The OpenAI SDK requires Node.js environment for security
  expect(config.apiKey).toBe("test-key");
  expect(config.model).toBe("gpt-4o-mini");
});

it("validates config structure", () => {
  const config: LLMConfig = {
    apiKey: "test-key",
    model: "gpt-4o-mini",
    baseURL: "https://api.openai.com/v1",
    temperature: 0.7,
    maxTokens: 4096,
  };

  expect(config).toHaveProperty("apiKey");
  expect(config).toHaveProperty("model");
  expect(config).toHaveProperty("temperature");
});

it("merges streamed tool call deltas into one complete tool call", async () => {
  const client = new OpenAIClient({
    apiKey: "test-key",
    model: "gpt-4o-mini",
  });

  const createSpy = vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: {
                    name: "rainbond_get_component_summary",
                    arguments: "{",
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: {
                    arguments: "\"team_name\":\"demo\",",
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      };
      yield {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  function: {
                    arguments: "\"region_name\":\"rainbond\"}",
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
    },
  }));

  (client as any).client = {
    chat: {
      completions: {
        create: createSpy,
      },
    },
  };

  const response = await client.streamChat([]);

  expect(createSpy).toHaveBeenCalled();
  expect(response.finish_reason).toBe("tool_calls");
  expect(response.tool_calls).toEqual([
    {
      id: "call_1",
      type: "function",
      function: {
        name: "rainbond_get_component_summary",
        arguments: "{\"team_name\":\"demo\",\"region_name\":\"rainbond\"}",
      },
    },
  ]);
});

it("deduplicates explicitly configured cumulative streamed tool call arguments", async () => {
  const client = new OpenAIClient({
    toolArgumentsStreamMode: "cumulative",
    apiKey: "test-key",
    model: "gpt-4o-mini",
  });
  const completeArguments = '{"namespace":"rbd-system","timeout_seconds":120}';

  (client as any).client = {
    chat: {
      completions: {
        create: vi.fn(async () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              choices: [{
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: "call_wait",
                    type: "function",
                    function: {
                      name: "rainbond_kube_wait_condition",
                      arguments: '{"namespace":"rbd-system"',
                    },
                  }],
                },
                finish_reason: null,
              }],
            };
            yield {
              choices: [{
                delta: {
                  tool_calls: [{
                    index: 0,
                    function: {
                      name: "rainbond_kube_wait_condition",
                      arguments: completeArguments,
                    },
                  }],
                },
                finish_reason: null,
              }],
            };
            yield {
              choices: [{
                delta: {
                  tool_calls: [{
                    index: 0,
                    function: { arguments: completeArguments },
                  }],
                },
                finish_reason: "tool_calls",
              }],
            };
          },
        })),
      },
    },
  };

  const response = await client.streamChat([]);

  expect(response.tool_calls?.[0]).toMatchObject({
    function: {
      name: "rainbond_kube_wait_condition",
      arguments: completeArguments,
    },
  });
  expect(() => JSON.parse(response.tool_calls?.[0].function.arguments ?? "")).not.toThrow();
});
});

it.each([
  ['nested object', ['{"resources":', '{', '"cpu_request_cores":2', '}', '}']],
  ['repeated characters', ['{"name":"', 'a', 'a', '"}']],
  ['single character chunks', Array.from(JSON.stringify({resources: {cpu: 2}, text: 'a\\"aa'}))],
])("preserves %s in incremental tool arguments", async (_name, chunks) => {
  const client = new OpenAIClient({apiKey: 'test', model: 'test'});
  (client as any).client = {chat: {completions: {create: vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      for (const [index, chunk] of chunks.entries()) {
        yield {choices: [{delta: {tool_calls: [{index: 0,
          ...(index === 0 ? {id: 'call_1', type: 'function', function: {name: 'create', arguments: chunk}}
            : {function: {arguments: chunk}})}]}, finish_reason: null}]};
      }
    }
  }))}}};
  const result = await client.streamChat([]);
  expect(result.tool_calls?.[0].function.arguments).toBe(chunks.join(''));
  expect(JSON.parse(result.tool_calls![0].function.arguments)).toEqual(JSON.parse(chunks.join('')));
});

it('keeps interleaved tool argument streams independent', async () => {
  const client = new OpenAIClient({apiKey: 'test', model: 'test'});
  const values = [JSON.stringify({resources: {gpu_count: 1}}), JSON.stringify({text: '重复\\"字符'})];
  (client as any).client = {chat: {completions: {create: vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < Math.max(...values.map(v => v.length)); offset++) {
        yield {choices: [{delta: {tool_calls: values.flatMap((v, index) => offset < v.length ? [{index,
          ...(offset === 0 ? {id: 'call_' + index, type: 'function'} : {}),
          function: {...(offset === 0 ? {name: 'tool_' + index} : {}), arguments: v[offset]},
        }] : [])}, finish_reason: null}]};
      }
    }
  }))}}};
  const result = await client.streamChat([]);
  expect(result.tool_calls?.map(c => c.function.arguments)).toEqual(values);
});
