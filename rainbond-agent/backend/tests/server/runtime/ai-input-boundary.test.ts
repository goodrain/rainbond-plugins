// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";
const name = "rainbond_create_ai_engine_instance";
const tool = {
  name,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["team_name", "region_name", "model_key"],
    properties: {
      team_name: { type: "string" },
      region_name: { type: "string" },
      model_key: { type: "string" },
      resources: { type: "object" },
    },
  },
};
describe("AI input boundary before approval", () => {
  it.each([
    [{ arguments: '{"model_key":"m"}' }, "invalid_tool_arguments_schema"],
    [{ model_key: "m", resources: "bad" }, "invalid_tool_arguments_schema"],
    [{ model_key: "m" }, "ai_deployment_plan_required"],
  ])(
    "rejects invalid or unplanned arguments without platform writes",
    async (args, code) => {
      const callTool = vi.fn();
      const requestApproval = vi.fn();
      const executor: any = new ServerLlmExecutor({
        broker: { replay: vi.fn(async () => []) },
        eventPublisher: { publish: vi.fn() },
        requestApproval,
      } as any);
      const call = {
        id: "create",
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      };
      const result = await executor.handleRunLoopToolCall({
        executeParams: {
          actor: { tenantId: "default", userId: "u" },
          sessionId: "s",
          runId: "r",
          message: "部署",
          sessionContext: { team_name: "default", region_name: "rainbond" },
        },
        loopParams: {
          state: { messages: [], completedMutationTargets: [] },
          iteration: 1,
          response: { content: null, finish_reason: "tool_calls" },
          toolCalls: [call],
          toolIndex: 0,
          toolCall: call,
        },
        mcpToolContext: {
          client: { callTool },
          readOnlyDefinitions: [],
          mutableDefinitions: [tool],
          byName: new Map([[name, tool]]),
        },
        toolResultCache: new Map(),
        pollingGuardState: { targets: new Map() },
      });
      expect(result.type).toBe("tool_output");
      expect(JSON.parse(result.content).error.code).toBe(code);
      expect(callTool).not.toHaveBeenCalled();
      expect(requestApproval).not.toHaveBeenCalled();
    }
  );
});

it("passes exact planned arguments to an approval without creating the instance", async () => {
  const { prepareAiDeployment, AI_PLAN_TOOL, AI_SKILL } = await import(
    "../../../src/server/runtime/ai-deployment-plan"
  );
  const args = {
    team_name: "default",
    region_name: "rainbond",
    model_key: "modelscope:Qwen/Qwen3-1.7B",
    instance_name: "qwen",
    compute_mode: "gpu",
    resources: { gpu_count: 1 },
    dynamic_params: { max_model_len: 2048 },
  };
  const definition = {
    name,
    inputSchema: {
      type: "object",
      required: Object.keys(args),
      properties: Object.fromEntries(
        Object.entries(args).map(([key, value]) => [
          key,
          { type: typeof value },
        ])
      ),
    },
  };
  const messages: any[] = [
    { role: "user", content: "用于知识库问答，先试运行；受理后结束" },
  ];
  function append(name: string, input: any, output: any) {
    const id = "call-" + messages.length;
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(input) },
        },
      ],
    });
    messages.push({
      role: "tool",
      name,
      tool_call_id: id,
      content: JSON.stringify(output),
    });
  }
  for (const module of [
    "instance-deployment",
    "parameter-decision-guide",
    "gpu-provider-and-capacity",
  ]) {
    append(
      "read_skill_module",
      { skill_id: AI_SKILL, module_path: "references/" + module + ".md" },
      { isError: false, content: "guide" }
    );
  }
  for (const query of ["capabilities", "resource_capacity", "team_model"]) {
    append("rainbond_get_ai_engine_" + query, args, {
      isError: false,
      structuredContent:
        query === "team_model"
          ? {
              status: "ready",
              source_type: "modelscope",
              registry_check_status: "verified",
              metadata_consistency_status: "verified",
            }
          : { available: true },
    });
  }
  const plan = {
    deployment_arguments: args,
    user_requirement: "用于知识库问答，先试运行",
    scenario: "知识库试运行",
    parameter_reasoning: "按上下文和 KV 余量规划资源",
    defaults_reasoning: "其余使用已核实默认值",
    missing_evidence: [],
    monitoring_preference: { mode: "deferred", user_quote: "受理后结束" },
  };
  const recorded = prepareAiDeployment(plan, messages, [AI_SKILL], definition);
  expect(recorded.isError).toBe(false);
  append(AI_PLAN_TOOL, plan, recorded);
  const callTool = vi.fn();
  const executor: any = new ServerLlmExecutor({
    broker: { replay: vi.fn(async () => []) },
    eventPublisher: { publish: vi.fn() },
  } as any);
  const call = {
    id: "create",
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
  const result = await executor.handleRunLoopToolCall({
    executeParams: {
      actor: { tenantId: "default", userId: "u" },
      sessionId: "s",
      runId: "r",
      message: "部署",
      sessionContext: {},
    },
    loopParams: {
      state: {
        messages,
        completedMutationTargets: [],
        failedDestructiveTargets: [],
      },
      iteration: 1,
      response: { content: null, finish_reason: "tool_calls" },
      toolCalls: [call],
      toolIndex: 0,
      toolCall: call,
    },
    mcpToolContext: {
      client: { callTool },
      readOnlyDefinitions: [],
      mutableDefinitions: [definition],
      byName: new Map([[name, definition]]),
    },
    toolResultCache: new Map(),
    pollingGuardState: { targets: new Map() },
  });
  expect(result.type).toBe("interruption");
  expect(result.pendingApproval.arguments).toEqual(args);
  expect(result.pendingApproval.description).toContain("qwen");
  expect(callTool).not.toHaveBeenCalled();
});
