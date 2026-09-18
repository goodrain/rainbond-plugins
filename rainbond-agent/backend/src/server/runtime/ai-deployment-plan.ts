import { createHash } from "node:crypto";
import type { ChatMessage, ToolDefinition } from "../../llm/types.js";
import type { McpToolDefinition } from "../integrations/rainbond-mcp/types.js";
import { validateToolInput } from "../integrations/rainbond-mcp/tool-input-validator.js";

export const AI_SKILL = "rainbond-ai-assistant";
export const AI_PLAN_TOOL = "prepare_ai_engine_deployment";
export const AI_CREATE_TOOL = "rainbond_create_ai_engine_instance";
const textSchema = { type: "string", minLength: 1, maxLength: 4000 };
const planSchema = {
  type: "object" as const,
  additionalProperties: false,
  properties: {
    deployment_arguments: { type: "object" },
    // Legacy scalar input remains valid for existing clients.
    user_requirement: textSchema,
    user_requirements: {
      type: "array",
      items: textSchema,
      minItems: 1,
      maxItems: 12,
    },
    monitoring_preference: {
      type: "object",
      additionalProperties: false,
      properties: {
        mode: { type: "string", enum: ["continuous", "deferred"] },
        user_quote: textSchema,
      },
      required: ["mode", "user_quote"],
    },
    scenario: textSchema,
    parameter_reasoning: textSchema,
    defaults_reasoning: textSchema,
    missing_evidence: { type: "array", items: textSchema, maxItems: 0 },
  },
  oneOf: [
    { required: ["user_requirement"] },
    { required: ["user_requirements"] },
  ],
  required: [
    "deployment_arguments",
    "scenario",
    "parameter_reasoning",
    "defaults_reasoning",
    "missing_evidence",
  ],
};

export function aiDeploymentPlanToolDefinition(): ToolDefinition {
  return {
    type: "function",
    function: {
      name: AI_PLAN_TOOL,
      description:
        "Before creating an AI instance, record the scenario-driven startup_safety plan. This is an internal read-only planning tool, not platform preflight or approval. First load rainbond-ai-assistant and its deployment/parameter guides and read capabilities, capacity and the exact team model. Ask what the model is for if the user has not described a purpose; an explicit trial run is a valid purpose. Use user_requirements to quote separate user messages verbatim (one quote per array item, never concatenate messages). Legacy user_requirement accepts a single quote. monitoring_preference records the user’s continuous/deferred monitoring choice plus its verbatim user_quote; do not treat deployment approval as a monitoring choice. If not yet known, this tool records a pending plan and instructs you to ask before creating. Explain resource, context, concurrency, KV and allocation choices in parameter_reasoning; explain verified defaults in defaults_reasoning. Stop while critical evidence is missing. deployment_arguments must be the complete exact create-tool arguments. Recording a plan does not prove capacity or runtime success. Present the proposed scenario and configuration concisely before requesting creation.",
      parameters: planSchema,
    },
  };
}

