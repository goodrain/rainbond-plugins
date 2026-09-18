import { describe, expect, it } from "vitest";
import {
  prepareAiDeployment,
  enforceAiDeploymentPlan,
  AI_PLAN_TOOL,
  AI_SKILL,
} from "./ai-deployment-plan.js";
import type { ChatMessage } from "../../llm/types.js";
const args = {
  team_name: "default",
  region_name: "rainbond",
  model_key: "modelscope:Qwen/Qwen3-1.7B",
  instance_name: "qwen",
  compute_mode: "gpu",
  resources: { gpu_count: 1 },
  dynamic_params: { max_model_len: 2048 },
};
const tool = {
  name: "rainbond_create_ai_engine_instance",
  inputSchema: { type: "object" },
};
function evidence(): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: "user", content: "用于内部知识库问答，先试运行" },
    { role: "user", content: "受理后结束，待下次唤醒再查询" },
  ];
  const reads = [
    [
      "read_skill_module",
      { skill_id: AI_SKILL, module_path: "references/instance-deployment.md" },
      "deployment instructions",
    ],
    [
      "read_skill_module",
      {
        skill_id: AI_SKILL,
        module_path: "references/parameter-decision-guide.md",
      },
      "parameter instructions",
    ],
    [
      "read_skill_module",
      {
        skill_id: AI_SKILL,
        module_path: "references/gpu-provider-and-capacity.md",
      },
      "gpu instructions",
    ],
    ["rainbond_get_ai_engine_capabilities", args, { available: true }],
    [
      "rainbond_get_ai_engine_resource_capacity",
      args,
      { gpu: { available: 1 } },
    ],
    [
      "rainbond_get_ai_engine_team_model",
      args,
      {
        model_key: args.model_key,
        status: "ready",
        registry_check_status: "verified",
      },
    ],
  ] as const;
  for (const [index, [name, input, output]] of reads.entries()) {
    const id = "read-" + index;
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
      content:
        typeof output === "string"
          ? output
          : JSON.stringify({ isError: false, structuredContent: output }),
    });
  }
  return messages;
}
const plan = {
  deployment_arguments: args,
  user_requirement: "用于内部知识库问答，先试运行",
  scenario: "知识库问答试运行",
  parameter_reasoning:
    "根据短文本输入选择上下文，并结合平台分配容量核对资源与 KV 余量。",
  defaults_reasoning: "其余参数继承已核对的运行时默认。",
  missing_evidence: [],
  monitoring_preference: {
    mode: "deferred",
    user_quote: "受理后结束，待下次唤醒再查询",
  },
};
describe("AI deployment plan", () => {
  it("blocks create without a recorded plan", () => {
    expect(enforceAiDeploymentPlan(evidence(), args)?.error.code).toBe(
      "ai_deployment_plan_required"
    );
  });
  it("requires skill and stage evidence before recording a plan", () => {
    expect(prepareAiDeployment(plan, [], [], tool).isError).toBe(true);
    expect(prepareAiDeployment(plan, [], [AI_SKILL], tool).isError).toBe(true);
  });
  it("rejects unresolved evidence and invented user requirements", () => {
    expect(
      prepareAiDeployment(
        { ...plan, missing_evidence: ["allocation unknown"] },
        evidence(),
        [AI_SKILL],
        tool
      ).isError
    ).toBe(true);
    expect(
      prepareAiDeployment(
        { ...plan, user_requirement: "高并发生产" },
        evidence(),
        [AI_SKILL],
        tool
      ).isError
    ).toBe(true);
  });
  it("binds the plan to exact arguments across continuation history", () => {
    const messages = evidence();
    const result = prepareAiDeployment(plan, messages, [AI_SKILL], tool);
    expect(result.isError).toBe(false);
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "plan",
          type: "function",
          function: { name: AI_PLAN_TOOL, arguments: JSON.stringify(plan) },
        },
      ],
    });
    messages.push({
      role: "tool",
      name: AI_PLAN_TOOL,
      tool_call_id: "plan",
      content: JSON.stringify(result),
    });
    expect(enforceAiDeploymentPlan(structuredClone(messages), args)).toBeNull();
    expect(
      enforceAiDeploymentPlan(messages, { ...args, model_key: "other" })
        ?.isError
    ).toBe(true);
  });
  it("does not reuse evidence from another model", () => {
    expect(
      prepareAiDeployment(
        { ...plan, deployment_arguments: { ...args, model_key: "other" } },
        evidence(),
        [AI_SKILL],
        tool
      ).isError
    ).toBe(true);
  });
});

it("rejects failed evidence, unreadable modules and models that are not ready", () => {
  for (const name of [
    "rainbond_get_ai_engine_capabilities",
    "read_skill_module",
    "rainbond_get_ai_engine_team_model",
  ]) {
    const messages = evidence();
    const result = messages.find((m) => m.role === "tool" && m.name === name)!;
    result.content = JSON.stringify({
      isError: true,
      structuredContent: { unavailable: true },
    });
    expect(prepareAiDeployment(plan, messages, [AI_SKILL], tool).isError).toBe(
      true
    );
  }
  const messages = evidence();
  messages.find(
    (m) => m.role === "tool" && m.name === "rainbond_get_ai_engine_team_model"
  )!.content = JSON.stringify({
    isError: false,
    structuredContent: { status: "downloading" },
  });
  expect(prepareAiDeployment(plan, messages, [AI_SKILL], tool).isError).toBe(
    true
  );
});

