import type { ChatMessage } from "../../llm/types.js";
import type {
  McpToolDefinition,
  McpToolResult,
} from "../integrations/rainbond-mcp/types.js";
import type { ApprovalScope, RiskLevel } from "../../shared/types.js";
import type { ToolCallTraceEntry } from "./compiled-types.js";
import {
  evaluateLoopMcpApproval,
  type LoopMcpApprovalDecision,
} from "./loop-approval-gate.js";
import { getMutableToolPolicy } from "../integrations/rainbond-mcp/mutable-tool-policy.js";
import { preserveExplicitSourceGitUrl } from "../runtime/source-git-url-guard.js";
import { normalizeRainbondMcpToolInput } from "../integrations/rainbond-mcp/tool-input-normalizers.js";
import type { McpToolRegistry } from "./mcp-tool-registry.js";
import { logWorkflowDebug } from "./workflow-debug.js";

export interface ResolveToolPoolInput {
  stageToolPool: string[] | undefined;
  preferredTools: string[];
}

export function resolveToolPool(input: ResolveToolPoolInput): string[] {
  if (input.stageToolPool && input.stageToolPool.length > 0) {
    return [...input.stageToolPool];
  }
  // Mutating tools are intentionally exposed to the loop. Approval gating for
  // mutations belongs at the runtime tool-call boundary (see
  // server-llm-executor.ts:evaluateSkillApproval), not at static pool
  // construction. Loops without that hook today will execute mutations
  // unapproved — wire approval suspension before relying on this in prod.
  return [...input.preferredTools];
}

const TENANT_CONTEXT_ARGS: ReadonlySet<string> = new Set([
  "team_name",
  "region_name",
  "app_id",
  "enterprise_id",
]);

export interface ToolFunctionSchema {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export interface BuildToolFunctionSchemasInput {
  tools: string[];
  inputSchemaProperties: Record<string, Record<string, unknown>>;
  exposedInputs: string[];
  /**
   * Optional MCP tool metadata. When a tool name is found here, its real
   * description and inputSchema are forwarded to the LLM (with tenant-context
   * fields stripped). Tools missing from the registry — including the
   * built-in `stop_loop` and any future SKILL-defined tools — fall back to
   * the legacy SKILL.md-driven schema constructed from inputSchemaProperties
   * × exposedInputs.
   */
  mcpToolRegistry?: McpToolRegistry;
}

function stripTenantFromMcpSchema(
  inputSchema: Record<string, unknown> | undefined
): { properties: Record<string, unknown>; required?: string[] } {
  if (!inputSchema || typeof inputSchema !== "object") {
    return { properties: {} };
  }
  const properties: Record<string, unknown> = {};
  const rawProps = (inputSchema.properties ?? {}) as Record<string, unknown>;
  for (const [key, schema] of Object.entries(rawProps)) {
    if (TENANT_CONTEXT_ARGS.has(key)) continue;
    properties[key] = schema;
  }
  const rawRequired = inputSchema.required;
  if (Array.isArray(rawRequired)) {
    const required = rawRequired.filter(
      (name): name is string =>
        typeof name === "string" && !TENANT_CONTEXT_ARGS.has(name)
    );
    if (required.length > 0) {
      return { properties, required };
    }
  }
  return { properties };
}

function buildSchemaFromMcpDefinition(
  definition: McpToolDefinition
): ToolFunctionSchema {
  const { properties, required } = stripTenantFromMcpSchema(
    definition.inputSchema
  );
  return {
    type: "function",
    function: {
      name: definition.name,
      ...(definition.description ? { description: definition.description } : {}),
      parameters: {
        type: "object",
        properties,
        ...(required ? { required } : {}),
      },
    },
  };
}

function buildSchemaFromSkillInput(
  toolName: string,
  inputSchemaProperties: Record<string, Record<string, unknown>>,
  exposedSet: Set<string>
): ToolFunctionSchema {
  const properties: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(inputSchemaProperties)) {
    if (TENANT_CONTEXT_ARGS.has(key)) continue;
    if (!exposedSet.has(key)) continue;
    properties[key] = schema;
  }
  return {
    type: "function",
    function: {
      name: toolName,
      parameters: {
        type: "object",
        properties,
      },
    },
  };
}

