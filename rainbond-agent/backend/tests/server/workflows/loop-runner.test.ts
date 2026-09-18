// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildLoopMessages,
  buildToolFunctionSchemas,
  canonicalizeArgs,
  classifyLLMResponse,
  injectTenantArgs,
  resolveToolPool,
  runLoop,
} from "../../../src/server/workflows/loop-runner";
import type { McpToolResult } from "../../../src/server/integrations/rainbond-mcp/types";

describe("loop-runner: resolveToolPool", () => {
  it("uses explicit tool_pool when provided", () => {
    const pool = resolveToolPool({
      stageToolPool: ["rainbond_get_component_summary"],
      preferredTools: ["rainbond_get_app_detail", "rainbond_manage_component_envs"],
    });
    expect(pool).toEqual(["rainbond_get_component_summary"]);
  });

  it("falls back to the full skill preferred_tools list including mutating tools (approval is enforced at runtime)", () => {
    const pool = resolveToolPool({
      stageToolPool: undefined,
      preferredTools: [
        "rainbond_get_app_detail",
        "rainbond_get_component_summary",
        "rainbond_manage_component_envs",
        "rainbond_manage_component_dependency",
      ],
    });
    expect(pool).toEqual([
      "rainbond_get_app_detail",
      "rainbond_get_component_summary",
      "rainbond_manage_component_envs",
      "rainbond_manage_component_dependency",
    ]);
  });

  it("returns empty when neither source provides tools", () => {
    const pool = resolveToolPool({
      stageToolPool: undefined,
      preferredTools: [],
    });
    expect(pool).toEqual([]);
  });
});

describe("loop-runner: buildToolFunctionSchemas", () => {
  it("builds function-calling schemas hiding tenant context args", () => {
    const schemas = buildToolFunctionSchemas({
      tools: ["rainbond_get_pod_detail"],
      inputSchemaProperties: {
        service_id: { type: "string" },
        pod_name: { type: "string" },
      },
      exposedInputs: ["service_id", "pod_name"],
    });

    expect(schemas).toHaveLength(2); // tool + stop_loop
    const podDetail = schemas.find((s) => s.function.name === "rainbond_get_pod_detail");
    expect(podDetail).toBeDefined();
    const props = podDetail!.function.parameters.properties as Record<string, unknown>;
    expect(props).not.toHaveProperty("team_name");
    expect(props).not.toHaveProperty("region_name");
    expect(props).not.toHaveProperty("app_id");
    expect(props).toHaveProperty("service_id");
    expect(props).toHaveProperty("pod_name");
  });

  it("always appends stop_loop schema", () => {
    const schemas = buildToolFunctionSchemas({
      tools: [],
      inputSchemaProperties: {},
      exposedInputs: [],
    });
    expect(schemas).toHaveLength(1);
    expect(schemas[0].function.name).toBe("stop_loop");
    expect(schemas[0].function.parameters.required).toContain("reason");
  });

  it("only exposes input properties listed in exposed_inputs", () => {
    const schemas = buildToolFunctionSchemas({
      tools: ["rainbond_get_component_logs"],
      inputSchemaProperties: {
        service_id: { type: "string" },
        action: { type: "string", enum: ["service", "container"] },
        lines: { type: "integer" },
        follow: { type: "boolean" },
      },
      exposedInputs: ["service_id", "action"],
    });
    const props = schemas[0].function.parameters.properties as Record<string, unknown>;
    expect(props).toHaveProperty("service_id");
    expect(props).toHaveProperty("action");
    expect(props).not.toHaveProperty("lines");
    expect(props).not.toHaveProperty("follow");
  });

  it("prefers MCP tool description and inputSchema when registry contains the tool", () => {
    const registry = new Map([
      [
        "rainbond_manage_component_dependency",
        {
          name: "rainbond_manage_component_dependency",
          description: "Add or remove a runtime dependency between two components.",
          inputSchema: {
            type: "object",
            properties: {
              service_id: { type: "string" },
              dep_service_id: { type: "string" },
              open_inner: { type: "boolean" },
              container_port: { type: "integer" },
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
            },
            required: ["service_id", "dep_service_id", "team_name", "app_id"],
          },
        },
      ],
    ]);
    const schemas = buildToolFunctionSchemas({
      tools: ["rainbond_manage_component_dependency"],
      // Skill-side input_schema must NOT be used when MCP definition is present.
      inputSchemaProperties: {
        service_id: { type: "string" },
        action: { type: "string" },
      },
      exposedInputs: ["service_id"],
      mcpToolRegistry: registry,
    });
    const fn = schemas[0].function;
    expect(fn.name).toBe("rainbond_manage_component_dependency");
    expect(fn.description).toMatch(/dependency/);
    const props = fn.parameters.properties as Record<string, unknown>;
    expect(props).toHaveProperty("dep_service_id");
    expect(props).toHaveProperty("open_inner");
    // tenant context fields must be stripped — the runtime injects them.
    expect(props).not.toHaveProperty("team_name");
    expect(props).not.toHaveProperty("region_name");
    expect(props).not.toHaveProperty("app_id");
    // required must reflect MCP's, minus tenant context.
    expect(fn.parameters.required).toEqual(["service_id", "dep_service_id"]);
  });

  it("falls back to SKILL.md schema for tools missing from the MCP registry", () => {
    const schemas = buildToolFunctionSchemas({
      tools: ["set_repair_intent"],
      inputSchemaProperties: {
        repair_action: { type: "string" },
        envs: { type: "array" },
      },
      exposedInputs: ["repair_action", "envs"],
      mcpToolRegistry: new Map(),
    });
    const props = schemas[0].function.parameters.properties as Record<string, unknown>;
    expect(props).toHaveProperty("repair_action");
    expect(props).toHaveProperty("envs");
    expect(schemas[0].function.description).toBeUndefined();
  });
});

