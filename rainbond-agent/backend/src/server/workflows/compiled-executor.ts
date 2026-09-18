import { getRegisteredSkill } from "../skills/skill-registry.js";
import type { RequestActor } from "../../shared/types.js";
import type { McpToolResult } from "../integrations/rainbond-mcp/types.js";
import type { CallToolOptions } from "../integrations/rainbond-mcp/client.js";
import { resolveToolTimeout } from "../integrations/rainbond-mcp/tool-timeouts.js";
import {
  normalizePositiveAppId,
  normalizeRainbondMcpToolInput,
} from "../integrations/rainbond-mcp/tool-input-normalizers.js";
import type { ExecutionScopeCandidate } from "./types.js";
import { logWorkflowDebug } from "./workflow-debug.js";
import { selectBranch, type BranchEvalContext } from "./branch-selector.js";
import type { WorkflowSummarizer } from "../skills/skill-summarizer.js";
import type { ToolCallTraceEntry } from "./compiled-types.js";
import { resolveToolPool, runLoop } from "./loop-runner.js";
import type { LoopLLMClient, LoopPendingApproval } from "./loop-runner.js";
import {
  getMcpToolRegistry,
  type ListToolsCapableClient,
  type McpToolRegistry,
} from "./mcp-tool-registry.js";

type SupportedStageKind =
  | "resolve_context"
  | "tool_call"
  | "summarize"
  | "branch"
  | "loop";

const SUPPORTED_STAGE_KINDS = new Set<SupportedStageKind>([
  "resolve_context",
  "tool_call",
  "summarize",
  "branch",
  "loop",
]);