/**
 * Builds OpenAI function-calling schemas for the loop LLM.
 *
 * For each tool in the pool, prefer the live MCP definition (full
 * description + per-tool inputSchema with required fields) when available —
 * this gives the LLM the same fidelity Codex/Claude Code agents see.
 * Tools not registered with MCP fall back to the legacy SKILL.md schema
 * built from a shared input_schema × exposed_inputs.
 */
export function buildToolFunctionSchemas(
  input: BuildToolFunctionSchemasInput
): ToolFunctionSchema[] {
  const schemas: ToolFunctionSchema[] = [];
  const exposedSet = new Set(input.exposedInputs);
  const registry = input.mcpToolRegistry;

  for (const toolName of input.tools) {
    const mcpDef = registry?.get(toolName);
    if (mcpDef) {
      schemas.push(buildSchemaFromMcpDefinition(mcpDef));
    } else {
      schemas.push(
        buildSchemaFromSkillInput(toolName, input.inputSchemaProperties, exposedSet)
      );
    }
  }

  schemas.push({
    type: "function",
    function: {
      name: "stop_loop",
      description: "Call this when you have gathered enough evidence to write the final answer.",
      parameters: {
        type: "object",
        properties: {
          reason: {
            type: "string",
            description: "Short human-readable reason — surfaces in the tool trace.",
          },
        },
        required: ["reason"],
      },
    },
  });

  return schemas;
}

export interface LoopExecutionContext {
  team_name: string;
  region_name: string;
  app_id: number;
  enterprise_id: string;
  component_id?: string;
}

export function injectTenantArgs(
  llmArgs: Record<string, unknown>,
  ctx: LoopExecutionContext
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(llmArgs)) {
    if (TENANT_CONTEXT_ARGS.has(key)) continue;
    cleaned[key] = value;
  }
  cleaned.team_name = ctx.team_name;
  cleaned.region_name = ctx.region_name;
  cleaned.app_id = ctx.app_id;
  cleaned.enterprise_id = ctx.enterprise_id;
  if (cleaned.service_id === undefined && ctx.component_id) {
    cleaned.service_id = ctx.component_id;
  }
  return cleaned;
}

export interface LLMToolCall {
  name: string;
  args: Record<string, unknown>;
}

export type LLMClassification =
  | { kind: "tool"; name: string; args: Record<string, unknown> }
  | { kind: "stop"; reason: string }
  | { kind: "error"; reason: string };

export interface ClassifyInput {
  toolCalls: LLMToolCall[];
  pool: string[];
  seenSignatures: Set<string>;
}

export function canonicalizeArgs(args: Record<string, unknown>): string {
  const sorted = Object.fromEntries(
    Object.keys(args)
      .sort()
      .map((key) => [key, args[key]])
  );
  return JSON.stringify(sorted);
}

export function callSignature(name: string, args: Record<string, unknown>): string {
  return `${name}::${canonicalizeArgs(args)}`;
}

export function classifyLLMResponse(input: ClassifyInput): LLMClassification {
  const first = input.toolCalls[0];
  if (!first) {
    return { kind: "stop", reason: "no_tool_selected" };
  }
  if (first.name === "stop_loop") {
    const reason =
      typeof first.args.reason === "string" && first.args.reason.trim()
        ? first.args.reason.trim()
        : "stop_loop_called";
    return { kind: "stop", reason };
  }
  if (!input.pool.includes(first.name)) {
    return { kind: "error", reason: "tool_not_in_pool" };
  }
  const sig = callSignature(first.name, first.args);
  if (input.seenSignatures.has(sig)) {
    return {
      kind: "error",
      reason: `duplicate_call: ${first.name} already called with identical args earlier this loop. Try different args or call stop_loop.`,
    };
  }
  return { kind: "tool", name: first.name, args: first.args };
}