describe("loop-runner: injectTenantArgs", () => {
  const baseContext = {
    team_name: "team-a",
    region_name: "region-a",
    app_id: 42,
    enterprise_id: "eid-1",
    component_id: "svc-default",
  };

  it("injects tenant args and overrides any LLM-supplied tenant fields", () => {
    const llmArgs = {
      service_id: "svc-x",
      team_name: "evil-tenant",
      region_name: "evil-region",
      pod_name: "p-1",
    };
    const merged = injectTenantArgs(llmArgs, baseContext);
    expect(merged.team_name).toBe("team-a");
    expect(merged.region_name).toBe("region-a");
    expect(merged.app_id).toBe(42);
    expect(merged.enterprise_id).toBe("eid-1");
    expect(merged.service_id).toBe("svc-x");
    expect(merged.pod_name).toBe("p-1");
  });

  it("falls back service_id to component_id when LLM omits it", () => {
    const merged = injectTenantArgs({ pod_name: "p-1" }, baseContext);
    expect(merged.service_id).toBe("svc-default");
  });

  it("keeps LLM-provided service_id when given", () => {
    const merged = injectTenantArgs({ service_id: "svc-other" }, baseContext);
    expect(merged.service_id).toBe("svc-other");
  });
});

describe("loop-runner: canonicalizeArgs", () => {
  it("produces the same string for keys in different orders", () => {
    expect(canonicalizeArgs({ a: 1, b: 2 })).toEqual(canonicalizeArgs({ b: 2, a: 1 }));
  });
  it("differentiates different values", () => {
    expect(canonicalizeArgs({ a: 1 })).not.toEqual(canonicalizeArgs({ a: 2 }));
  });
});

describe("loop-runner: classifyLLMResponse", () => {
  const pool = ["rainbond_get_component_summary", "rainbond_get_component_events"];

  it("recognizes a stop_loop call", () => {
    const result = classifyLLMResponse({
      toolCalls: [
        { name: "stop_loop", args: { reason: "done" } },
      ],
      pool,
      seenSignatures: new Set<string>(),
    });
    expect(result).toMatchObject({ kind: "stop", reason: "done" });
  });

  it("treats no tool call as implicit stop", () => {
    const result = classifyLLMResponse({
      toolCalls: [],
      pool,
      seenSignatures: new Set<string>(),
    });
    expect(result).toMatchObject({ kind: "stop", reason: "no_tool_selected" });
  });

  it("rejects out-of-pool calls with a continuable error", () => {
    const result = classifyLLMResponse({
      toolCalls: [{ name: "evil_tool", args: {} }],
      pool,
      seenSignatures: new Set<string>(),
    });
    expect(result).toMatchObject({ kind: "error", reason: "tool_not_in_pool" });
  });

  it("flags any duplicate call as a continuable error so the model can retry differently", () => {
    const sig = `rainbond_get_component_summary::${canonicalizeArgs({ service_id: "x" })}`;
    const result = classifyLLMResponse({
      toolCalls: [
        { name: "rainbond_get_component_summary", args: { service_id: "x" } },
      ],
      pool,
      seenSignatures: new Set([sig]),
    });
    expect(result.kind).toBe("error");
    expect((result as { reason: string }).reason).toMatch(/duplicate_call/);
  });

  it("accepts a valid in-pool call", () => {
    const result = classifyLLMResponse({
      toolCalls: [
        { name: "rainbond_get_component_events", args: { service_id: "y" } },
      ],
      pool,
      seenSignatures: new Set<string>(),
    });
    expect(result).toMatchObject({ kind: "tool", name: "rainbond_get_component_events" });
  });

  it("ignores parallel calls beyond the first", () => {
    const result = classifyLLMResponse({
      toolCalls: [
        { name: "rainbond_get_component_summary", args: {} },
        { name: "rainbond_get_component_events", args: {} },
      ],
      pool,
      seenSignatures: new Set<string>(),
    });
    expect(result).toMatchObject({ kind: "tool", name: "rainbond_get_component_summary" });
  });
});