function failure(code: string, message: string) {
  return {
    isError: true as const,
    error: { code, message },
    instruction:
      "先完成场景理解和参数决策，再调用 prepare_ai_engine_deployment；不要猜测模型标识、物理显存余量或默认参数，也不要以试创建替代检查。",
  };
}
function object(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}
function parse(value: string | null): Record<string, any> {
  try {
    return object(JSON.parse(value || "{}"));
  } catch {
    return {};
  }
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ":" + stable(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
function fingerprint(args: unknown): string {
  return createHash("sha256").update(stable(args)).digest("hex");
}
function completedCalls(messages: ChatMessage[]) {
  const calls = new Map<string, { name: string; args: Record<string, any> }>();
  const results: Array<{
    id: string;
    name: string;
    args: Record<string, any>;
    result: Record<string, any>;
    content: string;
    index: number;
  }> = [];
  messages.forEach((message, index) => {
    if (message.role === "assistant")
      for (const call of message.tool_calls || []) {
        calls.set(call.id, {
          name: call.function.name,
          args: parse(call.function.arguments),
        });
      }
    const call =
      message.role === "tool" && message.tool_call_id
        ? calls.get(message.tool_call_id)
        : undefined;
    if (call)
      results.push({
        id: message.tool_call_id!,
        ...call,
        result: parse(message.content),
        content: message.content || "",
        index,
      });
  });
  return results;
}

/** Evidence is reconstructed from actual tool replies, so it survives approval continuations.
 * This enforces provenance and argument consistency, not the semantic correctness of an LLM's estimate.
 */
export function prepareAiDeployment(
  input: unknown,
  messages: ChatMessage[],
  activeSkills: string[],
  createTool?: McpToolDefinition
) {
  const invalid = validateToolInput(
    { name: AI_PLAN_TOOL, inputSchema: planSchema },
    input
  );
  if (invalid) return invalid;
  if (!activeSkills.includes(AI_SKILL))
    return failure("ai_skill_required", "必须先加载 rainbond-ai-assistant。");
  if (!createTool?.inputSchema)
    return failure("ai_create_unavailable", "当前会话未提供实例创建工具契约。");
  const plan = object(input);
  const args = object(plan.deployment_arguments);
  const invalidArgs = validateToolInput(createTool, args);
  if (invalidArgs) return invalidArgs;
  if (
    ![
      "team_name",
      "region_name",
      "model_key",
      "instance_name",
      "compute_mode",
    ].every((key) => typeof args[key] === "string" && args[key].trim())
  ) {
    return failure(
      "ai_plan_arguments_required",
      "方案必须包含工作空间、集群、模型、实例名称及计算方式。"
    );
  }
  const quotes: string[] = plan.user_requirements || [plan.user_requirement];
  const hasUserQuote = (quote: string) =>
    quote.trim().length > 0 &&
    messages.some((m) => m.role === "user" && m.content?.includes(quote));
  const invalidQuoteIndex = quotes.findIndex((quote) => !hasUserQuote(quote));
  if (invalidQuoteIndex >= 0) {
    return failure(
      "ai_user_requirement_required",
      `需求引用第 ${
        invalidQuoteIndex + 1
      } 项不对应真实用户消息。请逐条引用，不要拼接多条原话；用途已知时不要重新询问。`
    );
  }
  const calls = completedCalls(messages);
  const previousPlan = calls
    .filter(
      (c) =>
        c.name === AI_PLAN_TOOL &&
        c.result.isError === false &&
        c.result.plan_recorded === true &&
        ["team_name", "region_name", "model_key", "instance_name"].every(
          (key) => c.args.deployment_arguments?.[key] === args[key]
        )
    )
    .slice(-1)[0];
  const monitoring =
    plan.monitoring_preference || previousPlan?.result.monitoring_preference;

  if (
    plan.monitoring_preference &&
    !hasUserQuote(plan.monitoring_preference.user_quote)
  ) {
    return failure(
      "ai_monitoring_preference_required",
      "监测偏好必须引用用户已有的选择，不能用审批或自行假设的默认值替代。"
    );
  }
  const modules = [
    "references/instance-deployment.md",
    "references/parameter-decision-guide.md",
  ];
  if (args.compute_mode === "cpu") modules.push("references/cpu-deployment.md");
  if (args.compute_mode === "gpu")
    modules.push("references/gpu-provider-and-capacity.md");
  if (Array.isArray(args.extra_argv) && args.extra_argv.length)
    modules.push("references/advanced-vllm-arguments.md");
  for (const modulePath of modules) {
    if (
      !calls.some(
        (c) =>
          c.name === "read_skill_module" &&
          c.args.skill_id === AI_SKILL &&
          c.args.module_path === modulePath &&
          c.result.isError !== true &&
          c.content.length > 0 &&
          !/^(Module .* was not found|No on-demand modules|Skill .* not allowed)/.test(
            c.content
          )
      )
    ) {
      return failure(
        "ai_deployment_module_required",
        `先读取 ${AI_SKILL}/${modulePath}。`
      );
    }
  }
  const evidence: string[] = [];
  for (const name of [
    "rainbond_get_ai_engine_capabilities",
    "rainbond_get_ai_engine_resource_capacity",
    "rainbond_get_ai_engine_team_model",
  ]) {
    const call = calls
      .filter(
        (c) =>
          c.name === name &&
          c.args.team_name === args.team_name &&
          c.args.region_name === args.region_name &&
          (name !== "rainbond_get_ai_engine_team_model" ||
            c.args.model_key === args.model_key)
      )
      .slice(-1)[0];
    if (
      !call ||
      call.result.isError !== false ||
      !call.result.structuredContent ||
      call.result.structuredContent.unavailable === true
    ) {
      return failure(
        "ai_deployment_evidence_required",
        `先成功查询同一工作空间和集群的 ${name}，查询参数必须显式包含 team_name、region_name；模型详情还需匹配 model_key。`
      );
    }
    if (name === "rainbond_get_ai_engine_team_model") {
      const model = object(call.result.structuredContent);
      if (
        model.status !== "ready" ||
        (model.source_type === "modelscope" &&
          (model.registry_check_status !== "verified" ||
            model.metadata_consistency_status !== "verified"))
      ) {
        return failure(
          "ai_team_model_not_ready",
          "目标团队模型尚未 ready/verified，不能记录可创建方案。"
        );
      }
    }
    evidence.push(call.id);
  }
  return {
    isError: false as const,
    plan_recorded: true,
    arguments_sha256: fingerprint(args),
    evidence_call_ids: evidence,
    scenario: plan.scenario,
    user_requirements: quotes,
    monitoring_preference: monitoring || null,
    monitoring_required: !monitoring,
    next_action: monitoring
      ? "request_creation_approval"
      : "ask_monitoring_preference",
    instruction: monitoring
      ? "方案和监测偏好已记录；简述方案后进入创建审批，不重复询问已知偏好。记录不替代审批或部署后验证。"
      : "方案已记录，但尚不能创建。先向用户询问持续监测或受理后结束，收到回答后补录 monitoring_preference，再进入创建审批；不要现在调用创建工具。",
  };
}

export function enforceAiDeploymentPlan(
  messages: ChatMessage[],
  args: Record<string, unknown>
) {
  const calls = completedCalls(messages);
  const lastPlan = calls
    .filter(
      (c) =>
        c.name === AI_PLAN_TOOL &&
        c.result.isError === false &&
        c.result.plan_recorded === true
    )
    .slice(-1)[0];
  const lastUserIndex = messages.map((m) => m.role).lastIndexOf("user");
  if (
    !lastPlan ||
    lastPlan.index < lastUserIndex ||
    lastPlan.result.arguments_sha256 !== fingerprint(args)
  ) {
    return failure(
      "ai_deployment_plan_required",
      "创建参数没有对应的部署方案，或参数已变化。必须先记录与此次创建完全一致的方案。"
    );
  }
  if (
    !lastPlan.result.monitoring_preference ||
    !["continuous", "deferred"].includes(
      lastPlan.result.monitoring_preference.mode
    )
  ) {
    return failure(
      "ai_monitoring_preference_required",
      "尚未记录用户的监测选择，不能请求创建审批。先补齐监测偏好再创建。"
    );
  }
  // Any earlier create for the same team/model must be resolved before another write.
  const localErrors = new Set([
    "ai_deployment_plan_required",
    "ai_monitoring_preference_required",
    "ai_deployment_already_attempted",
    "invalid_tool_arguments_schema",
    "tool_schema_unavailable",
  ]);
  const earlierCreate = calls.find(
    (c) =>
      c.name === AI_CREATE_TOOL &&
      c.index > lastUserIndex &&
      !localErrors.has(c.result.error?.code) &&
      !c.result.gated_tool &&
      (Object.prototype.hasOwnProperty.call(c.result, "structuredContent") ||
        typeof c.result.error === "string") &&
      c.args.team_name === args.team_name &&
      c.args.region_name === args.region_name &&
      c.args.model_key === args.model_key
  );
  if (earlierCreate) {
    return failure(
      "ai_deployment_already_attempted",
      "同一会话已尝试创建此模型。先查询实例和部署状态并报告已有结果；不要通过改名或改写参数反复创建。需要另建实例时由用户明确提出。"
    );
  }
  return null;
}