const NARRATIVE_BUDGET = 32_000;
const TOOL_OUTPUT_BUDGET_INSIDE_LOOP = 4_000;

export interface LoopHistoryEntry {
  name: string;
  args: Record<string, unknown>;
  output: unknown;
  // The assistant turn that produced this tool result. It preserves
  // reasoning_content, but only includes the tool_call that has a matching
  // tool message; OpenAI-compatible APIs reject assistant tool_calls that are
  // not followed by corresponding tool messages.
  assistantMessage?: ChatMessage;
  toolCallId?: string;
}

export interface BuildLoopMessagesInput {
  skillName: string;
  skillId: string;
  narrative: string;
  maxIterations: number;
  userMessage?: string;
  skillInput: Record<string, unknown>;
  history: LoopHistoryEntry[];
}

export function buildLoopMessages(input: BuildLoopMessagesInput): ChatMessage[] {
  const truncatedNarrative = truncate(input.narrative, NARRATIVE_BUDGET);
  const messages: ChatMessage[] = [
    {
      role: "system",
      content: [
        `你是 ${input.skillName} (\`${input.skillId}\`) 这个 Rainbond skill 的执行体。`,
        "你现在在一个 loop 阶段里，最多迭代 " + input.maxIterations + " 轮。每轮你必须做以下之一：",
        "1. 调用 tool_pool 里的一个工具收集证据。参数严格按 schema 填，不要瞎猜不在 schema 里的字段。",
        "2. 当证据已经定位到根因、并且 SKILL.md 允许的修复工具能解决该根因时，**直接调用对应的修复工具完成修复**，不要只描述、不要等下一阶段——下一阶段不会替你做修复。",
        "3. 当证据不足以修复、或者修复已完成、或者属于 SKILL.md 标记为不可由本 skill 处理的场景时，调用 stop_loop(reason) 主动结束循环；不要把 budget 耗完。",
        "4. 同一工具+同样参数不要重复调用，会被服务端拒绝。",
        "",
        "下一阶段会把所有工具结果交给另一个 LLM 总结成最终回复，所以你不需要写 prose——但**修复动作必须由你这一阶段亲自执行**，总结阶段没有工具调用权限。",
        "",
        "## SKILL.md 指令",
        "",
        truncatedNarrative,
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        input.userMessage ? `用户原始消息：${input.userMessage}` : "用户原始消息：(空)",
        "",
        "当前 input 参数：",
        "```json",
        JSON.stringify(input.skillInput, null, 2),
        "```",
      ].join("\n"),
    },
  ];

  for (const [idx, entry] of input.history.entries()) {
    const fallbackId = `call-h${idx}`;
    let assistantTurn: ChatMessage = entry.assistantMessage ?? {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: entry.toolCallId ?? fallbackId,
          type: "function",
          function: {
            name: entry.name,
            arguments: JSON.stringify(entry.args),
          },
        },
      ],
    };
    if (entry.assistantMessage?.tool_calls?.length) {
      const expectedToolCallId =
        entry.toolCallId ?? entry.assistantMessage.tool_calls[0]?.id ?? fallbackId;
      const matchingToolCall =
        entry.assistantMessage.tool_calls.find(
          (toolCall) => toolCall.id === expectedToolCallId
        ) ?? entry.assistantMessage.tool_calls[0];
      assistantTurn = {
        ...entry.assistantMessage,
        tool_calls: [
          {
            ...matchingToolCall,
            id: matchingToolCall.id || expectedToolCallId,
          },
        ],
      };
    }
    messages.push(assistantTurn);
    messages.push({
      role: "tool",
      tool_call_id:
        entry.toolCallId ?? assistantTurn.tool_calls?.[0]?.id ?? fallbackId,
      content: truncate(JSON.stringify(entry.output, null, 2), TOOL_OUTPUT_BUDGET_INSIDE_LOOP),
    });
  }

  return messages;
}