describe("loop-runner: buildLoopMessages", () => {
  it("assembles system + user + history messages", () => {
    const messages = buildLoopMessages({
      skillName: "T",
      skillId: "t",
      narrative: "narrative body",
      maxIterations: 8,
      userMessage: "排查这个组件",
      skillInput: { service_id: "svc-x" },
      history: [
        {
          name: "rainbond_get_component_summary",
          args: { service_id: "svc-x" },
          output: { status: "waiting" },
        },
      ],
    });

    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("narrative body");
    expect(messages[0].content).toContain("最多迭代 8");

    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toContain("排查这个组件");

    const toolMessage = messages.find((m) => m.role === "tool");
    expect(toolMessage).toBeDefined();
    expect((toolMessage as { content: string }).content).toContain("waiting");
  });
});

interface FakeLLMScript {
  responses: Array<{
    tool_calls?: Array<{
      id?: string;
      type?: "function";
      function: { name: string; arguments: string };
    }>;
    content?: string | null;
    reasoning_content?: string | null;
  }>;
  onCall?: (args: {
    iteration: number;
    messages: unknown[];
  }) => void;
}

function fakeLLMClient(script: FakeLLMScript) {
  let i = 0;
  return {
    chat: async (messages: unknown[]) => {
      const iteration = i;
      script.onCall?.({ iteration, messages });
      const resp = script.responses[i++] || { content: "(no more)" };
      return {
        content: resp.content ?? null,
        reasoning_content: resp.reasoning_content,
        tool_calls: resp.tool_calls,
        finish_reason: "stop",
      };
    },
  };
}

function fakeToolClient(
  responses: Record<string, McpToolResult<unknown>>
) {
  return {
    callTool: async <T>(name: string): Promise<McpToolResult<T>> => {
      const r = responses[name];
      if (!r) throw new Error(`No fake response for ${name}`);
      return r as McpToolResult<T>;
    },
  };
}