interface WorkflowToolClient {
  callTool<T = unknown>(
    name: string,
    arguments_: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T>>;
  // Optional. When present, the loop runner exposes each MCP tool's real
  // description and inputSchema to the LLM rather than synthesizing a
  // stripped-down shape from SKILL.md.
  listTools?: ListToolsCapableClient["listTools"];
}

export interface ExecuteCompiledWorkflowParams {
  skillId: string;
  actor: RequestActor;
  candidateScope: ExecutionScopeCandidate;
  client: WorkflowToolClient;
  sequenceStart?: number;
  input?: Record<string, unknown>;
  userMessage?: string;
  summarizer?: WorkflowSummarizer;
  loopLLMClient?: LoopLLMClient;
  publishToolTrace: (params: {
    sequence: number;
    tool_name: string;
    input: Record<string, unknown>;
    output?: unknown;
  }) => Promise<void>;
}

export interface ExecuteCompiledWorkflowResult {
  summary: string;
  toolCalls: Array<{ name: string; status: string }>;
  lastSequence: number;
  subflowData: Record<string, unknown>;
  structuredResultPatch: Record<string, unknown>;
  /**
   * Set when a loop stage stopped before executing a mutating MCP tool
   * because mutable-tool-policy requires user approval. The runtime
   * surfacing layer (executor.ts → SSE) is responsible for forwarding
   * this to the client so the user sees the same approval UX they get
   * for the legacy ActionSkill path. Until that wiring lands, the safe
   * behavior is to abort the run with this metadata attached.
   */
  pendingApproval?: LoopPendingApproval;
}

function getCompiledSkill(skillId: string) {
  return getRegisteredSkill(skillId);
}

export function canExecuteCompiledSkill(skillId: string): boolean {
  const skill = getCompiledSkill(skillId);
  if (!skill) {
    return false;
  }
  // Narrative-only skills (no yaml workflow block) intentionally have empty
  // stages. They run through the unified LLM path with their narrative
  // injected as system prompt, not through the compiled state machine.
  if (skill.workflow.stages.length === 0) {
    return false;
  }

  return skill.workflow.stages.every(
    (stage) => SUPPORTED_STAGE_KINDS.has(stage.kind as SupportedStageKind)
  );
}

export async function executeCompiledWorkflow(
  params: ExecuteCompiledWorkflowParams
): Promise<ExecuteCompiledWorkflowResult> {
  const skill = getCompiledSkill(params.skillId);
  if (!skill) {
    throw new Error(`Unknown compiled workflow: ${params.skillId}`);
  }
  if (!canExecuteCompiledSkill(params.skillId)) {
    throw new Error(`Unsupported compiled workflow stages: ${params.skillId}`);
  }

  logWorkflowDebug("compiled.execute.begin", {
    skillId: params.skillId,
    stageIds: skill.workflow.stages.map((stage) => stage.id),
    stageKinds: skill.workflow.stages.map((stage) => stage.kind),
    candidateScope: params.candidateScope,
  });

  const toolCalls: Array<{ name: string; status: string }> = [];
  const toolOutputs: ToolCallTraceEntry[] = [];
  let sequence = params.sequenceStart || 4;
  const input = enrichInputWithContextFallbacks(
    params.input || {},
    params.candidateScope
  );
  const branchContext: BranchEvalContext = {
    input,
    context: {
      team_name:
        params.candidateScope.teamName ||
        params.actor.tenantName ||
        params.actor.tenantId,
      region_name:
        params.candidateScope.regionName || params.actor.regionName || "",
      // Branch selection is not a Tool boundary. Keep an absent application
      // context empty so capability/report-only workflows remain available;
      // `$context.app_id` is strictly parsed only while resolving Tool input.
      app_id: params.candidateScope.appId || "",
      component_id: params.candidateScope.componentId || "",
      enterprise_id: params.actor.enterpriseId || "",
    },
  };

  for (const stage of skill.workflow.stages) {
    if (stage.kind === "resolve_context" || stage.kind === "summarize") {
      continue;
    }

    if (stage.kind === "tool_call" && stage.tool) {
      const resolvedArgs = resolveTemplateArguments(
        stage.args || {},
        params.actor,
        params.candidateScope,
        input
      ) as Record<string, unknown>;

      sequence = await invokeStageTool({
        toolName: stage.tool,
        args: resolvedArgs,
        stageId: stage.id,
        skillId: params.skillId,
        client: params.client,
        publishToolTrace: params.publishToolTrace,
        sequence,
        toolCalls,
        toolOutputs,
      });
    }

    if (stage.kind === "branch" && stage.branches && stage.branches.length > 0) {
      const selection = selectBranch(stage.branches, branchContext);
      if (!selection) {
        logWorkflowDebug("compiled.execute.branch.skip", {
          skillId: params.skillId,
          stageId: stage.id,
          reason: "no branch matched and no default available",
        });
        continue;
      }

      const resolvedArgs = resolveTemplateArguments(
        selection.branch.args || {},
        params.actor,
        params.candidateScope,
        input
      ) as Record<string, unknown>;

      logWorkflowDebug("compiled.execute.branch.selected", {
        skillId: params.skillId,
        stageId: stage.id,
        branchId: selection.branch.id,
        matched: selection.matched,
        toolName: selection.branch.tool,
      });

      sequence = await invokeStageTool({
        toolName: selection.branch.tool,
        args: resolvedArgs,
        stageId: `${stage.id}/${selection.branch.id}`,
        skillId: params.skillId,
        client: params.client,
        publishToolTrace: params.publishToolTrace,
        sequence,
        toolCalls,
        toolOutputs,
      });
    }

    if (stage.kind === "loop") {
      if (!params.loopLLMClient) {
        throw new Error(
          `Loop stage "${stage.id}" in skill "${skill.id}" requires loopLLMClient to be supplied`
        );
      }
      let mcpToolRegistry: McpToolRegistry | undefined;
      if (typeof params.client.listTools === "function") {
        mcpToolRegistry = await getMcpToolRegistry({
          listTools: params.client.listTools.bind(params.client),
        });
      }
      const loopResult = await runLoop({
        llmClient: params.loopLLMClient,
        toolClient: params.client,
        stageId: stage.id,
        skillId: skill.id,
        skillName: skill.name,
        narrative: skill.narrativeBody,
        userMessage: params.userMessage,
        skillInput: input,
        executionContext: {
          team_name: String(branchContext.context.team_name || ""),
          region_name: String(branchContext.context.region_name || ""),
          app_id: parseAppId(params.candidateScope.appId),
          enterprise_id: params.actor.enterpriseId || "",
          component_id: params.candidateScope.componentId,
        },
        pool: resolveToolPool({
          stageToolPool: stage.tool_pool,
          preferredTools: readPreferredTools(skill.toolPolicy),
        }),
        inputSchemaProperties: skill.workflow.input_schema?.properties || {},
        exposedInputs: stage.exposed_inputs || [],
        mcpToolRegistry,
        maxIterations: stage.max_iterations || 8,
        sequenceStart: sequence,
        publishToolTrace: params.publishToolTrace,
      });

      toolOutputs.push(...loopResult.toolOutputs);
      for (const entry of loopResult.toolOutputs) {
        toolCalls.push({ name: entry.name, status: "success" });
      }
      sequence = loopResult.lastSequence + 1;

      if (loopResult.pendingApproval) {
        // Loop stopped because a mutating tool needs user approval. Skip
        // any later stages (in particular classify-and-repair) and return
        // the pending approval so the runtime can surface it. Continuing
        // would either re-trigger the same approval or perform unrelated
        // mutations the user has not seen yet.
        return finalizeWithPendingApproval({
          skillId: params.skillId,
          candidateScope: params.candidateScope,
          toolOutputs,
          toolCalls,
          sequenceStart: params.sequenceStart || 4,
          sequenceCursor: sequence,
          pendingApproval: loopResult.pendingApproval,
        });
      }
    }
  }

  let summary = buildCompiledSummary(skill.id, toolOutputs, params.candidateScope);
  const subflowData = buildCompiledSubflowData(
    skill.id,
    toolOutputs,
    params.candidateScope
  );

  const hasSummarizeStage = skill.workflow.stages.some(
    (stage) => stage.kind === "summarize"
  );
  if (params.summarizer && hasSummarizeStage) {
    try {
      const llmSummary = await params.summarizer.summarize({
        skillId: skill.id,
        skillName: skill.name,
        skillNarrative: skill.narrativeBody,
        userMessage: params.userMessage,
        skillInput: input,
        toolOutputs: toolOutputs.map((entry) => ({
          name: entry.name,
          args: entry.args,
          output: entry.output,
        })),
      });
      if (llmSummary) {
        logWorkflowDebug("compiled.execute.summarize.llm", {
          skillId: params.skillId,
          chars: llmSummary.length,
        });
        summary = llmSummary;
      }
    } catch (error) {
      logWorkflowDebug("compiled.execute.summarize.error", {
        skillId: params.skillId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  logWorkflowDebug("compiled.execute.complete", {
    skillId: params.skillId,
    summary,
    toolCalls,
    subflowData,
  });

  return {
    summary,
    toolCalls,
    lastSequence: Math.max(sequence - 1, params.sequenceStart || 4),
    subflowData,
    structuredResultPatch: {
      compiled_skill: true,
      compiled_workflow: skill.id,
    },
  };
}

interface FinalizeWithPendingApprovalParams {
  skillId: string;
  candidateScope: ExecutionScopeCandidate;
  toolOutputs: ToolCallTraceEntry[];
  toolCalls: Array<{ name: string; status: string }>;
  sequenceStart: number;
  sequenceCursor: number;
  pendingApproval: LoopPendingApproval;
}

function finalizeWithPendingApproval(
  params: FinalizeWithPendingApprovalParams
): ExecuteCompiledWorkflowResult {
  const pendingApproval = normalizePendingApprovalDescription(
    params.pendingApproval,
    params.toolOutputs
  );
  const summary = buildCompiledSummary(
    params.skillId,
    params.toolOutputs,
    params.candidateScope
  );
  const subflowData = buildCompiledSubflowData(
    params.skillId,
    params.toolOutputs,
    params.candidateScope
  );
  logWorkflowDebug("compiled.execute.pending_approval", {
    skillId: params.skillId,
    toolName: pendingApproval.toolName,
    risk: pendingApproval.risk,
    scope: pendingApproval.scope,
  });
  return {
    summary,
    toolCalls: params.toolCalls,
    lastSequence: Math.max(params.sequenceCursor - 1, params.sequenceStart),
    subflowData,
    structuredResultPatch: {
      compiled_skill: true,
      compiled_workflow: params.skillId,
      pending_approval: {
        tool_name: pendingApproval.toolName,
        risk: pendingApproval.risk,
        scope: pendingApproval.scope,
        description: pendingApproval.description,
      },
    },
    pendingApproval,
  };
}

function normalizePendingApprovalDescription(
  pendingApproval: LoopPendingApproval,
  toolOutputs: ToolCallTraceEntry[]
): LoopPendingApproval {
  if (pendingApproval.toolName !== "rainbond_install_app_model") {
    return pendingApproval;
  }

  const templateName = resolveTemplateInstallDisplayName(
    pendingApproval.arguments,
    toolOutputs
  );
  if (!templateName) {
    return pendingApproval;
  }

  return {
    ...pendingApproval,
    arguments: {
      ...pendingApproval.arguments,
      app_model_name: templateName,
    },
    description: `安装模板 ${templateName}`,
  };
}

function resolveTemplateInstallDisplayName(
  arguments_: Record<string, unknown>,
  toolOutputs: ToolCallTraceEntry[]
): string {
  const direct = readStructuredString(
    arguments_,
    "app_model_name",
    "template_name"
  );
  if (direct) {
    return direct;
  }

  const versionPayload = asRecord(
    findFirstByTool(toolOutputs, "rainbond_query_app_model_versions")
  );
  const versionAppModel = asRecord(versionPayload?.app_model);
  const fromVersionPayload = readStructuredString(
    versionAppModel,
    "app_model_name",
    "app_name",
    "name"
  );
  if (fromVersionPayload) {
    return fromVersionPayload;
  }

  const appModelId = readStructuredString(arguments_, "app_model_id");
  const appModelsPayload =
    asRecord(findFirstByTool(toolOutputs, "rainbond_query_cloud_app_models")) ||
    asRecord(findFirstByTool(toolOutputs, "rainbond_query_local_app_models"));
  const items = Array.isArray(appModelsPayload?.items)
    ? appModelsPayload.items
    : [];
  const matched = items.find((item) => {
    const record = asRecord(item);
    if (!record) {
      return false;
    }
    return readStructuredString(record, "app_model_id", "app_id") === appModelId;
  });

  return readStructuredString(
    asRecord(matched),
    "app_model_name",
    "app_name",
    "name"
  );
}

// Sentinel returned by resolveTemplateString for placeholders that have no
// supplied value. resolveTemplateArguments uses it to omit the corresponding
// object key entirely so we never send literals like "$input.service_id" to
// MCP tools.
const UNRESOLVED_PLACEHOLDER = Symbol("unresolved-placeholder");

/**
 * Apply Rainbond-specific fallbacks before the input map is exposed to
 * branch when-expressions and template resolution.
 *
 * Today: when the LLM router cannot extract `service_id` from a Chinese
 * component name like "2048-game组件", fall back to the component_id the
 * UI already provided in session.context (the page the user is currently
 * looking at). `service_id` and `component_id` are synonyms in MCP — the
 * former is the historical name kept in tool signatures, the latter is the
 * canonical UI identifier.
 */
function enrichInputWithContextFallbacks(
  input: Record<string, unknown>,
  scope: ExecutionScopeCandidate
): Record<string, unknown> {
  const enriched: Record<string, unknown> = { ...input };
  const supplied = enriched.service_id;
  const hasSupplied =
    typeof supplied === "string" && supplied.trim() !== "";

  if (!hasSupplied && scope.componentId && scope.componentId.trim() !== "") {
    enriched.service_id = scope.componentId;
  }
  return enriched;
}

function resolveTemplateArguments(
  value: unknown,
  actor: RequestActor,
  candidateScope: ExecutionScopeCandidate,
  input: Record<string, unknown>
): unknown {
  if (typeof value === "string") {
    const resolved = resolveTemplateString(value, actor, candidateScope, input);
    return resolved === UNRESOLVED_PLACEHOLDER ? undefined : resolved;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const resolved = resolveTemplateArguments(item, actor, candidateScope, input);
      if (resolved !== undefined) {
        out.push(resolved);
      }
    }
    return out;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      const resolved = resolveTemplateArguments(entryValue, actor, candidateScope, input);
      if (resolved !== undefined) {
        out[key] = resolved;
      }
    }
    return out;
  }
  return value;
}

function resolveTemplateString(
  value: string,
  actor: RequestActor,
  candidateScope: ExecutionScopeCandidate,
  input: Record<string, unknown>
): unknown {
  if (!value.startsWith("$")) {
    return value;
  }

  switch (value) {
    case "$context.team_name":
      return candidateScope.teamName || actor.tenantName || actor.tenantId;
    case "$context.region_name":
      return candidateScope.regionName || actor.regionName || "";
    case "$context.app_id":
      return parseAppId(candidateScope.appId);
    case "$context.component_id":
      return candidateScope.componentId || "";
    case "$actor.enterprise_id":
      return actor.enterpriseId || "";
  }

  if (value.startsWith("$input.")) {
    const inputKey = value.slice("$input.".length);
    const supplied = input[inputKey];
    if (supplied === undefined || supplied === null || supplied === "") {
      return UNRESOLVED_PLACEHOLDER;
    }
    return supplied;
  }

  return value;
}

interface InvokeStageToolParams {
  toolName: string;
  args: Record<string, unknown>;
  stageId: string;
  skillId: string;
  client: WorkflowToolClient;
  publishToolTrace: ExecuteCompiledWorkflowParams["publishToolTrace"];
  sequence: number;
  toolCalls: Array<{ name: string; status: string }>;
  toolOutputs: ToolCallTraceEntry[];
  iteration?: number;
}

async function invokeStageTool(p: InvokeStageToolParams): Promise<number> {
  const args = normalizeRainbondMcpToolInput(p.toolName, p.args);
  logWorkflowDebug("compiled.execute.tool_call.start", {
    skillId: p.skillId,
    stageId: p.stageId,
    toolName: p.toolName,
    args,
  });

  await p.publishToolTrace({
    sequence: p.sequence,
    tool_name: p.toolName,
    input: args,
  });
  const output = await p.client.callTool(p.toolName, args, {
    timeoutMs: resolveToolTimeout(p.toolName),
  });
  logWorkflowDebug("compiled.execute.tool_call.result", {
    skillId: p.skillId,
    stageId: p.stageId,
    toolName: p.toolName,
    output: output.structuredContent,
  });
  await p.publishToolTrace({
    sequence: p.sequence + 1,
    tool_name: p.toolName,
    input: args,
    output,
  });

  p.toolCalls.push({ name: p.toolName, status: "success" });
  p.toolOutputs.push({
    name: p.toolName,
    args,
    output: output.structuredContent,
    sequence: p.sequence,
    stage_id: p.stageId,
    iteration: p.iteration,
  });
  return p.sequence + 2;
}

export function parseAppId(value: string | undefined): number {
  return normalizePositiveAppId(value);
}

function buildCompiledSummary(
  skillId: string,
  toolOutputs: ToolCallTraceEntry[],
  candidateScope: ExecutionScopeCandidate
): string {
  if (skillId === "rainbond-delivery-verifier") {
    const appDetail = asRecord(findFirstByTool(toolOutputs, "rainbond_get_app_detail"));
    const componentSummary = asRecord(
      findFirstByTool(toolOutputs, "rainbond_get_component_summary")
    );
    const appStatus =
      readStructuredString(appDetail, "status") ||
      readStructuredString(asRecord(appDetail?.status), "status") ||
      "unknown";
    const componentStatus =
      readStructuredString(asRecord(componentSummary?.status), "status") ||
      readStructuredString(componentSummary, "status") ||
      "unknown";
    const deliveryState =
      componentStatus === "running"
        ? "delivered-but-needs-manual-validation"
        : componentStatus === "abnormal"
          ? "blocked"
          : "partially-delivered";
    const preferredAccessUrl = extractPreferredAccessUrl(
      appDetail,
      candidateScope.teamName || paramsTeamNameFromAppDetail(appDetail),
      candidateScope.regionName || paramsRegionNameFromAppDetail(appDetail)
    );

    if (preferredAccessUrl) {
      return `已完成交付验收初判：当前应用状态为 ${appStatus}，关键组件状态为 ${componentStatus}，当前结果为 ${deliveryState}。建议访问地址：${preferredAccessUrl}。`;
    }

    return `已完成交付验收初判：当前应用状态为 ${appStatus}，关键组件状态为 ${componentStatus}，当前结果为 ${deliveryState}。当前尚未从平台结果中解析到明确访问地址。`;
  }

  return `已通过编译型流程执行 ${skillId}。`;
}

function buildCompiledSubflowData(
  skillId: string,
  toolOutputs: ToolCallTraceEntry[],
  candidateScope: ExecutionScopeCandidate
): Record<string, unknown> {
  if (skillId === "rainbond-delivery-verifier") {
    const appDetail = asRecord(findFirstByTool(toolOutputs, "rainbond_get_app_detail"));
    const componentPayload = asRecord(findFirstByTool(toolOutputs, "rainbond_query_components"));
    const componentSummary = asRecord(
      findFirstByTool(toolOutputs, "rainbond_get_component_summary")
    );
    const componentItems = Array.isArray(componentPayload?.items)
      ? componentPayload.items
      : [];
    const inspectedComponentStatus =
      readStructuredString(asRecord(componentSummary?.status), "status") ||
      readStructuredString(componentSummary, "status") ||
      "unknown";
    const runtimeState =
      inspectedComponentStatus === "running"
        ? "runtime_healthy"
        : inspectedComponentStatus === "abnormal"
          ? "runtime_unhealthy"
          : "topology_building";
    const deliveryState =
      inspectedComponentStatus === "running"
        ? "delivered-but-needs-manual-validation"
        : inspectedComponentStatus === "abnormal"
          ? "blocked"
          : "partially-delivered";
    const preferredAccessUrl = extractPreferredAccessUrl(
      appDetail,
      candidateScope.teamName || paramsTeamNameFromAppDetail(appDetail),
      candidateScope.regionName || paramsRegionNameFromAppDetail(appDetail)
    );

    return {
      appStatus:
        readStructuredString(appDetail, "status") ||
        readStructuredString(asRecord(appDetail?.status), "status") ||
        "unknown",
      componentCount: componentItems.length,
      inspectedComponentStatus,
      runtimeState,
      deliveryState,
      preferredAccessUrl,
    };
  }

  return {};
}

function extractPreferredAccessUrl(
  appDetail: Record<string, unknown> | undefined,
  teamName: string,
  regionName: string
): string | null {
  const direct =
    readStructuredString(appDetail, "url", "domain_name", "access_url") ||
    readStructuredString(asRecord(appDetail?.visit_info), "url", "domain_name", "access_url");
  if (direct) {
    return direct;
  }

  const appName = readStructuredString(
    appDetail,
    "group_name",
    "app_name",
    "group_alias"
  );
  if (appName && teamName && regionName) {
    return `https://${teamName}-${regionName}.rainbond.me/${appName}`;
  }

  return null;
}

function paramsTeamNameFromAppDetail(
  appDetail: Record<string, unknown> | undefined
): string {
  return readStructuredString(appDetail, "tenant_id", "team_name");
}

function paramsRegionNameFromAppDetail(
  appDetail: Record<string, unknown> | undefined
): string {
  return readStructuredString(appDetail, "region_name");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function readStructuredString(
  payload: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!payload) {
    return "";
  }
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function findFirstByTool(
  trace: ToolCallTraceEntry[],
  toolName: string
): unknown {
  const entry = trace.find((item) => item.name === toolName);
  return entry?.output;
}

function readPreferredTools(
  toolPolicy: Record<string, unknown> | undefined
): string[] {
  if (!toolPolicy) return [];
  const value = toolPolicy.preferred_tools;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}