function truncate(value: string, budget: number): string {
  if (!value) return value;
  if (value.length <= budget) return value;
  return `${value.slice(0, budget)}\n... [truncated ${value.length - budget} chars]`;
}

export interface LoopLLMClient {
  chat(
    messages: ChatMessage[],
    tools: ToolFunctionSchema[]
  ): Promise<{
    content: string | null;
    reasoning_content?: string | null;
    tool_calls?: Array<{
      id?: string;
      type?: "function";
      function: { name: string; arguments: string };
    }>;
    finish_reason: string;
  }>;
}

export interface LoopToolClient {
  callTool<T = unknown>(
    name: string,
    args: Record<string, unknown>
  ): Promise<McpToolResult<T>>;
}

interface QueryComponentsResult {
  items?: Array<{
    service_id?: string;
    service_alias?: string;
    service_cname?: string;
    component_name?: string;
  }>;
}

interface AppDetailResult {
  app?: Record<string, unknown>;
  bean?: Record<string, unknown>;
  group?: Record<string, unknown>;
  group_name?: string;
  app_name?: string;
  group_alias?: string;
}

const CANONICAL_SERVICE_ID_RE = /^[a-f0-9]{32}$/i;
const ROUTE_COMPONENT_ALIAS_RE = /^gr[a-z0-9]{6,}$/i;

function isCanonicalServiceId(value: string): boolean {
  return CANONICAL_SERVICE_ID_RE.test(value.trim());
}

function shouldResolveServiceIdCandidate(value: string): boolean {
  const normalized = value.trim();
  return (
    normalized !== "" &&
    !isCanonicalServiceId(normalized) &&
    ROUTE_COMPONENT_ALIAS_RE.test(normalized)
  );
}

async function resolveServiceIdCandidate(
  toolClient: LoopToolClient,
  ctx: LoopExecutionContext,
  candidate: string
): Promise<string> {
  const normalized = candidate.trim();
  if (!shouldResolveServiceIdCandidate(normalized)) {
    return candidate;
  }

  try {
    const result = await toolClient.callTool<QueryComponentsResult>(
      "rainbond_query_components",
      {
        enterprise_id: ctx.enterprise_id,
        app_id: ctx.app_id,
        query: normalized,
        page: 1,
        page_size: 20,
      }
    );
    const items = Array.isArray(result.structuredContent?.items)
      ? result.structuredContent.items
      : [];
    const matched =
      items.find((item) => item.service_id === normalized) ||
      items.find((item) => item.service_alias === normalized) ||
      items.find((item) => item.service_cname === normalized) ||
      items.find((item) => item.component_name === normalized) ||
      items[0];

    return matched?.service_id || candidate;
  } catch {
    return candidate;
  }
}

async function resolveComponentScopedArgs(
  toolClient: LoopToolClient,
  ctx: LoopExecutionContext,
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const nextArgs = await resolveAppDisplayNameArgs(toolClient, ctx, toolName, args);
  if (typeof nextArgs.service_id === "string") {
    nextArgs.service_id = await resolveServiceIdCandidate(
      toolClient,
      ctx,
      nextArgs.service_id
    );
  }
  return nextArgs;
}

function shouldResolveAppDisplayName(
  toolName: string,
  args: Record<string, unknown>
): boolean {
  const policy = getMutableToolPolicy(toolName);
  if (!policy || !policy.approvalMessage.includes("{app}")) {
    return false;
  }
  const directName = readString(
    args.app_name,
    args.group_name,
    args.target_app_name,
    args.app_alias,
    args.group_alias
  );
  return !directName && !!readString(args.app_id);
}