describe("loop-runner: runLoop end-to-end", () => {
  const baseCtx = {
    team_name: "team-a",
    region_name: "region-a",
    app_id: 42,
    enterprise_id: "eid-1",
    component_id: "svc-default",
  };

  it("runs to stop_loop and records iterations on every entry", async () => {
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({ service_id: "svc-x" }),
              },
            },
          ],
        },
        {
          tool_calls: [
            {
              id: "c2",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "enough" }),
              },
            },
          ],
        },
      ],
    });
    const tool = fakeToolClient({
      rainbond_get_component_summary: {
        isError: false,
        structuredContent: { status: "running" },
        content: [],
      },
    });
    const trace: Array<Record<string, unknown>> = [];

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async (entry) => {
        trace.push(entry);
      },
    });

    expect(result.stoppedBy).toBe("enough");
    expect(result.iterations).toBe(1);
    expect(result.toolOutputs).toHaveLength(1);
    expect(result.toolOutputs[0]).toMatchObject({
      name: "rainbond_get_component_summary",
      iteration: 1,
      stage_id: "investigate",
    });
    expect(trace.some((t) => t.tool_name === "rainbond_get_component_summary")).toBe(true);
    expect(trace.some((t) => t.tool_name === "stop_loop")).toBe(true);
    expect(result.lastSequence).toBe(102);
  });

  it("suspends with pendingApproval before executing a mutating MCP tool", async () => {
    const calls: string[] = [];
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_manage_component_dependency",
                arguments: JSON.stringify({
                  service_id: "svc-api",
                  dep_service_id: "svc-pg",
                }),
              },
            },
          ],
        },
      ],
    });
    const tool = {
      callTool: async <T>(name: string): Promise<McpToolResult<T>> => {
        calls.push(name);
        return { isError: false, structuredContent: {}, content: [] } as McpToolResult<T>;
      },
    };

    const trace: Array<{
      sequence: number;
      tool_name: string;
      input: Record<string, unknown>;
      output?: unknown;
    }> = [];
    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_manage_component_dependency"],
      inputSchemaProperties: {
        service_id: { type: "string" },
        dep_service_id: { type: "string" },
      },
      exposedInputs: ["service_id", "dep_service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async (entry) => {
        trace.push(entry);
      },
    });

    // The MCP tool must NOT have been called.
    expect(calls).not.toContain("rainbond_manage_component_dependency");
    expect(result.stoppedBy).toBe("pending_approval");
    expect(result.pendingApproval?.toolName).toBe(
      "rainbond_manage_component_dependency"
    );
    expect(result.pendingApproval?.scope).toBe("component");
    expect(result.pendingApproval?.risk).toBe("medium");
    expect(result.pendingApproval?.description).toContain("svc-api");
    // The trace surfaces the pending_approval result so the runtime layer
    // can forward it as an event to the UI.
    const pendingTrace = trace.find(
      (t) =>
        t.output &&
        typeof t.output === "object" &&
        "pending_approval" in (t.output as Record<string, unknown>)
    );
    expect(pendingTrace).toBeDefined();
  });

  it("preserves explicit GitHub proxy repo_url before suspending build approvals", async () => {
    const explicitProxyUrl =
      "https://ghfast.top/https://github.com/duxianwei520/react.git";
    const malformedUrl = "https////github.com/duxianwei520/react.git";
    const calls: string[] = [];
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_build_component",
                arguments: JSON.stringify({
                  service_id: "gr2543a2",
                  build_info: {
                    repo_url: malformedUrl,
                    branch: "master",
                  },
                  is_deploy: true,
                }),
              },
            },
          ],
        },
      ],
    });
    const tool = {
      callTool: async <T>(name: string): Promise<McpToolResult<T>> => {
        calls.push(name);
        return { isError: false, structuredContent: {}, content: [] } as McpToolResult<T>;
      },
    };

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "deploy",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: `通过源码部署组件，源码地址 ${explicitProxyUrl}`,
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_build_component"],
      inputSchemaProperties: {
        service_id: { type: "string" },
        build_info: {
          type: "object",
          properties: {
            repo_url: { type: "string" },
            branch: { type: "string" },
          },
        },
        is_deploy: { type: "boolean" },
      },
      exposedInputs: ["service_id", "build_info", "is_deploy"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(calls).not.toContain("rainbond_build_component");
    expect(result.stoppedBy).toBe("pending_approval");
    expect(result.pendingApproval?.toolName).toBe("rainbond_build_component");
    expect(result.pendingApproval?.arguments).toMatchObject({
      build_info: expect.objectContaining({
        repo_url: explicitProxyUrl,
      }),
    });
    expect(
      (result.pendingApproval?.arguments.build_info as Record<string, unknown>)
        .repo_url
    ).not.toBe(malformedUrl);
  });

  it("resolves app display name before suspending app mutation approvals", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_delete_app",
                arguments: JSON.stringify({}),
              },
            },
          ],
        },
      ],
    });
    const tool = {
      callTool: async <T>(
        name: string,
        args: Record<string, unknown>
      ): Promise<McpToolResult<T>> => {
        calls.push({ name, args });
        if (name === "rainbond_get_app_detail") {
          return {
            isError: false,
            structuredContent: {
              group_name: "中文应用",
              app_id: 42,
            },
            content: [],
          } as McpToolResult<T>;
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    };

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_delete_app"],
      inputSchemaProperties: {},
      exposedInputs: [],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(calls).toEqual([
      {
        name: "rainbond_get_app_detail",
        args: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: 42,
        },
      },
    ]);
    expect(result.stoppedBy).toBe("pending_approval");
    expect(result.pendingApproval?.description).toBe(
      "删除应用 中文应用，该操作可能不可逆"
    );
    expect(result.pendingApproval?.arguments).toMatchObject({
      app_id: 42,
      group_name: "中文应用",
    });
  });

  it("stops at max_iterations budget", async () => {
    const llm = fakeLLMClient({
      responses: Array.from({ length: 5 }, (_, i) => ({
        tool_calls: [
          {
            id: `c${i}`,
            type: "function" as const,
            function: {
              name: "rainbond_get_component_summary",
              arguments: JSON.stringify({ service_id: `svc-${i}` }),
            },
          },
        ],
      })),
    });
    const tool = fakeToolClient({
      rainbond_get_component_summary: {
        isError: false,
        structuredContent: { status: "running" },
        content: [],
      },
    });

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 3,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(result.stoppedBy).toBe("budget");
    expect(result.iterations).toBe(3);
    expect(result.toolOutputs).toHaveLength(3);
    expect(result.lastSequence).toBe(106);
  });

  it("appends error entry and continues when tool throws", async () => {
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({ service_id: "svc-x" }),
              },
            },
          ],
        },
        {
          tool_calls: [
            {
              id: "c2",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "after-error" }),
              },
            },
          ],
        },
      ],
    });
    const tool = {
      callTool: async () => {
        throw new Error("mcp boom");
      },
    };

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(result.stoppedBy).toBe("after-error");
    expect(result.toolOutputs[0].output).toMatchObject({ error: expect.stringContaining("mcp boom") });
    expect(result.lastSequence).toBe(102);
  });

  it("rejects out-of-pool tool with error entry but continues", async () => {
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_evil_tool",
                arguments: "{}",
              },
            },
          ],
        },
        {
          tool_calls: [
            {
              id: "c2",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "after-reject" }),
              },
            },
          ],
        },
      ],
    });
    const tool = fakeToolClient({});

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(result.stoppedBy).toBe("after-reject");
    expect(result.toolOutputs[0].output).toMatchObject({ error: "tool_not_in_pool" });
  });

  it("returns a continuable duplicate_call error when the model repeats a prior signature", async () => {
    const sameCall = {
      id: "c",
      type: "function" as const,
      function: {
        name: "rainbond_get_component_summary",
        arguments: JSON.stringify({ service_id: "svc-x" }),
      },
    };
    const llm = fakeLLMClient({
      responses: [
        { tool_calls: [sameCall] },
        { tool_calls: [{ ...sameCall, id: "c2" }] },
        { tool_calls: [{ id: "c3", type: "function", function: { name: "stop_loop", arguments: JSON.stringify({ reason: "done" }) } }] },
      ],
    });
    const tool = fakeToolClient({
      rainbond_get_component_summary: {
        isError: false,
        structuredContent: { status: "running" },
        content: [],
      },
    });

    const result = await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(result.stoppedBy).toBe("done");
    const dupTrace = result.toolOutputs.find(
      (entry) =>
        entry.output &&
        typeof entry.output === "object" &&
        "error" in (entry.output as Record<string, unknown>) &&
        String((entry.output as Record<string, unknown>).error).includes("duplicate_call")
    );
    expect(dupTrace).toBeDefined();
  });

  it("resolves a component alias to canonical service_id before calling component tools", async () => {
    const canonicalServiceId = "33ba9a45daa544779d3aa13a86a7172a";
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const llm = fakeLLMClient({
      responses: [
        {
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({
                  service_id: "gr10c0cc",
                  inspection_mode: "summary",
                }),
              },
            },
          ],
        },
        {
          tool_calls: [
            {
              id: "c2",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "done" }),
              },
            },
          ],
        },
      ],
    });
    const tool = {
      callTool: async <T>(
        name: string,
        args: Record<string, unknown>
      ): Promise<McpToolResult<T>> => {
        calls.push({ name, args });
        if (name === "rainbond_query_components") {
          return {
            isError: false,
            structuredContent: {
              items: [
                {
                  service_id: canonicalServiceId,
                  service_alias: "gr10c0cc",
                },
              ],
            },
            content: [],
          } as McpToolResult<T>;
        }
        if (name === "rainbond_get_component_summary") {
          return {
            isError: false,
            structuredContent: { service: { service_id: args.service_id } },
            content: [],
          } as McpToolResult<T>;
        }
        throw new Error(`Unexpected tool ${name}`);
      },
    };

    await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: {
        team_name: "jabrm8l6",
        region_name: "rainbond",
        app_id: 187,
        enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
      },
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(calls).toEqual([
      {
        name: "rainbond_query_components",
        args: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          app_id: 187,
          query: "gr10c0cc",
          page: 1,
          page_size: 20,
        },
      },
      {
        name: "rainbond_get_component_summary",
        args: expect.objectContaining({
          service_id: canonicalServiceId,
          inspection_mode: "summary",
        }),
      },
    ]);
  });

  it("round-trips reasoning_content and the original tool_call.id back to the LLM in the next iteration", async () => {
    // Repro for "400 The reasoning_content in the thinking mode must be passed
    // back to the API" returned by DeepSeek thinking-mode models. The history
    // must replay the exact assistant turn (including reasoning_content) and
    // the tool message must reference the same tool_call.id the model emitted.
    const observedCalls: Array<{ iteration: number; messages: unknown[] }> = [];
    const llm = fakeLLMClient({
      onCall: (entry) => {
        observedCalls.push(entry);
      },
      responses: [
        {
          content: null,
          reasoning_content: "first reasoning trace from DeepSeek",
          tool_calls: [
            {
              id: "real-tc-1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({ service_id: "svc-x" }),
              },
            },
          ],
        },
        {
          content: null,
          reasoning_content: "second reasoning trace",
          tool_calls: [
            {
              id: "real-tc-2",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "done" }),
              },
            },
          ],
        },
      ],
    });
    const tool = fakeToolClient({
      rainbond_get_component_summary: {
        isError: false,
        structuredContent: { status: "running" },
        content: [],
      },
    });

    await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    expect(observedCalls).toHaveLength(2);
    const secondMessages = observedCalls[1].messages as Array<{
      role: string;
      content?: unknown;
      reasoning_content?: unknown;
      tool_call_id?: string;
      tool_calls?: Array<{ id?: string }>;
    }>;
    const replayedAssistant = secondMessages.find(
      (m) => m.role === "assistant" && Array.isArray(m.tool_calls)
    );
    expect(replayedAssistant).toBeDefined();
    expect(replayedAssistant?.reasoning_content).toBe(
      "first reasoning trace from DeepSeek"
    );
    expect(replayedAssistant?.tool_calls?.[0]?.id).toBe("real-tc-1");
    const replayedTool = secondMessages.find((m) => m.role === "tool");
    expect(replayedTool?.tool_call_id).toBe("real-tc-1");
  });

  it("replays only the tool_call that has a matching tool result when a model emits multiple tool calls", async () => {
    const observedCalls: Array<{ iteration: number; messages: unknown[] }> = [];
    const llm = fakeLLMClient({
      onCall: (entry) => {
        observedCalls.push(entry);
      },
      responses: [
        {
          content: null,
          reasoning_content: "choose the first available tool",
          tool_calls: [
            {
              id: "real-tc-1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({ service_id: "svc-x" }),
              },
            },
            {
              id: "real-tc-2",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({ service_id: "svc-y" }),
              },
            },
          ],
        },
        {
          content: null,
          tool_calls: [
            {
              id: "real-tc-3",
              type: "function",
              function: {
                name: "stop_loop",
                arguments: JSON.stringify({ reason: "done" }),
              },
            },
          ],
        },
      ],
    });
    const tool = fakeToolClient({
      rainbond_get_component_summary: {
        isError: false,
        structuredContent: { status: "running" },
        content: [],
      },
    });

    await runLoop({
      llmClient: llm,
      toolClient: tool,
      stageId: "investigate",
      skillId: "test",
      skillName: "Test",
      narrative: "n",
      userMessage: "u",
      skillInput: {},
      executionContext: baseCtx,
      pool: ["rainbond_get_component_summary"],
      inputSchemaProperties: { service_id: { type: "string" } },
      exposedInputs: ["service_id"],
      maxIterations: 4,
      sequenceStart: 100,
      publishToolTrace: async () => {},
    });

    const secondMessages = observedCalls[1].messages as Array<{
      role: string;
      reasoning_content?: unknown;
      tool_call_id?: string;
      tool_calls?: Array<{ id?: string }>;
    }>;
    const replayedAssistant = secondMessages.find(
      (m) => m.role === "assistant" && Array.isArray(m.tool_calls)
    );
    expect(replayedAssistant?.reasoning_content).toBe(
      "choose the first available tool"
    );
    expect(replayedAssistant?.tool_calls).toHaveLength(1);
    expect(replayedAssistant?.tool_calls?.[0]?.id).toBe("real-tc-1");
    const replayedTool = secondMessages.find((m) => m.role === "tool");
    expect(replayedTool?.tool_call_id).toBe("real-tc-1");
  });
});