it("requires CPU and advanced parameter guides when appropriate", () => {
  expect(
    prepareAiDeployment(
      { ...plan, deployment_arguments: { ...args, compute_mode: "cpu" } },
      evidence(),
      [AI_SKILL],
      tool
    ).isError
  ).toBe(true);
  expect(
    prepareAiDeployment(
      {
        ...plan,
        deployment_arguments: { ...args, extra_argv: ["--enforce-eager"] },
      },
      evidence(),
      [AI_SKILL],
      tool
    ).isError
  ).toBe(true);
  expect(prepareAiDeployment(plan, evidence(), [AI_SKILL]).isError).toBe(true);
});

it("blocks repeated platform attempts but permits recovery from a local planning rejection", () => {
  const messages = evidence();
  const result = prepareAiDeployment(plan, messages, [AI_SKILL], tool);
  messages.push({
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "plan",
        type: "function",
        function: { name: AI_PLAN_TOOL, arguments: JSON.stringify(plan) },
      },
    ],
  });
  messages.push({
    role: "tool",
    name: AI_PLAN_TOOL,
    tool_call_id: "plan",
    content: JSON.stringify(result),
  });
  messages.push({
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "create",
        type: "function",
        function: { name: tool.name, arguments: JSON.stringify(args) },
      },
    ],
  });
  const rejected: ChatMessage = {
    role: "tool",
    name: tool.name,
    tool_call_id: "create",
    content: JSON.stringify({
      isError: true,
      error: { code: "ai_deployment_plan_required" },
    }),
  };
  messages.push(rejected);
  expect(enforceAiDeploymentPlan(messages, args)).toBeNull();
  rejected.content = JSON.stringify({
    isError: true,
    structuredContent: { error: "invalid model_key" },
  });
  expect(enforceAiDeploymentPlan(messages, args)?.error.code).toBe(
    "ai_deployment_already_attempted"
  );
  rejected.content = JSON.stringify({
    isError: true,
    error: "request timed out",
  });
  expect(enforceAiDeploymentPlan(messages, args)?.error.code).toBe(
    "ai_deployment_already_attempted"
  );
  messages.push({ role: "user", content: "改成另一个用途" });
  expect(enforceAiDeploymentPlan(messages, args)?.error.code).toBe(
    "ai_deployment_plan_required"
  );
});

it("accepts separate verbatim references from several user messages", () => {
  const messages = evidence();
  messages.push({ role: "user", content: "仍然新建一个 Qwen3-4B 实例" });
  const { user_requirement, ...base } = plan;
  const result = prepareAiDeployment(
    {
      ...base,
      user_requirements: [user_requirement, "仍然新建一个 Qwen3-4B 实例"],
    },
    messages,
    [AI_SKILL],
    tool
  );
  expect(result.isError).toBe(false);
});

it("rejects a fabricated quote among multiple references", () => {
  const { user_requirement, ...base } = plan;
  expect(
    prepareAiDeployment(
      { ...base, user_requirements: [user_requirement, "并发必须达到1000"] },
      evidence(),
      [AI_SKILL],
      tool
    ).isError
  ).toBe(true);
});

it("records the plan but blocks approval until a monitoring choice is evidenced", () => {
  const messages = evidence();
  const { monitoring_preference, ...withoutMonitoring } =
    plan as typeof plan & { monitoring_preference?: unknown };
  const result = prepareAiDeployment(
    withoutMonitoring,
    messages,
    [AI_SKILL],
    tool
  );
  expect(result).toMatchObject({
    isError: false,
    plan_recorded: true,
    monitoring_required: true,
    next_action: "ask_monitoring_preference",
  });
  messages.push({
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "plan",
        type: "function",
        function: {
          name: AI_PLAN_TOOL,
          arguments: JSON.stringify(withoutMonitoring),
        },
      },
    ],
  });
  messages.push({
    role: "tool",
    name: AI_PLAN_TOOL,
    tool_call_id: "plan",
    content: JSON.stringify(result),
  });
  expect(enforceAiDeploymentPlan(messages, args)?.error.code).toBe(
    "ai_monitoring_preference_required"
  );
});

it("reuses an evidenced monitoring choice only for the same instance", () => {
  const messages = evidence();
  const first = prepareAiDeployment(plan, messages, [AI_SKILL], tool);
  messages.push({
    role: "assistant",
    content: null,
    tool_calls: [
      {
        id: "first-plan",
        type: "function",
        function: { name: AI_PLAN_TOOL, arguments: JSON.stringify(plan) },
      },
    ],
  });
  messages.push({
    role: "tool",
    name: AI_PLAN_TOOL,
    tool_call_id: "first-plan",
    content: JSON.stringify(first),
  });
  const { monitoring_preference, ...withoutMonitoring } = plan;
  expect(
    prepareAiDeployment(withoutMonitoring, messages, [AI_SKILL], tool)
  ).toMatchObject({ monitoring_required: false, monitoring_preference });
  expect(
    prepareAiDeployment(
      {
        ...withoutMonitoring,
        deployment_arguments: { ...args, instance_name: "another" },
      },
      messages,
      [AI_SKILL],
      tool
    )
  ).toMatchObject({ monitoring_required: true });
});

it("does not accept an assistant statement as a user monitoring preference", () => {
  const messages = evidence();
  messages.push({ role: "assistant", content: "持续监测直到完成" });
  expect(
    prepareAiDeployment(
      {
        ...plan,
        monitoring_preference: {
          mode: "continuous",
          user_quote: "持续监测直到完成",
        },
      },
      messages,
      [AI_SKILL],
      tool
    ).isError
  ).toBe(true);
});