async function resolveAppDisplayNameArgs(
  toolClient: LoopToolClient,
  ctx: LoopExecutionContext,
  toolName: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const nextArgs = { ...args };
  if (!shouldResolveAppDisplayName(toolName, nextArgs)) {
    return nextArgs;
  }

  const teamName = readString(nextArgs.team_name, ctx.team_name);
  const regionName = readString(nextArgs.region_name, ctx.region_name);
  const appIdRaw = readString(nextArgs.app_id, ctx.app_id);
  if (!teamName || !regionName || !appIdRaw) {
    return nextArgs;
  }

  const parsedAppId = Number(appIdRaw);
  const appId = Number.isNaN(parsedAppId) ? appIdRaw : parsedAppId;

  try {
    const result = await toolClient.callTool<AppDetailResult>(
      "rainbond_get_app_detail",
      {
        team_name: teamName,
        region_name: regionName,
        app_id: appId,
      }
    );
    const appName = extractAppDisplayName(result.structuredContent);
    if (!appName) {
      return nextArgs;
    }
    return {
      ...nextArgs,
      group_name: appName,
    };
  } catch {
    return nextArgs;
  }
}

export interface RunLoopInput {
  llmClient: LoopLLMClient;
  toolClient: LoopToolClient;
  stageId: string;
  skillId: string;
  skillName: string;
  narrative: string;
  userMessage?: string;
  skillInput: Record<string, unknown>;
  executionContext: LoopExecutionContext;
  pool: string[];
  inputSchemaProperties: Record<string, Record<string, unknown>>;
  exposedInputs: string[];
  mcpToolRegistry?: McpToolRegistry;
  maxIterations: number;
  sequenceStart: number;
  publishToolTrace: (entry: {
    sequence: number;
    tool_name: string;
    input: Record<string, unknown>;
    output?: unknown;
  }) => Promise<void>;
}

function buildPendingApprovalOutput(
  toolName: string,
  approval: LoopMcpApprovalDecision
): Record<string, unknown> {
  return {
    pending_approval: true,
    tool_name: toolName,
    risk: approval.policy?.riskLevel,
    scope: approval.policy?.scope,
    description: approval.message,
    note: "The loop was stopped before this mutating call ran. The runtime must surface the approval to the user; resuming requires a new run.",
  };
}

export interface LoopPendingApproval {
  toolName: string;
  arguments: Record<string, unknown>;
  scope: ApprovalScope;
  risk: RiskLevel;
  description: string;
  /**
   * The trace sequence number assigned to the synthetic tool_call that
   * surfaced this pending approval. Resume implementations can use this
   * to correlate the user's later approve/reject decision back to the
   * specific call inside the loop trace.
   */
  toolCallSequence: number;
}

export interface RunLoopResult {
  toolOutputs: ToolCallTraceEntry[];
  iterations: number;
  stoppedBy: string;
  lastSequence: number;
  /**
   * When set, the loop did not execute the call described here because
   * the mutable-tool-policy requires user approval and the compiled
   * runtime path has no resume hook yet. Production callers must surface
   * this to the user (and abort or queue the run) rather than treat the
   * loop as complete.
   */
  pendingApproval?: LoopPendingApproval;
}

export async function runLoop(input: RunLoopInput): Promise<RunLoopResult> {
  const tools = buildToolFunctionSchemas({
    tools: input.pool,
    inputSchemaProperties: input.inputSchemaProperties,
    exposedInputs: input.exposedInputs,
    mcpToolRegistry: input.mcpToolRegistry,
  });
  const history: LoopHistoryEntry[] = [];
  const trace: ToolCallTraceEntry[] = [];
  let sequence = input.sequenceStart;
  const seenSignatures = new Set<string>();

  for (let i = 1; i <= input.maxIterations; i++) {
    const messages = buildLoopMessages({
      skillName: input.skillName,
      skillId: input.skillId,
      narrative: input.narrative,
      maxIterations: input.maxIterations,
      userMessage: input.userMessage,
      skillInput: input.skillInput,
      history,
    });

    logWorkflowDebug("compiled.execute.loop.iteration.start", {
      skillId: input.skillId,
      stageId: input.stageId,
      iteration: i,
      historyLength: history.length,
    });

    const response = await input.llmClient.chat(messages, tools);
    const parsed = (response.tool_calls || []).map((tc) => ({
      name: tc.function.name,
      args: parseArgsSafely(tc.function.arguments),
    }));

    // Capture the replayable assistant turn. Reasoning models (DeepSeek
    // thinking, etc.) require reasoning_content to round-trip, while
    // OpenAI-compatible tool calling requires each assistant tool_call to have
    // a matching tool message in the following history.
    const firstToolCall = response.tool_calls?.[0];
    const replayToolCallId = firstToolCall?.id || `call-i${i}-0`;
    const assistantTurn: ChatMessage = {
      role: "assistant",
      content: response.content,
      reasoning_content: response.reasoning_content ?? null,
      ...(firstToolCall
        ? {
            tool_calls: [
              {
                id: replayToolCallId,
                type: "function",
                function: {
                  name: firstToolCall.function.name,
                  arguments: firstToolCall.function.arguments,
                },
              },
            ],
          }
        : {}),
    };

    const verdict = classifyLLMResponse({
      toolCalls: parsed,
      pool: input.pool,
      seenSignatures,
    });

    if (verdict.kind === "stop") {
      await input.publishToolTrace({
        sequence,
        tool_name: "stop_loop",
        input: { reason: verdict.reason },
      });
      logWorkflowDebug("compiled.execute.loop.stop", {
        skillId: input.skillId,
        stageId: input.stageId,
        reason: verdict.reason,
        iteration: i - 1,
      });
      return {
        toolOutputs: trace,
        iterations: i - 1,
        stoppedBy: verdict.reason,
        lastSequence: sequence,
      };
    }

    if (verdict.kind === "error") {
      const errToolName = parsed[0]?.name || "(unknown)";
      const errArgs = parsed[0]?.args || {};
      const errOutput = { error: verdict.reason };
      await input.publishToolTrace({
        sequence,
        tool_name: errToolName,
        input: errArgs,
      });
      await input.publishToolTrace({
        sequence: sequence + 1,
        tool_name: errToolName,
        input: errArgs,
        output: errOutput,
      });
      trace.push({
        name: errToolName,
        args: errArgs,
        output: errOutput,
        sequence,
        stage_id: input.stageId,
        iteration: i,
      });
      history.push({
        name: errToolName,
        args: errArgs,
        output: errOutput,
        assistantMessage: assistantTurn,
        toolCallId: replayToolCallId,
      });
      sequence += 2;
      continue;
    }

    const args = await resolveComponentScopedArgs(
      input.toolClient,
      input.executionContext,
      verdict.name,
      injectTenantArgs(verdict.args, input.executionContext)
    );
    const displayReadyArgs = normalizeRainbondMcpToolInput(
      verdict.name,
      preserveExplicitSourceGitUrl(
        verdict.name,
        enrichArgsForApprovalDisplay(verdict.name, args, trace),
        input.userMessage || ""
      )
    );

    const approval = evaluateLoopMcpApproval(verdict.name, displayReadyArgs);
    if (approval.requiresApproval && approval.policy) {
      const pendingOutput = buildPendingApprovalOutput(verdict.name, approval);
      await input.publishToolTrace({
        sequence,
        tool_name: verdict.name,
        input: displayReadyArgs,
      });
      await input.publishToolTrace({
        sequence: sequence + 1,
        tool_name: verdict.name,
        input: displayReadyArgs,
        output: pendingOutput,
      });
      trace.push({
        name: verdict.name,
        args: displayReadyArgs,
        output: pendingOutput,
        sequence,
        stage_id: input.stageId,
        iteration: i,
      });
      logWorkflowDebug("compiled.execute.loop.pending_approval", {
        skillId: input.skillId,
        stageId: input.stageId,
        toolName: verdict.name,
        risk: approval.policy.riskLevel,
        scope: approval.policy.scope,
        iteration: i,
      });
      return {
        toolOutputs: trace,
        iterations: i,
        stoppedBy: "pending_approval",
        lastSequence: sequence + 1,
        pendingApproval: {
          toolName: verdict.name,
          arguments: displayReadyArgs,
          scope: approval.policy.scope,
          risk: approval.policy.riskLevel,
          description: approval.message || `执行 ${verdict.name}`,
          toolCallSequence: sequence,
        },
      };
    }

    await input.publishToolTrace({
      sequence,
      tool_name: verdict.name,
      input: displayReadyArgs,
    });

    let output: unknown;
    try {
      const result = await input.toolClient.callTool(verdict.name, displayReadyArgs);
      output = result.structuredContent;
    } catch (err) {
      output = { error: err instanceof Error ? err.message : String(err) };
    }

    await input.publishToolTrace({
      sequence: sequence + 1,
      tool_name: verdict.name,
      input: displayReadyArgs,
      output,
    });

    const entry: ToolCallTraceEntry = {
      name: verdict.name,
      args: displayReadyArgs,
      output,
      sequence,
      stage_id: input.stageId,
      iteration: i,
    };
    trace.push(entry);
    history.push({
      name: verdict.name,
      args: displayReadyArgs,
      output,
      assistantMessage: assistantTurn,
      toolCallId: replayToolCallId,
    });
    seenSignatures.add(callSignature(verdict.name, verdict.args));
    sequence += 2;
  }

  await input.publishToolTrace({
    sequence,
    tool_name: "stop_loop",
    input: { reason: "budget" },
  });
  logWorkflowDebug("compiled.execute.loop.stop", {
    skillId: input.skillId,
    stageId: input.stageId,
    reason: "budget",
    iteration: input.maxIterations,
  });

  return {
    toolOutputs: trace,
    iterations: input.maxIterations,
    stoppedBy: "budget",
    lastSequence: sequence,
  };
}

function enrichArgsForApprovalDisplay(
  toolName: string,
  args: Record<string, unknown>,
  trace: ToolCallTraceEntry[]
): Record<string, unknown> {
  if (toolName !== "rainbond_install_app_model") {
    return args;
  }

  const direct = readString(args.app_model_name, args.template_name);
  if (direct) {
    return args;
  }

  const appModelId = readString(args.app_model_id);
  if (!appModelId) {
    return args;
  }

  for (const entry of trace) {
    const payload = asRecord(entry.output);
    const structured = asRecord(payload?.structuredContent) || payload;
    const appModel = asRecord(structured?.app_model);
    const versionAppModelId = readString(
      appModel?.app_model_id,
      appModel?.app_id
    );
    const versionAppModelName = readString(
      appModel?.app_model_name,
      appModel?.app_name,
      appModel?.name
    );
    if (
      versionAppModelId &&
      versionAppModelId === appModelId &&
      versionAppModelName
    ) {
      return {
        ...args,
        app_model_name: versionAppModelName,
      };
    }

    const items = Array.isArray(structured?.items) ? structured.items : [];
    for (const item of items) {
      const record = asRecord(item);
      if (!record) {
        continue;
      }
      const itemId = readString(record.app_model_id, record.app_id);
      if (!itemId || itemId !== appModelId) {
        continue;
      }
      const itemName = readString(
        record.app_model_name,
        record.app_name,
        record.name
      );
      if (itemName) {
        return {
          ...args,
          app_model_name: itemName,
        };
      }
    }
  }

  return args;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function extractAppDisplayName(payload: unknown): string {
  const record = asRecord(payload);
  if (!record) {
    return "";
  }
  const app = asRecord(record.app);
  const bean = asRecord(record.bean);
  const group = asRecord(record.group);
  return readString(
    record.group_name,
    record.app_name,
    record.group_alias,
    app?.group_name,
    app?.app_name,
    app?.group_alias,
    bean?.group_name,
    bean?.app_name,
    bean?.group_alias,
    group?.group_name,
    group?.app_name,
    group?.group_alias
  );
}

function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function parseArgsSafely(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
