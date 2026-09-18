import {
  AI_PLAN_TOOL,
  AI_SKILL,
  AI_CREATE_TOOL,
  aiDeploymentPlanToolDefinition,
  prepareAiDeployment,
  enforceAiDeploymentPlan,
} from "./ai-deployment-plan.js";
import { constrainEnrichedToolInput, validateToolInput } from "../integrations/rainbond-mcp/tool-input-validator.js";
import { logWorkflowDebug } from "../workflows/workflow-debug.js";
import type {
  ChatCompletionResponse,
  ChatMessage,
  LLMConfig,
  ToolDefinition,
} from "../../llm/types.js";
import type { RequestActor, RiskLevel } from "../../shared/types.js";
import { PersistedEventPublisher } from "../events/persisted-event-publisher.js";
import type { SseBroker } from "../events/sse-broker.js";
import {
  buildReadOnlyMcpToolDefinitions,
  filterReadOnlyMcpTools,
  type RainbondToolAvailability,
  type RainbondQueryToolClient,
} from "../integrations/rainbond-mcp/query-tools.js";
import {
  buildMutableMcpToolDefinitions,
  evaluateMutableToolApproval,
  filterMutableMcpTools,
  isMutableMcpToolName,
} from "../integrations/rainbond-mcp/mutable-tools.js";
import { getMutableToolPolicy } from "../integrations/rainbond-mcp/mutable-tool-policy.js";
import type { McpToolDefinition, McpToolResult } from "../integrations/rainbond-mcp/types.js";
import type {
  PendingLlmContinuation,
  PendingWorkflowAction,
} from "../stores/session-store.js";
import {
  cloneChatMessages,
  deriveCompletedToolCallIds,
  toPendingWorkflowActionFromRunApproval,
  toRunPendingApproval,
} from "../stores/session-store.js";
import { advanceRunLoop, type RunLoopToolCallResult } from "./run-loop.js";
import { AbortError, isAbortError } from "./abort-error.js";
import {
  buildGeneratedK8sAppName,
} from "./create-app-collision-retry.js";
import { getRunAbortRegistry, type RunAbortRegistry } from "./run-abort-registry.js";
import { truncateOnAbort } from "./truncate-on-abort.js";
import { resolveToolTimeout } from "../integrations/rainbond-mcp/tool-timeouts.js";
import { sanitizeSensitiveToolData } from "../integrations/rainbond-mcp/sensitive-tool-data.js";
import { normalizeRainbondMcpToolInput } from "../integrations/rainbond-mcp/tool-input-normalizers.js";
import {
  buildCompletedMutationTargetKey,
  createRunExecutionState,
  getFailedDestructiveTarget,
  hasCompletedMutationTarget,
  recordCompletedMutationTarget,
  recordFailedDestructiveTarget,
  type RunExecutionState,
} from "./run-execution-state.js";
import {
  nonRetryableReasonFromOutput,
  nonRetryableReasonFromText,
  shouldBlockTargetlessDestructiveCall,
} from "./destructive-call-guard.js";
import {
  buildSessionContextPromptMessages,
  buildSessionContextReminderMessage,
} from "./session-context-prompt.js";
import { buildServerSystemPrompt } from "./server-system-prompt.js";
import { isCompactionSummaryMessage } from "./compaction.js";
import {
  canActorUseSkill,
  getRegisteredSkill,
  getRegisteredSkills,
  getSkillModuleContent,
  listSkillModulePaths,
} from "../skills/skill-registry.js";
import { KUBERNETES_OPS_SKILL_ID } from "../skills/license-aware-skill-router.js";
import { isKubernetesToolName } from "../integrations/kubernetes/kube-tool-client.js";
import {
  READ_SKILL_MODULE_TOOL_NAME,
  readSkillModuleToolDefinition,
  handleReadSkillModule,
} from "../skills/read-skill-module-tool.js";
import {
  buildSkillToolName,
  parseSkillIdFromToolName,
} from "../skills/skill-router.js";
import { createServerId } from "../utils/id.js";
import { truncateToolMessageContent } from "./tool-message-truncate.js";
import { appendCacheHitHint } from "./tool-cache-hit-hint.js";
import {
  INSPECT_PROJECT_SOURCE_TOOL_NAME,
  inspectProjectSourceToolDefinition,
  runInspectProjectSource,
} from "../integrations/source-profile/inspect-tool.js";
import { extractSuggestedActionsFromText } from "./suggested-actions.js";
import { attachResultRefToToolOutput } from "../services/mutation-navigation-ref.js";
import { preserveExplicitSourceGitUrl } from "./source-git-url-guard.js";
import {
  createPollingGuardState,
  recordPollingObservation,
  shouldDeferPollingToolCall,
  type PollingGuardState,
} from "./polling-guard.js";
import {
  DEFAULT_MAX_ANALYSIS_ROUNDS,
  resolveMaxAnalysisRounds,
} from "./round-budget-config.js";
import {
  ROUND_BUDGET_FALLBACK_MESSAGE,
  runWrapUpTurn,
} from "./round-budget-wrapup.js";
import {
  CURRENT_USER_TOOL_NAME,
  createCurrentUserCacheState,
  createMutatingCallGuardState,
  enforceMutatingCallDedupGuard,
  readCachedCurrentUser,
  recordCurrentUser,
  recordUnknownMutatingCall,
  recordSuccessfulMutatingCall,
  stableStringify,
  type CurrentUserCacheState,
  type MutatingCallGuardState,
} from "./mutating-call-guard.js";
import { preflightKubernetesCreateResource } from "./kubernetes-create-preflight.js";
import { classifyMcpError } from "../telemetry/mcp-error-classifier.js";
import {
  createServerChatClientResolver,
  type ServerChatClient,
  type ServerChatClientResolver,
} from "./server-chat-client-resolver.js";

export type { ServerChatClient } from "./server-chat-client-resolver.js";

/** Distinguishes a final response from a run paused at an approval boundary. */
export type ServerLlmExecutionOutcome =
  | "unavailable"
  | "completed"
  | "interrupted";

function isScheduledTaskSource(sourceSystem: string | undefined): boolean {
  return (
    sourceSystem === "scheduled_task" || sourceSystem === "scheduled_task_test"
  );
}

function isInternalFeishuSource(actor: RequestActor | undefined): boolean {
  return actor?.authMode === "internal" && actor.sourceSystem === "feishu";
}

function firstContextString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function filterContextualMcpToolsForActor(
  tools: McpToolDefinition[],
  userMessage: string,
  sessionContext: Record<string, unknown> | undefined,
  actor: RequestActor | undefined
): McpToolDefinition[] {
  if (isInternalFeishuSource(actor)) return tools;

  const context = sessionContext || {};
  const hasEnterprise = !!firstContextString(
    context.enterpriseId,
    context.enterprise_id
  );
  const hasTeam = !!firstContextString(context.teamName, context.team_name);
  const hasRegion = !!firstContextString(
    context.regionName,
    context.region_name
  );
  const normalizedMessage = (userMessage || "").toLowerCase();
  // A known enterprise_id identifies the enterprise to select, but it does
  // not contain the enterprise metadata needed to answer an explicit
  // "current enterprise" question. Keep the enterprise query visible for
  // both list requests and current-enterprise detail requests so the
  // rainbond-platform-query narrative can follow its fixed query contract.
  const wantsEnterpriseQuery =
    /企业列表|所有企业|当前企业|企业信息|企业详情|enterprise|current enterprise/i.test(
      normalizedMessage
    );
  const wantsTeamList = /团队列表|所有团队|teams|team list|切换团队/i.test(
    normalizedMessage
  );
  const wantsRegionList = /集群列表|所有集群|regions|region list|切换集群/i.test(
    normalizedMessage
  );

  return tools.filter((tool) => {
    if (
      tool.name === "rainbond_query_enterprises" &&
      hasEnterprise &&
      !wantsEnterpriseQuery
    ) {
      return false;
    }
    if (tool.name === "rainbond_query_teams" && hasTeam && !wantsTeamList) {
      return false;
    }
    if (tool.name === "rainbond_query_regions" && hasRegion && !wantsRegionList) {
      return false;
    }
    if (tool.name === "rainbond_query_apps" && hasTeam && hasRegion) {
      return false;
    }
    return true;
  });
}

const ALLOWED_APP_MUTABLE_TOOL_NAMES = new Set([
  "rainbond_check_yaml_app",
  "rainbond_check_helm_app",
  "rainbond_create_app_upgrade_record",
  "rainbond_create_app_version_snapshot",
  "rainbond_init_package_upload",
  "rainbond_upload_package_file",
  "rainbond_delete_package_upload",
  "rainbond_create_app_from_yaml",
  "rainbond_create_app_share_record",
  "rainbond_submit_app_share_info",
  "rainbond_giveup_app_share",
  "rainbond_delete_app_share_record",
  "rainbond_create_app_from_snapshot_version",
  "rainbond_create_gateway_rules",
  "rainbond_build_helm_app",
  "rainbond_close_apps",
  "rainbond_copy_app",
  "rainbond_delete_app",
  "rainbond_delete_app_version_snapshot",
  "rainbond_delete_app_version_rollback_record",
  "rainbond_execute_app_upgrade_record",
  "rainbond_deploy_app_upgrade_record",
  "rainbond_rollback_app_upgrade_record",
  "rainbond_rollback_app_version_snapshot",
  "rainbond_start_app_share_event",
  "rainbond_complete_app_share",
  "rainbond_install_app_model",
  "rainbond_install_app_by_market",
  "rainbond_upgrade_app",
]);
const ALLOWED_COMPONENT_MUTABLE_TOOL_NAMES = new Set([
  "rainbond_manage_component_envs",
  "rainbond_manage_component_connection_envs",
  "rainbond_manage_component_dependency",
  "rainbond_manage_component_ports",
  "rainbond_manage_component_storage",
  "rainbond_manage_component_autoscaler",
  "rainbond_manage_component_probe",
  "rainbond_horizontal_scale_component",
  "rainbond_vertical_scale_component",
  "rainbond_build_component",
  "rainbond_change_component_image",
  "rainbond_check_component",
  "rainbond_update_component_build_source",
  "rainbond_create_component",
  "rainbond_create_component_from_image",
  "rainbond_create_component_from_source",
  "rainbond_create_component_from_local_package",
  "rainbond_create_component_from_package",
  "rainbond_delete_component",
  "rainbond_operate_app",
]);
const ALLOWED_TEAM_MUTABLE_TOOL_NAMES = new Set([
  "rainbond_create_app",
  "rainbond_create_ai_engine_model_download",
  "rainbond_delete_ai_engine_team_model",
  "rainbond_create_ai_engine_instance",
  "rainbond_update_ai_engine_instance_state",
  "rainbond_delete_ai_engine_instance",
]);

export function filterMutableMcpToolsForActor(
  tools: McpToolDefinition[],
  actor: RequestActor | undefined
): McpToolDefinition[] {
  const mutableTools = filterMutableMcpTools(tools);
  if (isInternalFeishuSource(actor)) return mutableTools;

  return mutableTools.filter((tool) => {
    const policy = getMutableToolPolicy(tool.name);
    if (!policy) return false;
    return (
      policy.scope === "enterprise" ||
      ALLOWED_APP_MUTABLE_TOOL_NAMES.has(tool.name) ||
      ALLOWED_COMPONENT_MUTABLE_TOOL_NAMES.has(tool.name) ||
      ALLOWED_TEAM_MUTABLE_TOOL_NAMES.has(tool.name)
    );
  });
}

export function buildMcpAvailabilityPromptMessages(
  actor: RequestActor | undefined,
  availability: RainbondToolAvailability | undefined
): ChatMessage[] {
  if (availability?.consoleMcp.status !== "unavailable") {
    return [];
  }
  const isFeishu = isInternalFeishuSource(actor);
  const errorCode =
    typeof availability.consoleMcp.errorCode === "string" &&
    /^[a-z0-9_]{1,64}$/i.test(availability.consoleMcp.errorCode)
      ? availability.consoleMcp.errorCode
      : isFeishu
        ? "feishu_console_mcp_unavailable"
        : "console_mcp_unavailable";
  return [
    {
      role: "system",
      content: [
        "## Rainbond Console MCP 可用性",
        "",
        "Rainbond Console MCP 暂不可用，不能调用团队、应用、组件等平台工具。",
        isFeishu
          ? "Kubernetes 工具仍可使用，包括需要逐次人工审批的变更操作。"
          : "只能使用本轮实际可见的其他工具，不得猜测或虚构平台查询结果。",
        "必须明确告知用户这是 Console MCP 依赖故障，不要声称相关工具被上下文过滤、当前会话、团队或 Skill 过滤。",
        `诊断码：${errorCode}`,
      ].join("\n"),
    },
  ];
}

const SCHEDULED_TASK_OUTPUT_CONSTRAINT = [
  "## 定时任务输出约束",
  "",
  "当前 run 来自 AI 定时任务，不是可继续追问的普通对话窗口。最终输出只描述本次任务执行结果。",
  "",
  "必须遵守：",
  "1. 只回答本次操作或检查的结果、当前状态、关键证据和必要原因。",
  "2. 不要引导用户继续回复，不要写“需要我再检查吗”“是否要继续”“你可以稍后告诉我”等追问或下一步互动文案。",
  "3. 如果资源处于过渡状态，只说明“当前仍在启动/初始化/处理中，本次任务已完成到该状态”，不要要求用户稍后再问。",
  "4. 不输出 `<RB_SUGGESTED_ACTIONS>`，不生成可选方案卡片。",
].join("\n");

function buildScheduledTaskOutputConstraintMessages(
  sourceSystem: string | undefined
): ChatMessage[] {
  if (!isScheduledTaskSource(sourceSystem)) return [];
  return [
    {
      role: "system",
      content: SCHEDULED_TASK_OUTPUT_CONSTRAINT,
    },
  ];
}

export function sanitizeScheduledTaskAssistantContent(
  sourceSystem: string | undefined,
  content: string
): string {
  if (!isScheduledTaskSource(sourceSystem)) return content;
  const lines = content.split(/\r?\n/);
  const guidanceLinePattern =
    /(需要我.*(吗|？|\?)|是否需要.*|要不要.*|你可以.*(告诉我|回复|让我)|如果.*需要.*(告诉我|回复|再问)|请.*(回复|告诉我)|建议.*(稍等|稍后|之后|1-2\s*分钟|一两分钟).*(查看|检查|确认|再试))/i;
  const cleaned = lines
    .filter((line) => !guidanceLinePattern.test(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned || content.trim();
}

interface ServerLlmExecutorDeps {
  broker: SseBroker;
  eventPublisher: PersistedEventPublisher;
  llmClient?: ServerChatClient | null;
  llmConfigProvider?: (ctx?: {
    enterpriseId?: string;
  }) => Promise<LLMConfig>;
  queryToolClientFactory?: QueryToolClientFactory;
  requestApproval?: (input: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    pendingAction: PendingWorkflowAction;
    continuation?: PendingLlmContinuation;
    description: string;
    risk: RiskLevel;
    scope?: string;
  }) => Promise<void>;
  persistTurnHistory?: (input: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    messages: ChatMessage[];
  }) => Promise<void>;
  /**
   * P0-3 step 1. Optional override for tests; production resolves the
   * process-singleton via getRunAbortRegistry() at call time.
   */
  abortRegistry?: RunAbortRegistry;
  /**
   * P0-3 step 1. Hook called when an in-flight run is interrupted by
   * abort. Implementations should write the truncated priorTurnMessages
   * back to session storage and clear pendingLlmContinuation /
   * pendingWorkflowAction. Optional — when omitted the executor still
   * publishes the cancelled status event but does not persist truncation.
   */
  persistAbortTruncation?: (input: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    truncatedMessages: ChatMessage[];
    abortReason: AbortError["reason"];
  }) => Promise<void>;
  /**
   * Invoked when the main LLM expands a new skill via a `select_skill_*`
   * tool call. Implementations must persist the updated activeSkillIds
   * list into session.pendingWorkflowContinuation.activeSkillIds so the
   * expansion survives across runs (continuation, fresh user turn). The
   * executor still mutates the in-memory system prompt in the current
   * run so the LLM sees the new narrative on its next iteration; this
   * hook only owns durability.
   */
  persistSkillSelection?: (input: {
    actor: RequestActor;
    sessionId: string;
    runId?: string;
    activeSkillIds: string[];
  }) => Promise<void>;
}

export interface ExecuteServerLlmRunParams {
  actor: RequestActor;
  sessionId: string;
  runId: string;
  message: string;
  sessionContext?: Record<string, unknown>;
  continuation?: PendingLlmContinuation;
  /** Ordered list of skills whose narratives are active. First element is the router's pick; later elements are LLM-expanded via select_skill_*. */
  activeSkillIds?: string[];
  /** @deprecated pass activeSkillIds. When only this is supplied, treated as a single-element list. */
  currentSkillId?: string;
}

export type QueryToolClientFactory = (params: {
  actor: RequestActor;
  sessionId: string;
  runId?: string;
}) => Promise<RainbondQueryToolClient> | RainbondQueryToolClient;

interface QueryComponentsLookupResult {
  items?: Array<{
    service_id?: string;
    service_alias?: string;
    service_cname?: string;
  }>;
}

interface ComponentSummaryLookupResult {
  service?: {
    container_gpu?: number | null;
  };
}

interface AppDetailLookupResult {
  app?: Record<string, unknown>;
  bean?: Record<string, unknown>;
  group?: Record<string, unknown>;
  group_name?: string;
  app_name?: string;
  group_alias?: string;
}

function resolveInitialActiveSkillIds(
  params: ExecuteServerLlmRunParams
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const candidates = [
    ...(params.activeSkillIds || []),
    params.currentSkillId || "",
  ];
  for (const id of candidates) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Build the function-tool definitions advertised to the main LLM for
 * deep-dive expansion. Returns one `select_skill_<id>` tool per registered
 * skill that:
 *   - is mode==embedded (workspace skills like rainbond-project-init are
 *     CLI-only and excluded by the registry filter)
 *   - is not already in activeSkillIds (no point letting the LLM "expand"
 *     a skill whose narrative is already in the system prompt)
 */
export function buildDeepDiveSkillToolsForActor(
  activeSkillIds: string[],
  actor?: RequestActor,
  skills = getRegisteredSkills(),
  options: { kubernetesAvailable?: boolean } = {}
): ToolDefinition[] {
  const already = new Set(activeSkillIds);
  const candidates = skills.filter(
    (skill) =>
      skill.mode === "embedded" &&
      !already.has(skill.id) &&
      canActorUseSkill(actor, skill) &&
      !(
        skill.id === KUBERNETES_OPS_SKILL_ID &&
        options.kubernetesAvailable === false
      )
  );
  return candidates.map((skill) => ({
    type: "function" as const,
    function: {
      name: buildSkillToolName(skill.id),
      description: [
        `REQUIRED before MCP write tools in this skill's scope.`,
        `Loads the \`${skill.id}\` execution manual into the system prompt for the current task.`,
        skill.description,
        `If you call any MCP write tool covered by this skill (see GATED_WRITE_TOOLS_BY_SKILL on the server) without first calling this select_skill_*, the server will REJECT the write call with isError=true and force you to come back here. Do not skip this. Use the current active-skill list and system manual, not historical acknowledgements, to determine whether it is loaded.`,
      ].join(" "),
      parameters: {
        type: "object" as const,
        properties: {},
      },
    },
  }));
}

/**
 * Server-side enforcement of Iron Law 31 (rainbond-app-assistant): MCP write
 * tools that belong to a specialized skill's scope require that skill's
 * narrative to be loaded into the system prompt first. Without this gate,
 * the LLM happily writes about "loading bootstrap" in prose and then calls
 * rainbond_create_component_from_source without ever invoking
 * select_skill_rainbond-fullstack-bootstrap.
 *
 * Each entry maps an MCP tool name (the LLM is about to call) to the skill
 * id whose narrative MUST be in activeSkillIds. If the skill is absent, we
 * intercept the tool call and return an isError tool_output telling the LLM
 * to call select_skill_<id> first.
 *
 * Covers component creation and the AI Engine lifecycle. AI instance creation
 * additionally requires the recorded scenario/parameter plan before approval.
 */
const GATED_WRITE_TOOLS_BY_SKILL: Record<string, string> = {
  rainbond_create_ai_engine_instance: AI_SKILL,
  rainbond_create_ai_engine_model_download: AI_SKILL,
  rainbond_delete_ai_engine_team_model: AI_SKILL,
  rainbond_update_ai_engine_instance_state: AI_SKILL,
  rainbond_delete_ai_engine_instance: AI_SKILL,
  rainbond_create_component_from_source: "rainbond-fullstack-bootstrap",
  rainbond_create_component_from_image: "rainbond-fullstack-bootstrap",
  rainbond_create_component_from_package: "rainbond-fullstack-bootstrap",
  rainbond_create_component_from_local_package: "rainbond-fullstack-bootstrap",
  rainbond_create_component: "rainbond-fullstack-bootstrap",
};

function enforceSkillExpansionGate(
  toolName: string,
  activeSkillIds: string[],
  toolCallName: string
): RunLoopToolCallResult | null {
  const requiredSkillId = GATED_WRITE_TOOLS_BY_SKILL[toolName];
  if (!requiredSkillId) {
    return null;
  }
  if (activeSkillIds.includes(requiredSkillId)) {
    return null;
  }
  return {
    type: "tool_output",
    content: JSON.stringify({
      isError: true,
      error: `Iron Law 31 violation: cannot call '${toolName}' before loading the '${requiredSkillId}' execution manual.`,
      remediation: `Call select_skill_${requiredSkillId} FIRST (no parameters needed). After that tool returns its 'loaded_skill' ack, retry your original '${toolName}' call. The server enforces this gate so specialized lifecycle and deployment rules are loaded before a write.`,
      gated_tool: toolName,
      required_skill: requiredSkillId,
      currently_active_skills: [...activeSkillIds],
    }),
    toolName: toolCallName,
  };
}

/**
 * Per-run state for the source-profile gate. The marker flips to true the
 * first time `rainbond_get_project_source_profile` is invoked in this run,
 * whether the inspection succeeded or failed. A failed profile (e.g. private
 * repo, no manifest reachable) is a legitimate degradation path — the gate
 * only enforces that the LLM *tried* to fetch the profile before creating a
 * source component, never that the profile actually returned data.
 *
 * Scope rationale: the marker lives for the duration of a single run, mirroring
 * `activeSkillIds`/`mutableInvocationBudget` (both per-run locals in the run
 * scope). Unlike skill expansion — which the assistant persists across runs via
 * persistSkillSelection so the narrative survives continuations — re-running the
 * profile tool is cheap: the inspect tool has a server-side ~10-minute cache, so
 * a fresh run hitting the gate just re-fetches from cache. A per-run marker
 * keeps the gate stateless across runs/sessions and avoids threading new
 * durable state through the session store.
 */
export interface SourceProfileGateState {
  attempted: boolean;
}

export function createSourceProfileGateState(): SourceProfileGateState {
  return { attempted: false };
}

export interface SourceProfileRepeatCallGuardState {
  attemptsByEffectiveArgs: Map<string, number>;
}

export function createSourceProfileRepeatCallGuardState(): SourceProfileRepeatCallGuardState {
  return { attemptsByEffectiveArgs: new Map() };
}

const SOURCE_PROFILE_REPEAT_CALL_LIMIT = 2;

function normalizeSourceProfileArg(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function buildSourceProfileEffectiveArgsKey(args: {
  git_url?: unknown;
  ref?: unknown;
  subdirectory?: unknown;
  compose_file_path?: unknown;
}): string {
  return JSON.stringify({
    git_url: normalizeSourceProfileArg(args.git_url),
    ref: normalizeSourceProfileArg(args.ref),
    subdirectory: normalizeSourceProfileArg(args.subdirectory),
    compose_file_path: normalizeSourceProfileArg(args.compose_file_path),
  });
}

export function enforceSourceProfileRepeatCallGuard(
  guardState: SourceProfileRepeatCallGuardState,
  args: {
    git_url?: unknown;
    ref?: unknown;
    subdirectory?: unknown;
    compose_file_path?: unknown;
  },
  toolCallName: string
): RunLoopToolCallResult | null {
  const effectiveArgsKey = buildSourceProfileEffectiveArgsKey(args);
  const attempts = guardState.attemptsByEffectiveArgs.get(effectiveArgsKey) ?? 0;
  if (attempts >= SOURCE_PROFILE_REPEAT_CALL_LIMIT) {
    return {
      type: "tool_output",
      content: JSON.stringify({
        isError: true,
        error: `${INSPECT_PROJECT_SOURCE_TOOL_NAME} called repeatedly with the same effective arguments.`,
        remediation:
          "Stop calling rainbond_get_project_source_profile with these arguments. This tool returns compact profile evidence only; it cannot read raw docker-compose contents, arbitrary repository paths, or official deployment documentation. Summarize the capability mismatch to the user and ask for the missing descriptor or choose another supported evidence source.",
        tool_name: INSPECT_PROJECT_SOURCE_TOOL_NAME,
        attempts_so_far: attempts,
        limit: SOURCE_PROFILE_REPEAT_CALL_LIMIT,
        effective_args: JSON.parse(effectiveArgsKey),
        capability_mismatch:
          "The source-profile tool provides compact manifest-derived evidence, not raw file contents, arbitrary path reads, or official deployment docs lookup.",
      }),
      toolName: toolCallName,
    };
  }

  guardState.attemptsByEffectiveArgs.set(effectiveArgsKey, attempts + 1);
  return null;
}

const SOURCE_PROFILE_GATED_TOOL = "rainbond_create_component_from_source";

function isSourceProfileGateDisabled(): boolean {
  return (
    typeof process !== "undefined" &&
    (process.env?.COPILOT_SOURCE_PROFILE_GATE || "").toLowerCase() === "off"
  );
}

/**
 * Server-side hard gate: a source-based component must not be created before
 * the LLM has at least attempted to fetch the project source profile. Online
 * logs confirmed the LLM skips the "call rainbond_get_project_source_profile
 * first" rule once the skill module is lazy-loaded (the rule lives only in the
 * on-demand module), then repeatedly retries create calls with wrong branch /
 * missing parameters. This gate enforces the rule at the wire level so a
 * missing module read cannot bypass it.
 *
 * Only `rainbond_create_component_from_source` is gated — from_image /
 * from_package have no source repo to profile.
 */
export function enforceSourceProfileGate(
  toolName: string,
  gateState: SourceProfileGateState,
  toolCallName: string,
  gitUrl?: unknown
): RunLoopToolCallResult | null {
  if (toolName !== SOURCE_PROFILE_GATED_TOOL) {
    return null;
  }
  if (isSourceProfileGateDisabled()) {
    return null;
  }
  if (gateState.attempted) {
    return null;
  }
  const gitUrlHint =
    typeof gitUrl === "string" && gitUrl.trim()
      ? gitUrl.trim()
      : "<the git_url you are about to deploy>";
  return {
    type: "tool_output",
    content: JSON.stringify({
      isError: true,
      error: `Cannot call '${toolName}' before fetching the project source profile.`,
      remediation: `Call rainbond_get_project_source_profile FIRST with the same git_url you are about to deploy (e.g. ${gitUrlHint}). Use the profile to fill subdirectories, code_version (repo.defaultBranch), prefer_dockerfile_when_detected, ports and env keys, then retry this create call. The server enforces this gate because creating source components without the profile causes wrong-branch and wrong-parameter failures.`,
      gated_tool: toolName,
      required_tool: INSPECT_PROJECT_SOURCE_TOOL_NAME,
    }),
    toolName: toolCallName,
  };
}

/**
 * Server-side retry budget for component build-source field updates. Even
 * with Iron Law 30 in the app-assistant SKILL (which says 'on user-input
 * errors, stop and ask the user, do not guess parameters'), the LLM has
 * repeatedly violated it: first attempt fails → user gives a new value →
 * second attempt fails → LLM resumes guessing ('let me try without
 * subdirectories', 'let me try a common name'). The narrative-side rule
 * fires once but doesn't compound enough weight to block the second
 * violation. This gate enforces the budget at the wire level: after N
 * changes to the same field on the same service_id within the same
 * session, the gate rejects the call and forces the LLM to ask the user.
 *
 * Budget is 2 per session per (service_id, field). This allows: (1) the
 * initial parameter from user input + (2) one retry with a value the
 * user explicitly corrected. The 3rd attempt requires fresh user input
 * via prose.
 *
 * Key = `${tenantId}:${sessionId}:${serviceId}:${field}`. TTL prunes
 * abandoned sessions so the map doesn't grow unbounded.
 */
const BUILD_SOURCE_FIELD_BUDGET = 2;
const BUILD_SOURCE_RETRY_TTL_MS = 60 * 60 * 1000;
const TRACKED_BUILD_SOURCE_FIELDS = ["subdirectories", "git_url", "code_version"] as const;
type TrackedBuildSourceField = (typeof TRACKED_BUILD_SOURCE_FIELDS)[number];


// Per-run invocation budget for the most expensive mutable tools.
// Each invocation triggers heavy work (multi-minute build + a user
// authorization), so an LLM loop on slight env tweaks burns disproportionate
// user time. After the cap, the wire-level gate returns a synthesized
// "budget_exhausted" tool_output and instructs the LLM to escalate.
const BUDGETED_MUTABLE_TOOLS = new Set<string>([
  "rainbond_build_component",
  "rainbond_create_component_from_source",
  "rainbond_update_component_build_source",
]);
const MUTABLE_INVOCATION_BUDGET_LIMIT = 2;


export class ServerLlmExecutor {
  private readonly clientResolver: ServerChatClientResolver;

  // Per-session counter of how many times the LLM has called
  // rainbond_update_component_build_source on each service_id changing
  // each tracked field (subdirectories / git_url / code_version). See
  // BUILD_SOURCE_FIELD_BUDGET above for why this gate exists.
  private readonly buildSourceFieldChangeCount = new Map<
    string,
    { count: number; updatedAt: number }
  >();

  // TTL cache for server-side enrichment MCP lookups
  // (resolveServiceIdCandidate / resolveAppDisplayNameInput). The LLM
  // doesn't call these — they run BEFORE every component-scoped write
  // tool call to normalize service_id / fill group_name. Without this
  // cache a single run with N write calls fires N × query_components and
  // N × get_app_detail with identical args, drowning real LLM traffic in
  // log noise and adding RTT. Key = `${toolName}:${argsHash}`. 30s TTL
  // is long enough to span a full update→check→build sequence and short
  // enough that a user-driven scope change clears stale data.
  private readonly enrichmentResultCache = new Map<
    string,
    { value: unknown; expiresAt: number }
  >();
  private static readonly ENRICHMENT_CACHE_TTL_MS = 30 * 1000;
  private static readonly ENRICHMENT_CACHE_MAX_ENTRIES = 200;

  constructor(private readonly deps: ServerLlmExecutorDeps) {
    this.clientResolver = createServerChatClientResolver({
      llmClient: deps.llmClient,
      llmConfigProvider: deps.llmConfigProvider,
    });
  }

  private pruneExpiredBuildSourceCounters(now: number): void {
    for (const [key, value] of this.buildSourceFieldChangeCount) {
      if (now - value.updatedAt > BUILD_SOURCE_RETRY_TTL_MS) {
        this.buildSourceFieldChangeCount.delete(key);
      }
    }
  }

  private getEnrichmentCached<T>(
    toolName: string,
    args: Record<string, unknown>
  ): T | undefined {
    const key = `${toolName}:${JSON.stringify(args || {})}`;
    const entry = this.enrichmentResultCache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.enrichmentResultCache.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  private setEnrichmentCached<T>(
    toolName: string,
    args: Record<string, unknown>,
    value: T
  ): void {
    const key = `${toolName}:${JSON.stringify(args || {})}`;
    this.enrichmentResultCache.set(key, {
      value,
      expiresAt: Date.now() + ServerLlmExecutor.ENRICHMENT_CACHE_TTL_MS,
    });
    if (
      this.enrichmentResultCache.size > ServerLlmExecutor.ENRICHMENT_CACHE_MAX_ENTRIES
    ) {
      const now = Date.now();
      for (const [k, v] of this.enrichmentResultCache) {
        if (now > v.expiresAt) {
          this.enrichmentResultCache.delete(k);
        }
      }
    }
  }

  private buildSourceFieldCounterKey(
    tenantId: string,
    sessionId: string,
    serviceId: string,
    field: TrackedBuildSourceField
  ): string {
    return `${tenantId}:${sessionId}:${serviceId}:${field}`;
  }

  /**
   * Returns the current change count for a (service, field) pair without
   * mutating it. Used by the gate to decide whether to reject. Mutation
   * happens after the gate decides to allow.
   */
  private peekBuildSourceFieldCount(
    tenantId: string,
    sessionId: string,
    serviceId: string,
    field: TrackedBuildSourceField
  ): number {
    return (
      this.buildSourceFieldChangeCount.get(
        this.buildSourceFieldCounterKey(tenantId, sessionId, serviceId, field)
      )?.count || 0
    );
  }

  private incrementBuildSourceFieldCount(
    tenantId: string,
    sessionId: string,
    serviceId: string,
    field: TrackedBuildSourceField
  ): void {
    const now = Date.now();
    this.pruneExpiredBuildSourceCounters(now);
    const key = this.buildSourceFieldCounterKey(
      tenantId,
      sessionId,
      serviceId,
      field
    );
    const existing = this.buildSourceFieldChangeCount.get(key);
    this.buildSourceFieldChangeCount.set(key, {
      count: (existing?.count || 0) + 1,
      updatedAt: now,
    });
  }

  /**
   * Fix B2 / Iron Law 36: refuse create/update_component_build_source
   * when the LLM-supplied `git_url` does not appear verbatim somewhere
   * in the current run's conversation history. Without this, the LLM
   * has been observed taking a user prompt like
   *   "帮我部署 https://gitee.com/rainbond/sourcecode-examples 的 java-maven-demo"
   * and silently rewriting git_url to
   *   "https://gitee.com/mirrors_123/java-maven-demo.git"
   * — i.e., hallucinating an entirely different owner from training
   * knowledge based on the project name. The gate accepts any URL the
   * user typed (matched against all user messages) and any URL the
   * server returned via a prior tool result (matched against assistant /
   * tool messages from the same run), but rejects pure inventions.
   */
  private enforceUserProvidedUrlVerbatim(
    toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number],
    toolInput: Record<string, unknown>,
    messages: Array<{ role?: string; content?: unknown }>
  ): RunLoopToolCallResult | null {
    const toolName = toolCall.function.name;
    if (
      toolName !== "rainbond_create_component_from_source" &&
      toolName !== "rainbond_update_component_build_source"
    ) {
      return null;
    }
    const rawGitUrl =
      typeof toolInput.git_url === "string" ? toolInput.git_url.trim() : "";
    if (!rawGitUrl) return null;

    // Strip query / fragment so a server-injected ?dir=... or LLM-added
    // refspec doesn't defeat the substring check. The host + owner +
    // repo segments are what we care about.
    const gitUrlNorm = rawGitUrl
      .replace(/^https?:\/\//i, "")
      .replace(/\.git(\?|$)/i, "$1")
      .replace(/[?#].*$/, "")
      .replace(/\/+$/, "")
      .toLowerCase();

    if (!gitUrlNorm) return null;

    const haystack = messages
      .map((m) => (typeof m.content === "string" ? m.content : ""))
      .join("\n")
      .toLowerCase();

    if (haystack.includes(gitUrlNorm)) return null;

    // Allow a slightly relaxed match against host + first path segment
    // (e.g. `gitee.com/rainbond`) so a user who typed the parent URL but
    // not every subdirectory variant still passes.
    const hostAndOwner = gitUrlNorm.split("/").slice(0, 2).join("/");
    if (
      hostAndOwner &&
      hostAndOwner.includes("/") &&
      haystack.includes(hostAndOwner)
    ) {
      return null;
    }

    return {
      type: "tool_output",
      content: JSON.stringify({
        isError: true,
        error: `Iron Law 36: git_url '${rawGitUrl}' was not provided by the user in this session. The host+owner '${hostAndOwner}' did not appear in any user message or prior tool result.`,
        remediation: `Refusing to call ${toolName} with a URL the LLM invented or guessed. The LLM has been observed rewriting user-provided URLs based on training knowledge (e.g. replacing 'gitee.com/rainbond/sourcecode-examples' with 'gitee.com/mirrors_123/java-maven-demo.git' because the component is called java-maven-demo). DO NOT do this. Use exactly the git URL the user typed, character-for-character. If the user's URL appears incomplete or wrong, ASK the user to confirm or re-provide it. Never auto-complete from training data, never change the owner/repo path, never append .git or alter the host.`,
        gated_field: "git_url",
        llm_supplied_value: rawGitUrl,
        host_and_owner_checked: hostAndOwner,
      }),
      toolName,
    };
  }

  private enforceBuildSourceRetryBudget(
    executeParams: ExecuteServerLlmRunParams,
    toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number],
    toolInput: Record<string, unknown>
  ): RunLoopToolCallResult | null {
    if (toolCall.function.name !== "rainbond_update_component_build_source") {
      return null;
    }
    const serviceId =
      typeof toolInput.service_id === "string" ? toolInput.service_id : "";
    if (!serviceId) return null;

    const tenantId = executeParams.actor.tenantId;
    const sessionId = executeParams.sessionId;
    for (const field of TRACKED_BUILD_SOURCE_FIELDS) {
      const value = toolInput[field];
      // Only count fields the LLM actively set in this call. Undefined or
      // empty values don't represent a change attempt.
      if (value === undefined || value === null || value === "") {
        continue;
      }
      const current = this.peekBuildSourceFieldCount(
        tenantId,
        sessionId,
        serviceId,
        field
      );
      if (current >= BUILD_SOURCE_FIELD_BUDGET) {
        return {
          type: "tool_output",
          content: JSON.stringify({
            isError: true,
            error: `Iron Law 30 retry budget exhausted: '${field}' on service_id=${serviceId} has already been changed ${current} times in this session.`,
            remediation: `Stop retrying parameter values. The repeated failure means the user's input for '${field}' is wrong and the LLM cannot fix it by guessing. You MUST stop and ask the user in prose for the correct value — list the values you've already tried plus their error messages, and request the user check the actual remote repository / branch / credentials. Do NOT call rainbond_update_component_build_source again for this field on this service in this session. Do NOT call rainbond_delete_component followed by rainbond_create_component_from_source to bypass this budget; the service_cname accumulator catches that pattern via Iron Law 30.`,
            gated_tool: toolCall.function.name,
            gated_field: field,
            service_id: serviceId,
            attempts_so_far: current,
            budget: BUILD_SOURCE_FIELD_BUDGET,
          }),
          toolName: toolCall.function.name,
        };
      }
      // Allowed for this field; record the attempt.
      this.incrementBuildSourceFieldCount(
        tenantId,
        sessionId,
        serviceId,
        field
      );
    }
    return null;
  }

  async execute(
    params: ExecuteServerLlmRunParams
  ): Promise<ServerLlmExecutionOutcome> {
    const llmClient = await this.clientResolver.resolve({
      enterpriseId: params.actor.enterpriseId,
      sourceSystem: params.actor.sourceSystem,
    });
    if (!llmClient) {
      return "unavailable";
    }

    // P0-3 step 1: register run with the abort registry so the HTTP abort
    // endpoint can flip cancel_requested + signal the AbortController. The
    // signal is forwarded into LLM and MCP fetch via options.signal.
    const registry = this.resolveAbortRegistry();
    const abortController = registry?.register(params.runId, params.actor.tenantId);
    const abortSignal = abortController?.signal;
    let abortStreamingMessages: ChatMessage[] | null = null;
    // State is declared in the outer scope so the AbortError catch can
    // read messages for the truncation protocol.
    let stateRef: RunExecutionState | null = null;
    try {
    const mcpToolContext = await this.resolveMcpToolContext(params);
    // activeSkillIds is mutated when the LLM expands a new skill via
    // select_skill_*. It feeds buildTools (excluding already-loaded skills
    // from the select_skill_* tool list) and the system prompt rebuild that
    // happens after each expansion.
    const kubernetesAvailable = [
      ...mcpToolContext.readOnlyDefinitions,
      ...mcpToolContext.mutableDefinitions,
    ].some((tool) => isKubernetesToolName(tool.name));
    const excludedSkillIds = kubernetesAvailable
      ? []
      : [KUBERNETES_OPS_SKILL_ID];
    const activeSkillIds: string[] = resolveInitialActiveSkillIds(params).filter(
      (skillId) => {
        const skill = getRegisteredSkill(skillId);
        if (!skill || !canActorUseSkill(params.actor, skill)) return false;
        return skill.id !== KUBERNETES_OPS_SKILL_ID || kubernetesAvailable;
      }
    );
    const tools = this.buildTools(
      mcpToolContext.readOnlyDefinitions,
      mcpToolContext.mutableDefinitions,
      activeSkillIds,
      params.actor,
      { kubernetesAvailable }
    );
    const toolResultCache = new Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >();
    const pollingGuardState = createPollingGuardState();
    // Wire-level retry budget for high-cost mutable tools. Map key is
    // `<toolName>:<service_id>`; value is invocation count within this run.
    // When a tool exceeds its budget, the call is intercepted and a
    // synthesized 'budget exhausted' result is returned to the LLM,
    // forcing it to escalate (code_or_build_handoff_needed) instead of
    // looping on the same operation with slightly-tweaked parameters.
    const mutableInvocationBudget = new Map<string, number>();
    // Per-run marker: flips true once the source-profile inspect tool runs
    // (success or failure). Gates source-component creation — see
    // enforceSourceProfileGate.
    const sourceProfileGateState = createSourceProfileGateState();
    const sourceProfileRepeatCallGuardState =
      createSourceProfileRepeatCallGuardState();
    // 轮次预算治理：per-run mutating 去重守卫 + get_current_user 缓存。
    // 已知边界：这里的 "per-run" 实际是 per-execute()——审批门控工具经
    // copilot-controller 的审批续跑路径重新进入 execute() 时守卫状态是空的，
    // 跨审批边界的重复 mutating 调用不受本守卫保护（由 completedMutationTargets
    // 持久化机制负责，目前仅覆盖删除类；泛化到全部 mutating 工具见 backlog）。
    const mutatingCallGuardState = createMutatingCallGuardState();
    const currentUserCacheState = createCurrentUserCacheState();
    const maxAnalysisRounds = resolveMaxAnalysisRounds();
    let lastStreamedAssistantMessageId: string | null = null;
    const state = await this.createExecutionState({
      ...params,
      activeSkillIds,
      excludedSkillIds,
      mcpAvailabilityMessages: buildMcpAvailabilityPromptMessages(
        params.actor,
        mcpToolContext.availability
      ),
    });
    stateRef = state;
    logWorkflowDebug("llm_executor.run.start", {
      runId: params.runId,
      currentSkillId: params.currentSkillId,
      readOnlyToolCount: mcpToolContext.readOnlyDefinitions.length,
      mutableToolCount: mcpToolContext.mutableDefinitions.length,
      maxAnalysisRounds,
      maxAnalysisRoundsIsDefault:
        maxAnalysisRounds === DEFAULT_MAX_ANALYSIS_ROUNDS,
    });
    const chatFn = async (
      messages: ChatMessage[],
      toolDefinitions?: ToolDefinition[]
    ): Promise<ChatCompletionResponse> => {
        // Use one current, permission-filtered skill set for manuals, tools,
        // and the near-user reminder. Historical loaded_skill acks are not state.
        const permitted = activeSkillIds.filter(id => {
          const skill = getRegisteredSkill(id);
          return skill?.mode === "embedded" && canActorUseSkill(params.actor, skill) &&
            !excludedSkillIds.includes(id);
        });
        activeSkillIds.splice(0, activeSkillIds.length, ...permitted);
        toolDefinitions = this.buildTools(
          mcpToolContext.readOnlyDefinitions, mcpToolContext.mutableDefinitions,
          activeSkillIds, params.actor, {kubernetesAvailable}
        );
        const baseIndex = messages.findIndex(isRefreshableBaseSystemMessage);
        const freshBase = await buildServerSystemPrompt({activeSkillIds, excludedSkillIds});
        if (baseIndex >= 0) messages[baseIndex] = {role: "system", content: freshBase};
        else messages.unshift({role: "system", content: freshBase});
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m.role === "system" && (m.content?.startsWith("[Context anchor") || m.content?.startsWith("[Follow-up turn]"))) messages.splice(i, 1);
        }
        const reminder = buildSessionContextReminderMessage(params.sessionContext, {activeSkillIds});
        if (reminder) {
          const lastUserIndex = messages.map(m => m.role).lastIndexOf("user");
          messages.splice(lastUserIndex >= 0 ? lastUserIndex : messages.length, 0, reminder);
        }
        logWorkflowDebug("llm_executor.iteration.start", {
          runId: params.runId,
          iteration: state.iteration,
          messageCount: messages.length,
          toolCount: toolDefinitions?.length ?? 0,
        });
        const streamChat =
          typeof llmClient.streamChat === "function"
            ? llmClient.streamChat.bind(llmClient)
            : undefined;
        const shouldStream =
          typeof streamChat === "function" &&
          !isScheduledTaskSource(params.actor.sourceSystem);
        if (!shouldStream) {
          const response = await llmClient.chat(messages, toolDefinitions, {
            signal: abortSignal,
          });
          const content = response.content || "";
          const reasoningContent = response.reasoning_content || "";
          if (content || reasoningContent) {
            const messageId = createServerId("msg");
            await this.publishAssistantMessageStarted(params, messageId);
            if (reasoningContent) {
              await this.publishAssistantReasoningStarted(params, messageId);
              await this.publishAssistantReasoningDelta(
                params,
                messageId,
                reasoningContent
              );
              await this.publishAssistantReasoningCompleted(
                params,
                messageId,
                reasoningContent
              );
            }
            if (content) {
              await this.publishAssistantMessageDelta(params, messageId, content);
            }
            await this.publishAssistantMessageCompleted(
              params,
              messageId,
              content || reasoningContent
            );
            if (!response.tool_calls || response.tool_calls.length === 0) {
              lastStreamedAssistantMessageId = messageId;
            }
          }
          return response;
        }

        let streamedMessageId = "";
        let streamedContent = "";
        let streamedReasoningContent = "";
        let reasoningEmitted = false;
        const ensureMessageId = async () => {
          if (!streamedMessageId) {
            streamedMessageId = createServerId("msg");
            await this.publishAssistantMessageStarted(
              params,
              streamedMessageId
            );
          }
        };
        let response: ChatCompletionResponse;
        try {
          response = await streamChat(
            messages,
            toolDefinitions,
            async (chunk) => {
              if (!chunk) {
                return;
              }
              streamedContent += chunk;
              await ensureMessageId();
              await this.publishAssistantMessageDelta(
                params,
                streamedMessageId,
                chunk
              );
            },
            async (reasoningChunk) => {
              if (!reasoningChunk) {
                return;
              }
              streamedReasoningContent += reasoningChunk;
              await ensureMessageId();
              if (!reasoningEmitted) {
                reasoningEmitted = true;
                await this.publishAssistantReasoningStarted(
                  params,
                  streamedMessageId
                );
              }
              await this.publishAssistantReasoningDelta(
                params,
                streamedMessageId,
                reasoningChunk
              );
            },
            { signal: abortSignal }
          );
        } catch (err) {
          // If the stream was aborted mid-flight, snapshot the partial
          // assistant content so the outer abort handler can flag it
          // with `_partial` for the truncation protocol.
          if (
            abortSignal?.aborted &&
            (streamedContent || streamedReasoningContent)
          ) {
            abortStreamingMessages = [
              ...state.messages,
              {
                role: "assistant",
                content: streamedContent || null,
                reasoning_content: streamedReasoningContent || null,
                _partial: true,
              },
            ];
          }
          throw err;
        }

        if (streamedMessageId) {
          if (reasoningEmitted) {
            const completedReasoning =
              typeof response.reasoning_content === "string" &&
              response.reasoning_content
                ? response.reasoning_content
                : streamedReasoningContent;
            await this.publishAssistantReasoningCompleted(
              params,
              streamedMessageId,
              completedReasoning
            );
          }
          const completedContent =
            typeof response.content === "string" && response.content
              ? response.content
              : streamedContent;
          if (streamedContent && !response.content) {
            response = {
              ...response,
              content: streamedContent,
            };
          }
          await this.publishAssistantMessageCompleted(
            params,
            streamedMessageId,
            completedContent
          );

          if (!response.tool_calls || response.tool_calls.length === 0) {
            lastStreamedAssistantMessageId = streamedMessageId;
          }
        }

        return response;
    };
    const result = await advanceRunLoop({
      state,
      tools,
      chat: chatFn,
      // 一轮 = 一次 LLM 调用 + 紧随的 1~N 个工具调用。多组件编排（如一次性
      // 部署 dify 这类 45+ 次工具调用的任务）天然需要大量轮次，旧上限 30 会
      // 把建到一半的编排掐断。默认提到 60（见 round-budget-config.ts），并可
      // 用 COPILOT_MAX_ANALYSIS_ROUNDS 覆盖。撞限不再返回固定文案，而是触发
      // 收尾轮输出进度快照（见下方 wrap-up 逻辑）。
      maxIterations: maxAnalysisRounds,
      // 哨兵值：与 ROUND_BUDGET_FALLBACK_MESSAGE 一致，便于撞限检测时识别
      // "确实是被轮次上限截断"（而非 LLM 自然停下）。
      maxIterationsFinalOutput: ROUND_BUDGET_FALLBACK_MESSAGE,
      handleToolCall: async (loopParams) => {
        const toolName = loopParams.toolCall.function.name;
        const expandedSkillId = parseSkillIdFromToolName(toolName);
        if (expandedSkillId) {
          return this.handleSkillExpansionToolCall({
            executeParams: params,
            loopParams,
            expandedSkillId,
            activeSkillIds,
            kubernetesAvailable,
            excludedSkillIds,
          });
        }
        if (toolName === INSPECT_PROJECT_SOURCE_TOOL_NAME) {
          return this.handleInspectProjectSourceToolCall(
            params,
            loopParams,
            sourceProfileGateState,
            sourceProfileRepeatCallGuardState
          );
        }
        if (toolName === AI_PLAN_TOOL) {
          const plan = prepareAiDeployment(
            JSON.parse(loopParams.toolCall.function.arguments || "{}"),
            loopParams.state.messages,
            activeSkillIds,
            mcpToolContext.byName.get(AI_CREATE_TOOL)
          );
          return { type: "tool_output", toolName, content: JSON.stringify(plan) };
        }
        if (toolName === READ_SKILL_MODULE_TOOL_NAME) {
          return this.handleReadSkillModuleToolCall(params, loopParams);
        }
        const gated = enforceSkillExpansionGate(
          toolName,
          activeSkillIds,
          loopParams.toolCall.function.name
        );
        if (gated) {
          logWorkflowDebug("llm_executor.gate_violation", {
            runId: params.runId,
            toolName,
            activeSkillIds: [...activeSkillIds],
            required: GATED_WRITE_TOOLS_BY_SKILL[toolName],
          });
          return gated;
        }
        const parsedArgsForBudget = (() => {
          try {
            return JSON.parse(loopParams.toolCall.function.arguments || "{}");
          } catch {
            return {};
          }
        })();
        const sourceProfileGated = enforceSourceProfileGate(
          toolName,
          sourceProfileGateState,
          loopParams.toolCall.function.name,
          (parsedArgsForBudget as Record<string, unknown>).git_url
        );
        if (sourceProfileGated) {
          logWorkflowDebug("llm_executor.source_profile_gate_violation", {
            runId: params.runId,
            toolName,
            gitUrl: (parsedArgsForBudget as Record<string, unknown>).git_url,
          });
          return sourceProfileGated;
        }
        const budgetGated = this.enforceBuildSourceRetryBudget(
          params,
          loopParams.toolCall,
          parsedArgsForBudget as Record<string, unknown>
        );
        if (budgetGated) {
          logWorkflowDebug("llm_executor.build_source_retry_exhausted", {
            runId: params.runId,
            toolName,
            args: parsedArgsForBudget,
          });
          return budgetGated;
        }
        const verbatimGated = this.enforceUserProvidedUrlVerbatim(
          loopParams.toolCall,
          parsedArgsForBudget as Record<string, unknown>,
          loopParams.state.messages
        );
        if (verbatimGated) {
          logWorkflowDebug("llm_executor.git_url_verbatim_violation", {
            runId: params.runId,
            toolName,
            llmSuppliedGitUrl:
              (parsedArgsForBudget as Record<string, unknown>).git_url,
          });
          return verbatimGated;
        }
        return this.handleRunLoopToolCall({
          executeParams: params,
          loopParams,
          mcpToolContext,
          toolResultCache,
          pollingGuardState,
          mutableInvocationBudget,
          mutatingCallGuardState,
          currentUserCacheState,
          abortSignal,
        });
      },
      checkAborted: registry
        ? () => registry.checkAborted(params.runId, params.actor.tenantId)
        : undefined,
    });

    if (result.nextStep.type === "interruption") {
      if (!this.deps.requestApproval) {
        throw new Error("requestApproval callback is required for protected tools");
      }

      const pendingApproval = result.pendingApprovals[0];
      if (!pendingApproval) {
        return "interrupted";
      }

      await this.deps.requestApproval({
        actor: params.actor,
        sessionId: params.sessionId,
        runId: params.runId,
        pendingAction: toPendingWorkflowActionFromRunApproval(pendingApproval),
        continuation: {
          iteration: result.iteration,
          messages: cloneChatMessages(result.messages),
        },
        description:
          pendingApproval.description || `执行 ${pendingApproval.toolName}`,
        risk: pendingApproval.risk,
        scope: pendingApproval.scope,
      });
      // The approval resumer is now the only owner allowed to continue and
      // settle this run. This remains true when a policy approves immediately.
      return "interrupted";
    }

    if (result.nextStep.type === "failed") {
      throw new Error(result.finalOutput || "Run loop failed");
    }

    // 轮次预算治理 - 撞限收尾轮。当 run 确实是被轮次上限截断（迭代数已达上限
    // 且 finalOutput 落到哨兵文案）时，追加一次禁用工具的 LLM 调用，让它输出
    // "已完成 / 待办 / 如何继续"三段进度快照，替换原固定文案作为本轮最终回复。
    // 收尾自身失败会在 runWrapUpTurn 内回退到固定文案，不会搞挂整个 run。
    if (
      result.nextStep.type === "final_output" &&
      result.iteration >= maxAnalysisRounds &&
      result.finalOutput === ROUND_BUDGET_FALLBACK_MESSAGE
    ) {
      logWorkflowDebug("llm_executor.round_budget.wrap_up.start", {
        runId: params.runId,
        iteration: result.iteration,
        maxAnalysisRounds,
      });
      // 收尾轮必须用自己的消息气泡：清掉主循环残留的 streamed message id，
      // 否则非流式客户端下 publishAssistantMessage 会复用旧 id、原地覆盖上一条可见消息。
      // 流式路径中 chatFn 会在收尾轮内重新填入收尾自己的 id，去重逻辑不受影响。
      lastStreamedAssistantMessageId = null;
      const wrapUpText = await runWrapUpTurn({
        messages: cloneChatMessages(result.messages),
        chat: (messages) => chatFn(messages, undefined),
      });
      result.finalOutput = wrapUpText;
      logWorkflowDebug("llm_executor.round_budget.wrap_up.done", {
        runId: params.runId,
        degraded: wrapUpText === ROUND_BUDGET_FALLBACK_MESSAGE,
      });
    }

    const summaryMessages =
      result.messages.length > 0 &&
      result.messages[result.messages.length - 1].role === "assistant" &&
      !result.messages[result.messages.length - 1].tool_calls
        ? result.messages.slice(0, -1)
        : result.messages;
    const synthesizedSummary = this.buildAssistantSummaryFromToolResults(
      summaryMessages,
      params.message
    );
    const content = this.mergeAssistantContentWithToolResults(
      result.finalOutput || "",
      synthesizedSummary
    ) ||
      "我已经完成当前分析，但没有生成额外回复。";
    const suggestedActions = extractSuggestedActionsFromText(content);
    const visibleContent =
      suggestedActions
        ? (
            suggestedActions.mainContent ||
            "已生成后续建议，请直接点击下面的方案。"
          )
        : content;

    await this.publishAssistantMessage(
      params,
      visibleContent,
      lastStreamedAssistantMessageId || undefined
    );
    await this.publishSuggestedActions(params, suggestedActions);
    if (this.deps.persistTurnHistory) {
      try {
        await this.deps.persistTurnHistory({
          actor: params.actor,
          sessionId: params.sessionId,
          runId: params.runId,
          messages: cloneChatMessages(result.messages),
        });
      } catch (error) {
        logWorkflowDebug("llm_executor.persist_turn_history_error", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    await this.publishRunStatus(params, "done");
    logWorkflowDebug("llm_executor.run.complete", {
      runId: params.runId,
      iterations: state.iteration,
      status: state.status,
      finalOutputChars: (state.finalOutput || "").length,
    });
    return "completed";
    } catch (error) {
      if (isAbortError(error)) {
        // P0-3 step 1: cooperative cancellation. Run truncation protocol,
        // persist truncated priorTurnMessages + clear pending state,
        // publish 'cancelled' SSE, and return success (NOT terminal failure).
        await this.handleAbortError(params, error, stateRef, abortStreamingMessages);
        return "completed";
      }
      // Terminal run failure. Log to stdout so transport-level errors —
      // notably undici "fetch failed" from the LLM provider streamChat call —
      // are debuggable in pod logs instead of only surfacing to the UI.
      // (logWorkflowDebug is gated behind COPILOT_DEBUG_WORKFLOW, so without
      // this an LLM-call failure leaves no trace in normal logs.)
      console.error(
        `[llm-executor] run ${params.runId} terminal error: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      // Best-effort: persist the turn's accumulated messages before failing.
      // Without this, every tool call the run already completed (including
      // successful mutating calls like component creation) vanishes from
      // history, and the next "继续" turn re-derives the plan from scratch —
      // duplicating components it can no longer see. truncateOnAbort strips
      // the trailing orphan tool_calls so the persisted history stays valid
      // for OpenAI-compatible providers.
      await this.persistMessagesOnTerminalFailure(params, stateRef);
      // Thrown error is a terminal outcome for this run.
      throw error;
    } finally {
      // Always release the local AbortController slot regardless of outcome.
      if (registry) {
        registry.unregister(params.runId, params.actor.tenantId);
      }
    }
  }

  private resolveAbortRegistry(): RunAbortRegistry | undefined {
    if (this.deps.abortRegistry) return this.deps.abortRegistry;
    try {
      return getRunAbortRegistry();
    } catch {
      // Registry not initialized in this context (legacy tests).
      return undefined;
    }
  }

  // Mirror of handleAbortError's persistence for terminal (non-abort) run
  // failures: strip orphan tool_calls from the tail and write the turn's
  // messages so completed tool work survives into the next turn. Never
  // throws — persistence failure must not mask the original error.
  private async persistMessagesOnTerminalFailure(
    params: ExecuteServerLlmRunParams,
    state: RunExecutionState | null
  ): Promise<void> {
    if (!this.deps.persistTurnHistory) return;
    const messages = state?.messages ?? [];
    if (messages.length === 0) return;
    try {
      const truncated = truncateOnAbort(
        cloneChatMessages(messages),
        "during_tool"
      );
      await this.deps.persistTurnHistory({
        actor: params.actor,
        sessionId: params.sessionId,
        runId: params.runId,
        messages: truncated,
      });
    } catch (persistErr) {
      logWorkflowDebug("llm_executor.persist_terminal_failure_error", {
        error:
          persistErr instanceof Error ? persistErr.message : String(persistErr),
      });
    }
  }

  private async handleAbortError(
    params: ExecuteServerLlmRunParams,
    error: AbortError,
    state: RunExecutionState | null,
    streamingMessages: ChatMessage[] | null
  ): Promise<void> {
    // Choose the message-list source: if streaming was interrupted, use
    // the snapshot that includes the partial assistant marker; otherwise
    // use the run-loop's current messages.
    const sourceMessages = streamingMessages
      ? streamingMessages
      : state?.messages ?? [];
    const reason: AbortError["reason"] =
      streamingMessages && error.reason !== "during_stream"
        ? "during_stream"
        : error.reason;
    const truncated = truncateOnAbort(
      cloneChatMessages(sourceMessages),
      reason
    );
    // Strip runtime-only `_partial` markers before persisting.
    const persistable = truncated.map((m) => {
      const next = { ...m };
      delete (next as { _partial?: boolean })._partial;
      return next;
    });
    if (this.deps.persistAbortTruncation) {
      try {
        await this.deps.persistAbortTruncation({
          actor: params.actor,
          sessionId: params.sessionId,
          runId: params.runId,
          truncatedMessages: persistable,
          abortReason: reason,
        });
      } catch (persistErr) {
        logWorkflowDebug("llm_executor.persist_abort_truncation_error", {
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
        });
      }
    }
    try {
      await this.publishRunStatus(params, "cancelled");
    } catch (pubErr) {
      logWorkflowDebug("llm_executor.publish_cancelled_error", {
        error: pubErr instanceof Error ? pubErr.message : String(pubErr),
      });
    }
    logWorkflowDebug("llm_executor.run.cancelled", {
      runId: params.runId,
      reason,
      messageCount: persistable.length,
    });
  }

  private async createExecutionState(
    params: ExecuteServerLlmRunParams & {
      activeSkillIds?: string[];
      excludedSkillIds?: string[];
      mcpAvailabilityMessages?: ChatMessage[];
    }
  ): Promise<RunExecutionState> {
    const state = createRunExecutionState({
      runId: params.runId,
      sessionId: params.sessionId,
      tenantId: params.actor.tenantId,
      initialMessage: params.message,
    });

    if (params.continuation?.messages) {
      // Continuation path: clone prior messages but rebuild the base prompt and
      // refresh session-context messages. Otherwise license state and context
      // captured on the first turn can remain visible after either one changes.
      const cloned = cloneChatMessages(params.continuation.messages);
      const isStaleSessionContext = (m: ChatMessage) =>
        m.role === "system" &&
        typeof m.content === "string" &&
        (m.content.startsWith("## Current Session Context") ||
          m.content.startsWith("[Context anchor") ||
          m.content.startsWith("[Follow-up turn]") ||
          m.content.startsWith("## 定时任务输出约束") ||
          m.content.startsWith("## Rainbond Console MCP 可用性"));
      const withoutStale = cloned.filter((m) => !isStaleSessionContext(m));
      const freshBaseSystemPrompt = await buildServerSystemPrompt({
        activeSkillIds: params.activeSkillIds,
        currentSkillId: params.currentSkillId,
        excludedSkillIds: params.excludedSkillIds,
      });
      const staleBaseSystemIdx = withoutStale.findIndex(
        isRefreshableBaseSystemMessage
      );
      if (staleBaseSystemIdx >= 0) {
        withoutStale[staleBaseSystemIdx] = {
          role: "system",
          content: freshBaseSystemPrompt,
        };
      } else {
        withoutStale.unshift({
          role: "system",
          content: freshBaseSystemPrompt,
        });
      }
      const freshContext = buildSessionContextPromptMessages(
        params.sessionContext
      ) as ChatMessage[];
      const scheduledTaskOutputConstraint =
        buildScheduledTaskOutputConstraintMessages(params.actor.sourceSystem);
      // Insert fresh sessionContext right after the base system prompt (index 0)
      // so the original ordering is preserved.
      const baseSystemIdx = withoutStale.findIndex((m) => m.role === "system");
      const insertAt = baseSystemIdx >= 0 ? baseSystemIdx + 1 : 0;
      let merged: ChatMessage[] = [
        ...withoutStale.slice(0, insertAt),
        ...freshContext,
        ...scheduledTaskOutputConstraint,
        ...(params.mcpAvailabilityMessages || []),
        ...withoutStale.slice(insertAt),
      ];
      // Inject a near-the-question context anchor right before the latest
      // user message so the LLM's recency bias counters any stale assistant
      // pattern from earlier turns. Only when the session has actionable
      // context to anchor on.
      const reminder = buildSessionContextReminderMessage(
        params.sessionContext,
        { activeSkillIds: params.activeSkillIds }
      );
      if (reminder) {
        const lastUserIdx = (() => {
          for (let i = merged.length - 1; i >= 0; i--) {
            if (merged[i].role === "user") return i;
          }
          return -1;
        })();
        if (lastUserIdx > 0) {
          merged = [
            ...merged.slice(0, lastUserIdx),
            reminder,
            ...merged.slice(lastUserIdx),
          ];
        }
      }
      state.messages = merged;
    } else {
      state.messages = [
        {
          role: "system",
          content: await buildServerSystemPrompt({
            activeSkillIds: params.activeSkillIds,
            currentSkillId: params.currentSkillId,
            excludedSkillIds: params.excludedSkillIds,
          }),
        },
        ...(buildSessionContextPromptMessages(params.sessionContext) as ChatMessage[]),
        ...buildScheduledTaskOutputConstraintMessages(params.actor.sourceSystem),
        ...(params.mcpAvailabilityMessages || []),
        {
          role: "user",
          content: params.message,
        },
      ];
    }
    state.iteration = params.continuation?.iteration || 0;
    state.completedToolCallIds = deriveCompletedToolCallIds(state.messages);
    state.completedMutationTargets =
      params.continuation?.completedMutationTargets?.map((target) => ({
        ...target,
      })) || [];

    return state;
  }

  /**
   * Handle a `select_skill_<id>` tool call. The LLM uses these to deep-dive
   * into a specialized skill from a top-level orchestrator (e.g.
   * rainbond-app-assistant handing off into rainbond-fullstack-bootstrap).
   *
   * Side effects, in order:
   *   1. Validate the target skill is registered and embedded-mode (workspace
   *      skills like rainbond-project-init are CLI-only and not loadable
   *      from rainagent's main loop)
   *   2. Append it to the in-memory activeSkillIds list (mutated in place so
   *      the next iteration's buildTools call no longer offers this skill)
   *   3. Rebuild messages[0] (the system prompt) so the new skill's
   *      narrative is visible to the LLM on its next chat() call within the
   *      current run
   *   4. Persist activeSkillIds to the session via deps.persistSkillSelection
   *      so the expansion survives a fresh user turn or continuation
   *   5. Return a short tool_output acking the load
   *
   * If the skill is unknown / workspace / already loaded, return an
   * isError-style tool_output so the LLM can self-correct.
   */
  private async handleSkillExpansionToolCall(params: {
    executeParams: ExecuteServerLlmRunParams;
    loopParams: {
      state: RunExecutionState;
      iteration: number;
      response: ChatCompletionResponse;
      toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>;
      toolIndex: number;
      toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
    };
    expandedSkillId: string;
    activeSkillIds: string[];
    kubernetesAvailable: boolean;
    excludedSkillIds: string[];
  }): Promise<RunLoopToolCallResult> {
    const {
      executeParams,
      loopParams,
      expandedSkillId,
      activeSkillIds,
      kubernetesAvailable,
      excludedSkillIds,
    } = params;
    const { state } = loopParams;

    const skill = getRegisteredSkill(expandedSkillId);
    if (!skill) {
      return {
        type: "tool_output",
        content: JSON.stringify({
          isError: true,
          error: `Unknown skill: ${expandedSkillId}. The session's skill registry has no entry for this id.`,
        }),
        toolName: loopParams.toolCall.function.name,
      };
    }
    if (skill.mode !== "embedded") {
      return {
        type: "tool_output",
        content: JSON.stringify({
          isError: true,
          error: `Skill ${expandedSkillId} is mode=${skill.mode}; only embedded skills can be expanded in this runtime. CLI-only workspace skills are not loadable here.`,
        }),
        toolName: loopParams.toolCall.function.name,
      };
    }
    if (!canActorUseSkill(executeParams.actor, skill)) {
      return {
        type: "tool_output",
        content: JSON.stringify({
          isError: true,
          error: `Skill ${expandedSkillId} is not allowed for the current actor.`,
        }),
        toolName: loopParams.toolCall.function.name,
      };
    }
    if (expandedSkillId === KUBERNETES_OPS_SKILL_ID && !kubernetesAvailable) {
      return {
        type: "tool_output",
        content: JSON.stringify({
          isError: true,
          error: "license_not_entitled",
        }),
        toolName: loopParams.toolCall.function.name,
      };
    }
    if (!activeSkillIds.includes(expandedSkillId)) {
      activeSkillIds.push(expandedSkillId);
    }
    // Rebuild even on an already-active request: registry reloads and legacy
    // continuations must get the current manual/index, not only an old ack.

    const refreshedSystemPrompt = await buildServerSystemPrompt({
      activeSkillIds,
      excludedSkillIds,
    });
    const baseSystemIndex = state.messages.findIndex(
      isRefreshableBaseSystemMessage
    );
    if (baseSystemIndex >= 0) {
      state.messages[baseSystemIndex] = {
        role: "system",
        content: refreshedSystemPrompt,
      };
    } else {
      state.messages.unshift({
        role: "system",
        content: refreshedSystemPrompt,
      });
    }

    if (this.deps.persistSkillSelection) {
      try {
        await this.deps.persistSkillSelection({
          actor: executeParams.actor,
          sessionId: executeParams.sessionId,
          runId: executeParams.runId,
          activeSkillIds: [...activeSkillIds],
        });
      } catch (error) {
        logWorkflowDebug("llm_executor.persist_skill_selection_error", {
          error: error instanceof Error ? error.message : String(error),
          skillId: expandedSkillId,
        });
        // Persistence failure does not abort the current run — the in-memory
        // system prompt still reflects the expansion and the LLM can continue.
        // The expansion just won't survive a future turn / continuation.
      }
    }

    logWorkflowDebug("llm_executor.skill_expanded", {
      runId: executeParams.runId,
      expandedSkillId,
      activeSkillIds: [...activeSkillIds],
    });

    // Report the deep-dive so the skill telemetry dimension sees sub-skills,
    // not just the hard-coded top-level router pick (GAP-B). Best-effort:
    // reportSkillSelected never throws and must not gate the expansion ack.
    await this.deps.eventPublisher.reportSkillSelected({
      tenantId: executeParams.actor.tenantId,
      workflowId: expandedSkillId,
      workflowName: skill.name,
      sessionId: executeParams.sessionId,
      runId: executeParams.runId,
      source: "select_skill",
      context: executeParams.sessionContext,
    });

    return {
      type: "tool_output",
      content: JSON.stringify({
        ok: true,
        loaded_skill: expandedSkillId,
        active_skill_ids: [...activeSkillIds],
        module_paths: listSkillModulePaths(expandedSkillId),
        note: `Server-internal ack: skill ${expandedSkillId} narrative is now in the system prompt. DO NOT narrate this to the user (no "Bootstrap 手册已加载" / "skill loaded" assistant messages). The select_skill_* tool is an internal session hookup — its acks are not user-facing. Proceed silently to the next real tool call. If this skill's rules conflict with a previously loaded skill, the newly expanded one wins.`,
      }),
      toolName: loopParams.toolCall.function.name,
    };
  }

  /**
   * Handle the read-only `rainbond_inspect_project_source` tool call.
   * Local synthetic tool (not MCP): fetch repo manifests, build a project
   * profile. Never throws — failures come back as ok:false so the loop
   * degrades safely. No approval gate (read-only).
   */
  private async handleInspectProjectSourceToolCall(
    executeParams: ExecuteServerLlmRunParams,
    loopParams: {
      toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
    },
    gateState?: SourceProfileGateState,
    repeatGuardState?: SourceProfileRepeatCallGuardState
  ): Promise<RunLoopToolCallResult> {
    const { toolCall } = loopParams;
    const toolName = INSPECT_PROJECT_SOURCE_TOOL_NAME;
    let args: {
      git_url?: unknown;
      ref?: unknown;
      subdirectory?: unknown;
      compose_file_path?: unknown;
    };
    try {
      args = JSON.parse(toolCall.function.arguments || "{}");
    } catch {
      args = {};
    }
    if (repeatGuardState) {
      const repeatGuarded = enforceSourceProfileRepeatCallGuard(
        repeatGuardState,
        args,
        toolName
      );
      if (repeatGuarded) {
        const output =
          repeatGuarded.type === "tool_output"
            ? JSON.parse(repeatGuarded.content)
            : { isError: true, error: "source profile repeat call guarded" };
        const traceId = createServerId("trace");
        await this.publishTrace(executeParams, {
          trace_id: traceId,
          tool_call_id: toolCall.id,
          tool_name: toolName,
          input: args,
          output,
        });
        return repeatGuarded;
      }
    }
    // Mark "profile attempted" even when the inspection fails: a failed
    // profile is a legitimate degradation path (private repo, no manifest),
    // and the gate only requires that the LLM tried before creating a source
    // component. runInspectProjectSource never throws, so flip the marker
    // before awaiting to cover both outcomes.
    if (gateState) {
      gateState.attempted = true;
    }
    const traceId = createServerId("trace");
    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: toolName,
      input: args,
    });
    const result = await runInspectProjectSource(args);
    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: toolName,
      input: args,
      output: result,
    });
    return {
      type: "tool_output",
      content: truncateToolMessageContent(JSON.stringify(result), { toolName }),
      toolName,
    };
  }

  private async handleReadSkillModuleToolCall(
    executeParams: ExecuteServerLlmRunParams,
    loopParams: {
      toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
    }
  ): Promise<RunLoopToolCallResult> {
    const { toolCall } = loopParams;
    const toolName = READ_SKILL_MODULE_TOOL_NAME;
    let args: { skill_id?: unknown; module_path?: unknown };
    try {
      args = JSON.parse(toolCall.function.arguments || "{}");
    } catch {
      args = {};
    }
    const traceId = createServerId("trace");
    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: toolName,
      input: args,
    });
    const result = handleReadSkillModule(
      { getRegisteredSkill, getSkillModuleContent, listSkillModulePaths },
      args,
      executeParams.actor
    );
    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: toolName,
      input: args,
      output: { isError: result.isError },
    });
    return {
      type: "tool_output",
      content: truncateToolMessageContent(JSON.stringify({
        isError: result.isError,
        skill_id: args.skill_id,
        module_path: args.module_path,
        content: result.text,
      }), { toolName }),
      toolName,
    };
  }

  private async handleRunLoopToolCall(params: {
    executeParams: ExecuteServerLlmRunParams;
    loopParams: {
      state: RunExecutionState;
      iteration: number;
      response: ChatCompletionResponse;
      toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>;
      toolIndex: number;
      toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
    };
    mcpToolContext: {
      client: RainbondQueryToolClient | null;
      readOnlyDefinitions: McpToolDefinition[];
      mutableDefinitions: McpToolDefinition[];
      byName: Map<string, McpToolDefinition>;
    };
    toolResultCache: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >;
    mutableInvocationBudget?: Map<string, number>;
    mutatingCallGuardState?: MutatingCallGuardState;
    currentUserCacheState?: CurrentUserCacheState;
    pollingGuardState: PollingGuardState;
    abortSignal?: AbortSignal;
  }): Promise<RunLoopToolCallResult> {
    const {
      executeParams,
      loopParams,
      mcpToolContext,
      toolResultCache,
      pollingGuardState,
      mutableInvocationBudget,
      mutatingCallGuardState,
      currentUserCacheState,
      abortSignal,
    } = params;
    const { toolCall, toolCalls, toolIndex } = loopParams;
    const toolInput = JSON.parse(toolCall.function.arguments || "{}");

    const mcpTool = mcpToolContext.byName.get(toolCall.function.name);
    if (!mcpTool || !mcpToolContext.client) {
      // The LLM called a tool name that isn't in the current context's
      // tool catalog. This commonly happens when filterContextualMcpTools
      // hides a tool (e.g., rainbond_query_enterprises when the user
      // already has an enterprise selected) but the LLM still emits a
      // call for it — likely because its training data or the system
      // prompt's general capability description mentions the tool, or a
      // prior turn used it before the context narrowed. Previously this
      // path returned { type: "continue" }, which silently swallowed the
      // tool_call: the LLM emits a tool_call_id with no matching
      // tool_message reply, the next iteration receives a malformed
      // conversation, and the model resolves the inconsistency by
      // emitting a stop with no further tool calls — appearing to the
      // user as "AI just froze after saying it would do something".
      //
      // Returning isError gives the LLM a real signal it can react to:
      // either pick a different tool, ask the user for clarification, or
      // proceed without that information.
      return {
        type: "tool_output",
        content: JSON.stringify({
          isError: true,
          error: `Tool '${toolCall.function.name}' is not available in this session's tool catalog. It may have been hidden by contextual filtering (e.g. you already have the enterprise/team/region selected, or the tool is gated behind a skill that has not been loaded yet).`,
          remediation: `Do NOT retry the same tool. Look at the system prompt's session-context block — the value you were trying to fetch is likely already there. If you genuinely need a tool that isn't listed, ask the user in prose what they want; do not invent or repeatedly call unavailable tools.`,
          requested_tool: toolCall.function.name,
        }),
        toolName: toolCall.function.name,
      };
    }

    const rawInputError = validateToolInput(mcpTool, toolInput, "raw");
    if (rawInputError) {
      return { type: "tool_output", toolName: mcpTool.name, content: JSON.stringify(rawInputError) };
    }

    logWorkflowDebug("mcp_tool.invoke.raw", {
      toolName: mcpTool.name,
      llmInput: sanitizeSensitiveToolData(toolInput),
      schemaProperties: collectToolPropertyNames(mcpTool)
        ? Array.from(collectToolPropertyNames(mcpTool)!)
        : null,
    });

    const enrichedInput = this.enrichQueryToolInput(
      mcpTool.name,
      toolInput,
      executeParams.sessionContext,
      executeParams.actor,
      mcpTool
    );
    logWorkflowDebug("mcp_tool.invoke.enriched", {
      toolName: mcpTool.name,
      enrichedInput: sanitizeSensitiveToolData(enrichedInput),
      enterpriseIdAdded: !!enrichedInput.enterprise_id && !toolInput.enterprise_id,
    });
    const resolvedInput = await this.resolveComponentScopedInput(
      mcpTool.name,
      enrichedInput,
      mcpToolContext.client,
      executeParams.sessionContext,
      executeParams.actor
    );
    const sourceUrlSafeInput = preserveExplicitSourceGitUrl(
      mcpTool.name,
      resolvedInput,
      executeParams.message
    );
    const displayReadyInput = constrainEnrichedToolInput(mcpTool, toolInput, normalizeRainbondMcpToolInput(
      mcpTool.name,
      this.enrichMutableToolInputForDisplay(
        mcpTool.name,
        sourceUrlSafeInput,
        toolResultCache
      )
    ));
    const finalInputError = validateToolInput(mcpTool, displayReadyInput);
    if (finalInputError) {
      return { type: "tool_output", toolName: mcpTool.name, content: JSON.stringify(finalInputError) };
    }

    if (mcpTool.name === AI_CREATE_TOOL) {
      const planError = enforceAiDeploymentPlan(loopParams.state.messages, displayReadyInput);
      if (planError) {
        return { type: "tool_output", toolName: mcpTool.name, content: JSON.stringify(planError) };
      }
    }
    logWorkflowDebug("mcp_tool.invoke.resolved", {
      toolName: mcpTool.name,
      finalArgs: sanitizeSensitiveToolData(displayReadyInput),
    });

    // 轮次预算治理 - get_current_user 缓存：身份本会话内不变，命中缓存直接
    // 返回，省掉一次 MCP 往返和一整轮浪费。
    if (
      currentUserCacheState &&
      mcpTool.name === CURRENT_USER_TOOL_NAME
    ) {
      const cached = readCachedCurrentUser(currentUserCacheState);
      if (cached) {
        const traceId = createServerId("trace");
        await this.publishTrace(executeParams, {
          trace_id: traceId,
          tool_call_id: toolCall.id,
          tool_name: mcpTool.name,
          input: displayReadyInput,
          output: JSON.parse(cached.content),
        });
        return {
          type: "tool_output",
          content: truncateToolMessageContent(cached.content, {
            toolName: mcpTool.name,
          }),
          toolName: mcpTool.name,
        };
      }
    }

    // 轮次预算治理 - mutating 去重守卫：同一条 mutating 调用（工具名 + 规范化
    // 参数）此前已成功执行过，拦截重复，不再真正调 MCP；只读工具不受影响。
    if (mutatingCallGuardState) {
      const dedupBlocked = enforceMutatingCallDedupGuard(
        mutatingCallGuardState,
        mcpTool.name,
        displayReadyInput,
        mcpTool.name
      );
      if (dedupBlocked) {
        logWorkflowDebug("llm_executor.mutating_call_deduped", {
          runId: executeParams.runId,
          toolName: mcpTool.name,
        });
        const traceId = createServerId("trace");
        await this.publishTrace(executeParams, {
          trace_id: traceId,
          tool_call_id: toolCall.id,
          tool_name: mcpTool.name,
          input: displayReadyInput,
          output: JSON.parse(dedupBlocked.content),
        });
        return {
          type: "tool_output",
          content: truncateToolMessageContent(dedupBlocked.content, {
            toolName: mcpTool.name,
          }),
          toolName: mcpTool.name,
        };
      }
    }

    const pollingDecision = shouldDeferPollingToolCall(pollingGuardState, {
      toolName: mcpTool.name,
      input: displayReadyInput,
    });
    if (pollingDecision.defer) {
      const traceId = createServerId("trace");
      await this.publishTrace(executeParams, {
        trace_id: traceId,
        tool_call_id: toolCall.id,
        tool_name: mcpTool.name,
        input: displayReadyInput,
        output: pollingDecision.output,
      });
      return {
        type: "tool_output",
        content: truncateToolMessageContent(JSON.stringify(pollingDecision.output), {
          toolName: mcpTool.name,
        }),
        toolName: mcpTool.name,
      };
    }

    if (isMutableMcpToolName(mcpTool.name)) {
      // C4a: never fire a component-scoped destructive call without a resolved
      // service target. Firing it guarantees a "component not found" failure
      // and an empty-context telemetry row; send the LLM back to resolve the
      // component via rainbond_query_components first. Gated on the tool's
      // schema actually declaring a service_id/service_ids property so tools
      // that take their scope another way are never second-guessed.
      const toolProperties = collectToolPropertyNames(mcpTool);
      const schemaDeclaresServiceTarget =
        !!toolProperties &&
        (toolProperties.has("service_id") || toolProperties.has("service_ids"));
      if (
        shouldBlockTargetlessDestructiveCall({
          isComponentScopedMutable: this.isComponentScopedToolName(mcpTool.name),
          schemaDeclaresServiceTarget,
          input: displayReadyInput,
        })
      ) {
        return {
          type: "tool_output",
          content: JSON.stringify({
            isError: true,
            error: `'${mcpTool.name}' 是针对单个组件的破坏性操作，但未解析出组件的完整 service_id。`,
            remediation:
              "先调用 rainbond_query_components（用组件名/别名作为 query）拿到目标组件的完整 service_id，再用该 service_id 重新发起本次操作；不要用组件别名当作 service_id，也不要在缺少 service_id 时直接调用本工具。",
            tool_name: mcpTool.name,
          }),
          toolName: mcpTool.name,
        };
      }

      // C4b: a target that already failed this run with a non-retryable error
      // (404 / dependency or mount conflict / invalid input) must not be
      // retried — that is the source of the delete-storm (same delete 4× in a
      // minute). Stop and tell the LLM why instead of re-dispatching.
      const priorFailure = getFailedDestructiveTarget(
        loopParams.state,
        mcpTool.name,
        displayReadyInput
      );
      if (priorFailure) {
        return {
          type: "tool_output",
          content: JSON.stringify({
            isError: true,
            error: `'${mcpTool.name}' 已在本轮对该目标尝试过并失败（${priorFailure.reason}），属于不可重试错误。`,
            remediation:
              priorFailure.reason === "dependency_conflict"
                ? "不要重复调用该工具。请先解除依赖/存储挂载关系（或让用户确认处理），再重试；否则向用户说明被依赖的对象。"
                : "不要重复调用该工具。请核对目标是否正确（service_id、是否已被删除），或向用户澄清后再操作。",
            tool_name: mcpTool.name,
            reason: priorFailure.reason,
          }),
          toolName: mcpTool.name,
        };
      }

      if (
        hasCompletedMutationTarget(
          loopParams.state,
          mcpTool.name,
          displayReadyInput
        )
      ) {
        return {
          type: "tool_output",
          content: JSON.stringify({
            isError: false,
            structuredContent: {
              skipped: true,
              reason: "duplicate_mutation_already_completed",
              tool_name: mcpTool.name,
              target: buildCompletedMutationTargetKey(
                mcpTool.name,
                displayReadyInput
              ),
              instruction:
                "This mutation target was already completed in the current run. Do not request approval or call the same destructive tool again; summarize the completed work to the user.",
            },
          }),
          toolName: mcpTool.name,
        };
      }

      const kubeCreatePreflightBlock = await preflightKubernetesCreateResource({
        toolName: mcpTool.name,
        args: displayReadyInput,
        callTool: (name, args) =>
          mcpToolContext.client!.callTool(name, args, {
            timeoutMs: resolveToolTimeout(name),
          }),
      });
      if (kubeCreatePreflightBlock) {
        return {
          type: "tool_output",
          content: JSON.stringify(kubeCreatePreflightBlock),
          toolName: mcpTool.name,
        };
      }

      const approvalDecision = this.normalizeMutableApprovalDecision(
        mcpTool.name,
        displayReadyInput,
        toolResultCache
      );

      if (approvalDecision.requiresApproval) {
        const followUpActions = await this.buildFollowUpActionsFromToolCalls({
          toolCalls,
          startIndex: toolIndex + 1,
          executeParams,
          mcpToolContext,
          toolResultCache,
        });

        return {
          type: "interruption",
          pendingApproval: {
            kind: "mcp_tool",
            toolName: mcpTool.name,
            toolCallId: toolCall.id,
            requiresApproval: true,
            risk: approvalDecision.risk,
            scope: approvalDecision.scope,
            description: approvalDecision.reason,
            arguments: displayReadyInput,
            followUpActions: followUpActions.map((item) =>
              toRunPendingApproval(item)
            ),
          },
        };
      }
    }

    const mcpCacheKey = this.buildToolCacheKey(toolCall.function.name, displayReadyInput);
    const cachedMcpResult = toolResultCache.get(mcpCacheKey);

    if (cachedMcpResult) {
      // Cache hit: append an explicit notice so the LLM doesn't silently
      // replay the same tool call with identical args expecting different
      // output. Real regression case: 3x identical build_logs calls in a
      // row burning ~2.4 MB of context because the cached content looked
      // exactly like a fresh response. See tool-cache-hit-hint.ts.
      return {
        type: "tool_output",
        content: appendCacheHitHint(cachedMcpResult.toolMessageContent, {
          toolName: mcpTool.name,
          cachedAtMs: cachedMcpResult.cachedAtMs,
        }),
        toolName: mcpTool.name,
      };
    }

    // Wire-level per-run invocation budget for high-cost mutable tools.
    // rainbond_build_component is the worst offender: each call triggers a
    // multi-minute build + a user authorization. Without a hard cap, the
    // LLM loops on slightly-tweaked env configs ("CNB_PNPM_VERSION=8" →
    // fail → "CNB_PNPM_VERSION=8.15.9" → fail → "BUILD_PNPM_VERSION=8.15.9
    // + CNB_MIRROR_SOURCE=global" → fail → ...), burning user time and
    // authorizations until it finally escalates.
    //
    // Cap = 2 attempts per (service_id, run). After that the LLM is told
    // to escalate to code_or_build_handoff_needed; further calls return a
    // synthesized "budget exhausted" tool_output without reaching MCP.
    if (mutableInvocationBudget && BUDGETED_MUTABLE_TOOLS.has(mcpTool.name)) {
      const serviceId =
        typeof displayReadyInput.service_id === "string"
          ? displayReadyInput.service_id
          : "_no_service_id";
      const budgetKey = `${mcpTool.name}:${serviceId}`;
      const currentCount = mutableInvocationBudget.get(budgetKey) ?? 0;
      const budgetLimit = MUTABLE_INVOCATION_BUDGET_LIMIT;
      if (currentCount >= budgetLimit) {
        const budgetExhaustedPayload = {
          structuredContent: {
            error: "invocation_budget_exhausted",
            tool_name: mcpTool.name,
            service_id: serviceId,
            attempted_count: currentCount + 1,
            budget_limit: budgetLimit,
            instruction:
              "本轮 run 内同一 service_id 的 " +
              mcpTool.name +
              " 已达到 " +
              budgetLimit +
              " 次上限。继续重试相同工具不会改善结果，必须立即停止当前 Rainbond 侧修复尝试，把 runtime_state.label 设为 code_or_build_handoff_needed，向用户汇报根因 + 让用户决定是否改源仓库或换部署策略。",
          },
        };
        const truncatedExhausted = truncateToolMessageContent(
          JSON.stringify(budgetExhaustedPayload),
          { toolName: mcpTool.name }
        );
        return {
          type: "tool_output",
          content: truncatedExhausted,
          toolName: mcpTool.name,
        };
      }
      mutableInvocationBudget.set(budgetKey, currentCount + 1);
    }

    const traceId = createServerId("trace");
    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: mcpTool.name,
      input: displayReadyInput,
    });

    // Same isError-as-tool-output discipline as the skill branch above:
    // MCP clients can throw on transport errors, timeouts or abort, and
    // we must not let that escape as a terminal run.error visible to
    // the user. Re-raise AbortError so the outer handler runs its
    // cancellation protocol; everything else is reported back to the
    // model as a tool-level failure.
    let output: Awaited<ReturnType<typeof mcpToolContext.client.callTool>>;
    try {
      output = await mcpToolContext.client.callTool(
        mcpTool.name,
        displayReadyInput,
        {
          signal: abortSignal,
          timeoutMs: resolveToolTimeout(mcpTool.name),
          onProgress: async (progress) => {
            await this.publishTrace(executeParams, {
              trace_id: traceId,
              tool_call_id: toolCall.id,
              tool_name: mcpTool.name,
              input: displayReadyInput,
              progress,
            });
          },
        }
      );
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      // C4b: remember non-retryable destructive failures (404 / dependency or
      // mount conflict / invalid input) so an identical re-dispatch this run is
      // refused instead of forming a retry storm.
      if (isMutableMcpToolName(mcpTool.name)) {
        if (isUnknownMutationTransportError(errorMessage) && mutatingCallGuardState) {
          recordUnknownMutatingCall(mutatingCallGuardState, mcpTool.name);
        }
        const reason = nonRetryableReasonFromText(errorMessage);
        if (reason) {
          recordFailedDestructiveTarget(
            loopParams.state,
            mcpTool.name,
            displayReadyInput,
            reason
          );
        }
      }
      const errorOutput = {
        isError: true,
        error: errorMessage,
      };
      const toolMessageContent = truncateToolMessageContent(
        JSON.stringify(errorOutput),
        { toolName: mcpTool.name }
      );
      await this.publishTrace(executeParams, {
        trace_id: traceId,
        tool_call_id: toolCall.id,
        tool_name: mcpTool.name,
        input: displayReadyInput,
        output: errorOutput,
      });
      return {
        type: "tool_output",
        content: toolMessageContent,
        toolName: mcpTool.name,
      };
    }

    const pollingObservation = recordPollingObservation(pollingGuardState, {
      toolName: mcpTool.name,
      input: displayReadyInput,
      output,
    });
    const observedOutput = pollingObservation.output as McpToolResult<unknown>;
    if (isMutableMcpToolName(mcpTool.name)) {
      if (!observedOutput.isError) {
        recordCompletedMutationTarget(
          loopParams.state,
          mcpTool.name,
          displayReadyInput
        );
      } else {
        // C4b: a tool-level isError result (console returns these for some
        // failures) also feeds the no-retry guard when it is non-retryable.
        const reason = nonRetryableReasonFromOutput(observedOutput);
        if (reason) {
          recordFailedDestructiveTarget(
            loopParams.state,
            mcpTool.name,
            displayReadyInput,
            reason
          );
        }
      }
    }
    const toolMessageContent = truncateToolMessageContent(
      JSON.stringify(this.serializeMcpToolResult(observedOutput)),
      { toolName: mcpTool.name }
    );
    toolResultCache.set(mcpCacheKey, {
      traceOutput: observedOutput,
      toolMessageContent,
      cachedAtMs: Date.now(),
    });

    // 轮次预算治理 - 成功后记录，供后续去重 / 缓存命中。仅在本次调用成功时记录：
    // 失败的调用允许重试。
    if (!observedOutput.isError) {
      if (mutatingCallGuardState) {
        // recordSuccessfulMutatingCall 内部会跳过只读工具，这里无需额外判断。
        recordSuccessfulMutatingCall(
          mutatingCallGuardState,
          mcpTool.name,
          displayReadyInput,
          toolMessageContent
        );
      }
      if (
        currentUserCacheState &&
        mcpTool.name === CURRENT_USER_TOOL_NAME &&
        observedOutput.structuredContent &&
        typeof observedOutput.structuredContent === "object"
      ) {
        recordCurrentUser(
          currentUserCacheState,
          observedOutput.structuredContent as Record<string, unknown>
        );
      }
    }

    const traceOutput = isMutableMcpToolName(mcpTool.name)
      ? attachResultRefToToolOutput(mcpTool.name, displayReadyInput, observedOutput)
      : observedOutput;

    await this.publishTrace(executeParams, {
      trace_id: traceId,
      tool_call_id: toolCall.id,
      tool_name: mcpTool.name,
      input: displayReadyInput,
      output: traceOutput,
    });

    return {
      type: "tool_output",
      content: toolMessageContent,
      toolName: mcpTool.name,
    };
  }

  private buildAssistantSummaryFromToolResults(
    messages: ChatMessage[],
    userMessage: string
  ): string | null {
    const trailingToolMessages: ChatMessage[] = [];

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role !== "tool") {
        break;
      }
      trailingToolMessages.unshift(message);
    }

    if (trailingToolMessages.length === 0) {
      return null;
    }

    const combinedSummary = this.summarizeCombinedToolMessages(
      trailingToolMessages,
      userMessage
    );
    if (combinedSummary) {
      return combinedSummary;
    }

    const seenSummaries = new Set<string>();
    const summaries = trailingToolMessages
      .map((message) => this.summarizeToolMessage(message, userMessage))
      .filter((item): item is string => !!item)
      .filter((item) => {
        const normalized = item.trim();
        if (!normalized || seenSummaries.has(normalized)) {
          return false;
        }
        seenSummaries.add(normalized);
        return true;
      });

    if (summaries.length === 0) {
      return null;
    }

    return summaries.join("\n");
  }

  private summarizeCombinedToolMessages(
    toolMessages: ChatMessage[],
    userMessage: string
  ): string | null {
    if (!/(组件|component)/i.test(userMessage || "")) {
      return null;
    }

    const parsedMessages = toolMessages
      .map((message) => ({
        name: message.name || "",
        payload: this.parseToolMessagePayload(message),
      }))
      .filter(
        (
          item
        ): item is {
          name: string;
          payload: Record<string, any>;
        } => !!item.payload
      );

    if (parsedMessages.length === 0) {
      return null;
    }

    const latestSummary = [...parsedMessages]
      .reverse()
      .find((item) => item.name === "rainbond_get_component_summary")?.payload;
    const latestDetail = [...parsedMessages]
      .reverse()
      .find((item) => item.name === "rainbond_get_component_detail")?.payload;

    if (!latestSummary && !latestDetail) {
      return null;
    }

    const summaryService =
      latestSummary && typeof latestSummary.service === "object"
        ? latestSummary.service
        : {};
    const detailService =
      latestDetail && typeof latestDetail === "object" ? latestDetail : {};
    const componentName =
      this.extractDisplayName(summaryService) ||
      this.extractDisplayName(detailService) ||
      "当前组件";
    const status =
      (latestSummary &&
        latestSummary.status &&
        typeof latestSummary.status === "object" &&
        latestSummary.status.status) ||
      (summaryService && summaryService.status) ||
      (detailService && detailService.status) ||
      "";
    const memory =
      typeof summaryService.min_memory === "number"
        ? `${summaryService.min_memory}MB`
        : typeof latestSummary?.memory === "number"
          ? `${latestSummary.memory}MB`
          : typeof detailService.min_memory === "number"
            ? `${detailService.min_memory}MB`
            : "";
    const accessInfos = Array.isArray(summaryService.access_infos)
      ? summaryService.access_infos
      : Array.isArray(detailService.access_infos)
        ? detailService.access_infos
        : [];
    const accessAddress = accessInfos
      .map((item: any) =>
        item && typeof item === "object"
          ? item.url || item.domain_name || item.access_url || ""
          : ""
      )
      .find(Boolean);

    const segments: string[] = [];
    if (status && memory) {
      segments.push(`当前组件 ${componentName} 状态为 ${status}，当前配置内存 ${memory}。`);
    } else if (status) {
      segments.push(`当前组件 ${componentName} 状态为 ${status}。`);
    } else {
      segments.push(`已获取当前组件 ${componentName} 的相关信息。`);
    }
    if (accessAddress) {
      segments.push(`当前可访问地址 ${accessAddress}。`);
    }

    return segments.join(" ");
  }

  private parseToolMessagePayload(
    message: ChatMessage
  ): Record<string, any> | null {
    try {
      const parsed = JSON.parse(String(message.content || "{}")) as Record<
        string,
        any
      >;
      if (parsed.structuredContent && typeof parsed.structuredContent === "object") {
        return parsed.structuredContent;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private enrichQueryToolInput(
    toolName: string,
    input: Record<string, unknown>,
    sessionContext: Record<string, unknown> | undefined,
    actor: RequestActor,
    mcpTool?: McpToolDefinition
  ): Record<string, unknown> {
    const nextInput = { ...(input || {}) };
    const context = sessionContext || {};

    const enterpriseId = this.readContextString(
      context.enterpriseId,
      context.enterprise_id,
      actor.enterpriseId
    );
    const teamName = this.readContextString(
      context.teamName,
      context.team_name,
      actor.tenantName,
      actor.tenantId
    );
    const regionName = this.readContextString(
      context.regionName,
      context.region_name,
      actor.regionName
    );
    const appId = this.readContextString(context.appId, context.app_id);
    const componentId = this.readContextString(
      context.componentId,
      context.component_id
    );
    // Route-sourced componentId may not be a valid MCP service_id (it can
    // be a service_alias or a stale id from a previous page-state). Only
    // auto-stamp from non-route sources so we don't poison the args with
    // a 404-bound id; the LLM still has access to it via the prompt's
    // session-context block if it needs it.
    const componentSource = this.readContextString(
      context.componentSource,
      context.component_source
    );

    // Only inject a context field if the tool actually declares it. Without
    // this gate, harmless-looking tenant args like enterprise_id leak into
    // every tool, and rainbond-console interprets them as scope filters —
    // for example, get_component_build_logs returns items=None when
    // enterprise_id narrows the lookup to a scope where the build event
    // doesn't live, and Console crashes on len(None). Tools that omit a
    // field from their inputSchema should not receive it.
    const toolPropertyNames = collectToolPropertyNames(mcpTool);
    const acceptsProperty = (name: string): boolean =>
      toolPropertyNames === null || toolPropertyNames.has(name);

    if (
      !nextInput.enterprise_id &&
      enterpriseId &&
      acceptsProperty("enterprise_id")
    ) {
      nextInput.enterprise_id = enterpriseId;
    }
    if (!nextInput.team_name && teamName && acceptsProperty("team_name")) {
      nextInput.team_name = teamName;
    }
    const shouldInjectRegionName =
      acceptsProperty("region_name") || toolName === "rainbond_get_region_detail";
    if (!nextInput.region_name && regionName && shouldInjectRegionName) {
      nextInput.region_name = regionName;
    }
    if (!nextInput.app_id && appId && acceptsProperty("app_id")) {
      nextInput.app_id = Number.isNaN(Number(appId)) ? appId : Number(appId);
    }
    if (
      !nextInput.service_id &&
      componentId &&
      componentSource !== "route" &&
      acceptsProperty("service_id")
    ) {
      nextInput.service_id = componentId;
    }

    if (toolName === "rainbond_get_team_apps") {
      delete nextInput.enterprise_id;
    }

    if (
      (toolName === "rainbond_create_app_from_snapshot_version" ||
        toolName === "rainbond_create_app") &&
      !nextInput.k8s_app
    ) {
      const seedField =
        toolName === "rainbond_create_app_from_snapshot_version"
          ? "target_app_name"
          : "app_name";
      const seed =
        typeof nextInput[seedField] === "string"
          ? (nextInput[seedField] as string)
          : "";
      nextInput.k8s_app = buildGeneratedK8sAppName(seed || "app");
    }

    return nextInput;
  }

  private async resolveComponentScopedInput(
    toolName: string,
    input: Record<string, unknown>,
    client: RainbondQueryToolClient,
    sessionContext: Record<string, unknown> | undefined,
    actor: RequestActor
  ): Promise<Record<string, unknown>> {
    const appResolvedInput = await this.resolveAppDisplayNameInput(
      toolName,
      input,
      client,
      sessionContext,
      actor
    );

    if (!this.isComponentScopedToolName(toolName)) {
      return appResolvedInput;
    }

    const nextInput = { ...(appResolvedInput || {}) };
    const enterpriseId = this.readContextString(
      nextInput.enterprise_id,
      sessionContext?.enterpriseId,
      sessionContext?.enterprise_id,
      actor.enterpriseId
    );
    const appIdRaw = this.readContextString(
      nextInput.app_id,
      sessionContext?.appId,
      sessionContext?.app_id
    );
    if (!enterpriseId || !appIdRaw) {
      return nextInput;
    }

    const parsedAppId = Number(appIdRaw);
    const appId = Number.isNaN(parsedAppId) ? appIdRaw : parsedAppId;

    if (typeof nextInput.service_id === "string" && nextInput.service_id) {
      const resolved = await this.resolveServiceIdCandidate(
        client,
        enterpriseId,
        appId,
        nextInput.service_id
      );
      nextInput.service_id = resolved.serviceId;
      if (
        resolved.serviceCname &&
        (typeof nextInput.service_cname !== "string" ||
          !nextInput.service_cname)
      ) {
        nextInput.service_cname = resolved.serviceCname;
      }
      if (
        resolved.serviceAlias &&
        (typeof nextInput.service_alias !== "string" ||
          !nextInput.service_alias)
      ) {
        nextInput.service_alias = resolved.serviceAlias;
      }
    }

    if (Array.isArray(nextInput.service_ids) && nextInput.service_ids.length > 0) {
      const resolvedList = await Promise.all(
        nextInput.service_ids.map(async (item) => {
          if (typeof item !== "string" || !item) {
            return { serviceId: item } as {
              serviceId: unknown;
              serviceCname?: string;
              serviceAlias?: string;
            };
          }

          return this.resolveServiceIdCandidate(
            client,
            enterpriseId,
            appId,
            item
          );
        })
      );
      nextInput.service_ids = resolvedList.map((entry) => entry.serviceId);
      const firstCname = resolvedList.find(
        (entry) => typeof entry.serviceCname === "string" && entry.serviceCname
      )?.serviceCname;
      if (
        firstCname &&
        (typeof nextInput.service_cname !== "string" ||
          !nextInput.service_cname)
      ) {
        nextInput.service_cname = firstCname;
      }
    }

    if (
      toolName === "rainbond_vertical_scale_component" &&
      typeof nextInput.new_gpu !== "number"
    ) {
      nextInput.new_gpu = await this.resolveCurrentComponentGpu(
        client,
        nextInput
      );
    }

    return nextInput;
  }

  private shouldResolveAppDisplayName(
    toolName: string,
    input: Record<string, unknown>
  ): boolean {
    const policy = getMutableToolPolicy(toolName);
    if (!policy || !policy.approvalMessage.includes("{app}")) {
      return false;
    }

    const directName = this.readString(
      input.app_name,
      input.group_name,
      input.target_app_name,
      input.app_alias,
      input.group_alias
    );
    return !directName && !!this.readString(input.app_id, input.appId);
  }

  private async resolveAppDisplayNameInput(
    toolName: string,
    input: Record<string, unknown>,
    client: RainbondQueryToolClient,
    sessionContext: Record<string, unknown> | undefined,
    actor: RequestActor
  ): Promise<Record<string, unknown>> {
    const nextInput = { ...(input || {}) };
    if (!this.shouldResolveAppDisplayName(toolName, nextInput)) {
      return nextInput;
    }

    const teamName = this.readContextString(
      nextInput.team_name,
      nextInput.teamName,
      sessionContext?.teamName,
      sessionContext?.team_name,
      actor.tenantName,
      actor.tenantId
    );
    const regionName = this.readContextString(
      nextInput.region_name,
      nextInput.regionName,
      sessionContext?.regionName,
      sessionContext?.region_name,
      actor.regionName
    );
    const appIdRaw = this.readContextString(
      nextInput.app_id,
      nextInput.appId,
      sessionContext?.appId,
      sessionContext?.app_id
    );

    if (!teamName || !regionName || !appIdRaw) {
      return nextInput;
    }

    const parsedAppId = Number(appIdRaw);
    const appId = Number.isNaN(parsedAppId) ? appIdRaw : parsedAppId;

    const detailArgs = {
      team_name: teamName,
      region_name: regionName,
      app_id: appId,
    };
    const cachedAppName = this.getEnrichmentCached<string>(
      "rainbond_get_app_detail",
      detailArgs
    );
    if (cachedAppName !== undefined) {
      return cachedAppName ? { ...nextInput, group_name: cachedAppName } : nextInput;
    }
    try {
      const result = await client.callTool<AppDetailLookupResult>(
        "rainbond_get_app_detail",
        detailArgs
      );
      const appName = this.extractAppDisplayName(result.structuredContent);
      // Cache even the "no name found" outcome (empty string) so we don't
      // re-issue the MCP call on every tool invocation within the TTL.
      this.setEnrichmentCached("rainbond_get_app_detail", detailArgs, appName || "");
      if (!appName) {
        return nextInput;
      }
      return {
        ...nextInput,
        group_name: appName,
      };
    } catch {
      return nextInput;
    }
  }

  private extractAppDisplayName(payload: unknown): string {
    const record = this.asRecord(payload);
    if (!record) {
      return "";
    }

    const app = this.asRecord(record.app);
    const bean = this.asRecord(record.bean);
    const group = this.asRecord(record.group);

    return this.readString(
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

  private async resolveServiceIdCandidate(
    client: RainbondQueryToolClient,
    enterpriseId: string,
    appId: string | number,
    candidate: string
  ): Promise<{
    serviceId: string;
    serviceCname?: string;
    serviceAlias?: string;
  }> {
    const queryArgs = {
      enterprise_id: enterpriseId,
      app_id: appId,
      query: candidate,
      page: 1,
      page_size: 20,
    };
    let items: NonNullable<QueryComponentsLookupResult["items"]> = [];
    const cachedItems = this.getEnrichmentCached<
      NonNullable<QueryComponentsLookupResult["items"]>
    >("rainbond_query_components", queryArgs);
    if (cachedItems !== undefined) {
      items = cachedItems;
    } else {
      try {
        const result = await client.callTool<QueryComponentsLookupResult>(
          "rainbond_query_components",
          queryArgs
        );
        items = Array.isArray(result.structuredContent?.items)
          ? result.structuredContent.items
          : [];
        this.setEnrichmentCached("rainbond_query_components", queryArgs, items);
      } catch {
        return { serviceId: candidate };
      }
    }

    // Prefer exact matches in priority order. Once any field equals the
    // candidate, the answer is unambiguous regardless of how many other
    // items share a prefix or other match.
    const exact =
      items.find((item) => item.service_id === candidate) ||
      items.find((item) => item.service_alias === candidate) ||
      items.find((item) => item.service_cname === candidate);
    if (exact) {
      return {
        serviceId: exact.service_id || candidate,
        serviceCname: exact.service_cname,
        serviceAlias: exact.service_alias,
      };
    }

    if (items.length === 0) {
      // No match at all — leave candidate untouched. Downstream tools
      // will surface a 404 or similar, which is the correct signal.
      return { serviceId: candidate };
    }

    if (items.length === 1) {
      const only = items[0];
      return {
        serviceId: only.service_id || candidate,
        serviceCname: only.service_cname,
        serviceAlias: only.service_alias,
      };
    }

    // Fuzzy match collided with multiple components. Silently picking
    // items[0] used to mask wrong-target bugs. Throwing makes the LLM
    // re-ask the user (or pick service_id explicitly) instead.
    const candidates = items
      .slice(0, 5)
      .map((item) => `${item.service_cname || item.service_alias || item.service_id} (${item.service_id})`)
      .join("、");
    const suffix = items.length > 5 ? ` 等 ${items.length} 个` : "";
    throw new Error(
      `组件名 "${candidate}" 在该应用下匹配到多个组件：${candidates}${suffix}。请用 service_id 明确指定要操作哪一个。`
    );
  }

  private async resolveCurrentComponentGpu(
    client: RainbondQueryToolClient,
    input: Record<string, unknown>
  ): Promise<number> {
    try {
      const result = await client.callTool<ComponentSummaryLookupResult>(
        "rainbond_get_component_summary",
        {
          team_name: input.team_name,
          region_name: input.region_name,
          app_id: input.app_id,
          service_id: input.service_id,
          event_limit: 1,
        }
      );

      const gpu = result.structuredContent?.service?.container_gpu;
      return typeof gpu === "number" ? gpu : 0;
    } catch {
      return 0;
    }
  }

  private isComponentScopedToolName(toolName: string): boolean {
    if (/^rainbond_get_component_/.test(toolName)) {
      return true;
    }

    const policy = getMutableToolPolicy(toolName);
    return policy?.scope === "component";
  }

  private mergeAssistantContentWithToolResults(
    content: string,
    synthesizedSummary: string | null
  ): string | null {
    const trimmedContent = (content || "").trim();
    const trimmedSummary = (synthesizedSummary || "").trim();

    if (!trimmedContent) {
      return trimmedSummary || null;
    }

    if (this.isLowInformationAssistantReply(trimmedContent)) {
      return trimmedSummary || trimmedContent;
    }

    return trimmedContent;
  }

  private isLowInformationAssistantReply(content: string): boolean {
    const normalized = content.trim();

    if (normalized.length <= 20) {
      return true;
    }

    return [
      "已完成查询",
      "已完成调用",
      "这是我查询",
      "这是我获取",
      "以下是查询结果",
      "我已经完成当前分析",
      "没有生成额外回复",
    ].some((pattern) => normalized.includes(pattern));
  }

  private summarizeToolMessage(
    message: ChatMessage,
    userMessage: string
  ): string | null {
    let parsed: Record<string, any>;

    try {
      parsed = JSON.parse(String(message.content || "{}")) as Record<string, any>;
    } catch {
      return null;
    }

    const normalizedPayload =
      parsed.structuredContent && typeof parsed.structuredContent === "object"
        ? parsed.structuredContent
        : parsed;

    if (normalizedPayload.polling_deferred === true) {
      return typeof normalizedPayload.message_to_user === "string"
        ? normalizedPayload.message_to_user
        : "组件仍在构建或启动中，本轮已经检查过同类型状态，请稍后继续查看。";
    }
    if (
      normalizedPayload.polling_advice &&
      typeof normalizedPayload.polling_advice === "object" &&
      normalizedPayload.polling_advice.should_stop_polling === true
    ) {
      const messageToUser = normalizedPayload.polling_advice.message_to_user;
      return typeof messageToUser === "string"
        ? messageToUser
        : "组件正在构建或启动中，当前没有新的终态结果，请稍后继续检查。";
    }

    switch (message.name) {
      case "rainbond_get_component_summary": {
        return this.summarizeComponentSummaryPayload(normalizedPayload);
      }
      case "rainbond_get_component_detail": {
        return this.summarizeComponentDetailPayload(normalizedPayload);
      }
      case "rainbond_get_component_events": {
        return this.summarizeCollectionPayload("组件事件", normalizedPayload);
      }
      case "rainbond_query_components": {
        return this.summarizeCollectionPayload("组件列表", normalizedPayload);
      }
      case "rainbond_query_apps": {
        return this.summarizeCollectionPayload("应用列表", normalizedPayload);
      }
      case "rainbond_query_teams": {
        return this.summarizeCollectionPayload("团队列表", normalizedPayload);
      }
      case "rainbond_get_app_detail": {
        return this.summarizeAppDetailPayload(normalizedPayload);
      }
      case "rainbond_get_app_version_overview": {
        return this.summarizeAppVersionOverviewPayload(normalizedPayload);
      }
      case "rainbond_list_app_version_snapshots":
      case "rainbond_list_app_version_rollback_records":
      case "rainbond_list_app_share_records":
      case "rainbond_list_app_share_events":
      case "rainbond_query_app_upgrade_records":
      case "rainbond_query_local_app_models":
      case "rainbond_query_cloud_app_models":
      case "rainbond_query_app_model_versions":
      case "rainbond_query_cloud_markets":
      case "rainbond_query_enterprises":
      case "rainbond_query_regions":
      case "rainbond_query_region_nodes":
      case "rainbond_query_region_rbd_components":
      case "rainbond_query_app_monitor":
      case "rainbond_query_app_monitor_range":
      case "rainbond_get_team_apps":
      case "rainbond_get_app_publish_candidates":
      case "rainbond_get_app_rollback_records":
      case "rainbond_get_app_upgrade_changes":
      case "rainbond_get_app_upgrade_detail":
      case "rainbond_get_app_upgrade_info":
      case "rainbond_get_app_upgrade_record":
      case "rainbond_get_app_last_upgrade_record":
      case "rainbond_get_copy_app_info":
      case "rainbond_get_app_share_info":
      case "rainbond_get_app_share_event":
      case "rainbond_get_app_share_record":
      case "rainbond_get_package_upload_status":
      case "rainbond_get_region_detail":
      case "rainbond_get_region_node_detail":
      case "rainbond_get_yaml_app_check_result":
      case "rainbond_get_component_check_result":
      case "rainbond_get_current_user": {
        return this.summarizeGenericQueryPayload(
          message.name || "",
          normalizedPayload,
          userMessage
        );
      }
      default: {
        if (typeof normalizedPayload.msg_show === "string" && normalizedPayload.msg_show) {
          return normalizedPayload.msg_show;
        }
        if (typeof normalizedPayload.message === "string" && normalizedPayload.message) {
          return normalizedPayload.message;
        }
        if (normalizedPayload.deleted === true) {
          const deletedName = this.extractDisplayName(normalizedPayload);
          return deletedName
            ? `已完成删除操作，目标为 ${deletedName}。`
            : `已完成 ${message.name} 删除操作。`;
        }
        if (normalizedPayload.created === true) {
          const createdName = this.extractDisplayName(normalizedPayload);
          return createdName
            ? `已完成创建操作，目标为 ${createdName}。`
            : `已完成 ${message.name} 创建操作。`;
        }
        if (normalizedPayload.updated === true) {
          const updatedName = this.extractDisplayName(normalizedPayload);
          return updatedName
            ? `已完成更新操作，目标为 ${updatedName}。`
            : `已完成 ${message.name} 更新操作。`;
        }
        if (normalizedPayload.installed === true) {
          const installedName = this.extractDisplayName(normalizedPayload);
          return installedName
            ? `已完成安装操作，目标为 ${installedName}。`
            : `已完成 ${message.name} 安装操作。`;
        }
        if (normalizedPayload.event_id) {
          return `已提交 ${message.name}，事件 ID 为 ${String(normalizedPayload.event_id)}。`;
        }
        if (/状态|status/i.test(userMessage) && typeof normalizedPayload.status === "string") {
          return `已获取当前状态：${normalizedPayload.status}。`;
        }
        return null;
      }
    }
  }

  private async resolveMcpToolContext(
    params: ExecuteServerLlmRunParams
  ): Promise<{
    client: RainbondQueryToolClient | null;
    readOnlyDefinitions: McpToolDefinition[];
    mutableDefinitions: McpToolDefinition[];
    byName: Map<string, McpToolDefinition>;
    availability?: RainbondToolAvailability;
  }> {
    if (!this.deps.queryToolClientFactory) {
      return {
        client: null,
        readOnlyDefinitions: [],
        mutableDefinitions: [],
        byName: new Map(),
      };
    }

    let client: RainbondQueryToolClient;
    try {
      client = await this.deps.queryToolClientFactory({
        actor: params.actor,
        sessionId: params.sessionId,
        runId: params.runId,
      });
    } catch (error) {
      return this.unavailableMcpToolContext(
        params,
        "client_initialize",
        error
      );
    }

    let listedTools: McpToolDefinition[];
    try {
      listedTools = await client.listTools();
    } catch (error) {
      return this.unavailableMcpToolContext(params, "tools_list", error);
    }

    const tools = this.filterContextualMcpTools(
      listedTools,
      params.message,
      params.sessionContext,
      params.actor
    );
    let availability: RainbondToolAvailability | undefined;
    if (client.getAvailability) {
      try {
        availability = await client.getAvailability();
      } catch (error) {
        console.warn("[mcp-catalog] availability check unavailable", {
          phase: "availability_check",
          errorCode: classifyMcpError(
            error instanceof Error ? error.message : ""
          ),
          sourceSystem: params.actor?.sourceSystem || "unknown",
          enterpriseAdmin: !!params.actor?.roles?.includes("enterprise_admin"),
        });
      }
    }

    return {
      client,
      readOnlyDefinitions: filterReadOnlyMcpTools(tools),
      mutableDefinitions: this.filterApprovedMutableMcpTools(tools, params.actor),
      byName: new Map(
        [
          ...filterReadOnlyMcpTools(tools),
          ...this.filterApprovedMutableMcpTools(tools, params.actor),
        ].map((tool) => [tool.name, tool])
      ),
      availability,
    };
  }

  private unavailableMcpToolContext(
    params: ExecuteServerLlmRunParams,
    phase: "client_initialize" | "tools_list",
    error: unknown
  ): {
    client: null;
    readOnlyDefinitions: McpToolDefinition[];
    mutableDefinitions: McpToolDefinition[];
    byName: Map<string, McpToolDefinition>;
    availability: RainbondToolAvailability;
  } {
    const errorCode = classifyMcpError(
      error instanceof Error ? error.message : ""
    );
    console.warn("[mcp-catalog] tool context unavailable", {
      phase,
      errorCode,
      sourceSystem: params.actor?.sourceSystem || "unknown",
      enterpriseAdmin: !!params.actor?.roles?.includes("enterprise_admin"),
    });
    return {
      client: null,
      readOnlyDefinitions: [],
      mutableDefinitions: [],
      byName: new Map(),
      availability: {
        consoleMcp: {
          status: "unavailable" as const,
          errorCode: isInternalFeishuSource(params.actor)
            ? "feishu_console_mcp_unavailable"
            : "console_mcp_unavailable",
        },
      },
    };
  }

  private filterContextualMcpTools(
    tools: McpToolDefinition[],
    userMessage: string,
    sessionContext: Record<string, unknown> | undefined,
    actor: RequestActor | undefined
  ): McpToolDefinition[] {
    return filterContextualMcpToolsForActor(
      tools,
      userMessage,
      sessionContext,
      actor
    );
  }

  private buildTools(
    readOnlyTools: McpToolDefinition[] = [],
    mutableTools: McpToolDefinition[] = [],
    activeSkillIds: string[] = [],
    actor?: RequestActor,
    options: { kubernetesAvailable?: boolean } = {}
  ): ToolDefinition[] {
    const hasSkillModules = activeSkillIds.some(
      (skillId) => listSkillModulePaths(skillId).length > 0
    );
    return [
      ...buildDeepDiveSkillToolsForActor(
        activeSkillIds,
        actor,
        getRegisteredSkills(),
        options
      ),
      inspectProjectSourceToolDefinition(),
      ...(mutableTools.some(t => t.name === AI_CREATE_TOOL) ? [aiDeploymentPlanToolDefinition()] : []),
      ...(hasSkillModules ? [readSkillModuleToolDefinition()] : []),
      ...buildReadOnlyMcpToolDefinitions(readOnlyTools),
      ...buildMutableMcpToolDefinitions(mutableTools),
    ];
  }

  private filterApprovedMutableMcpTools(
    tools: McpToolDefinition[],
    actor: RequestActor | undefined
  ): McpToolDefinition[] {
    return filterMutableMcpToolsForActor(tools, actor);
  }

  private serializeMcpToolResult(
    output: McpToolResult<unknown>
  ): Record<string, unknown> {
    return {
      isError: output.isError,
      structuredContent: output.structuredContent as Record<string, unknown>,
    };
  }


  private summarizeCollectionPayload(
    label: string,
    payload: Record<string, any>
  ): string | null {
    const items = Array.isArray(payload.items) ? payload.items : [];
    const total =
      typeof payload.total === "number" ? payload.total : items.length;
    const previewNames = items
      .slice(0, 3)
      .map((item) => this.extractDisplayName(item))
      .filter(Boolean);

    if (previewNames.length > 0) {
      return `已查询${label}，当前返回 ${total} 条记录，前几项包括：${previewNames.join("、")}。`;
    }

    return `已查询${label}，当前返回 ${total} 条记录。`;
  }

  private summarizeComponentSummaryPayload(
    payload: Record<string, any>
  ): string | null {
    const service = payload.service || {};
    const status = payload.status || {};
    const componentName =
      service.component_name || service.service_alias || "目标组件";
    const phase = status.status || "unknown";
    const memory =
      typeof service.min_memory === "number"
        ? `${service.min_memory}MB`
        : typeof payload.memory === "number"
          ? `${payload.memory}MB`
          : "未知";
    return `${componentName} 当前状态为 ${phase}，当前配置内存 ${memory}。`;
  }

  private summarizeComponentDetailPayload(
    payload: Record<string, any>
  ): string | null {
    const service = payload.service || {};
    const componentName =
      service.component_name || service.service_alias || "目标组件";
    const status =
      payload.status?.status ||
      service.status ||
      "unknown";
    return `${componentName} 的详细信息已获取，当前状态为 ${status}。`;
  }

  private summarizeAppDetailPayload(
    payload: Record<string, any>
  ): string | null {
    const appName =
      payload.group_name || payload.app_name || payload.group_alias || "当前应用";
    const status = payload.status || "unknown";
    return `${appName} 当前状态为 ${status}。`;
  }

  private summarizeAppVersionOverviewPayload(
    payload: Record<string, any>
  ): string | null {
    const overview = payload.overview || {};
    if (overview.current_version) {
      return `当前版本中心的当前版本为 ${overview.current_version}。`;
    }
    return "已获取版本中心概览信息。";
  }

  private summarizeGenericQueryPayload(
    toolName: string,
    payload: Record<string, any>,
    userMessage: string
  ): string | null {
    const structuredContent =
      payload.structuredContent && typeof payload.structuredContent === "object"
        ? payload.structuredContent
        : payload;

    if (Array.isArray(structuredContent.items)) {
      return this.summarizeCollectionPayload(toolName, structuredContent);
    }

    if (
      typeof structuredContent.user_id === "string" ||
      typeof structuredContent.user_id === "number"
    ) {
      const displayName =
        structuredContent.nick_name ||
        structuredContent.real_name ||
        String(structuredContent.user_id);
      const email = structuredContent.email
        ? `，邮箱 ${structuredContent.email}`
        : "";
      const enterpriseId = structuredContent.enterprise_id
        ? `，企业 ID ${structuredContent.enterprise_id}`
        : "";
      const enterpriseRole =
        structuredContent.is_enterprise_admin === true
          ? "，当前具有企业管理员权限"
          : "";
      return `当前登录用户是 ${displayName}${email}${enterpriseId}${enterpriseRole}。`;
    }

    if (typeof structuredContent.status === "string" && /状态|status/i.test(userMessage)) {
      return `已获取查询结果，当前状态为 ${structuredContent.status}。`;
    }

    if (typeof structuredContent.msg_show === "string" && structuredContent.msg_show) {
      return structuredContent.msg_show;
    }

    return `已完成 ${toolName} 查询。`;
  }

  private readContextString(...values: unknown[]): string {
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

  private buildToolCacheKey(
    toolName: string,
    input: Record<string, unknown>
  ): string {
    // Cache hits need to survive LLM-produced key reordering. Without a
    // stable-sort on keys, the same logical call (e.g. build_logs with
    // event_id=X and service_id=Y) gets two different cache keys when the
    // LLM emits args in a different order on a follow-up turn, and the
    // dedup cache misses — letting the model spam the same MCP call many
    // times for identical content. Stable-sort by key (recursively for
    // nested objects) so the cache key only depends on tool name + value
    // content, not LLM serialization order.
    return `${toolName}:${stableStringify(input || {})}`;
  }

  private async buildFollowUpActionsFromToolCalls(params: {
    toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>;
    startIndex: number;
    executeParams: ExecuteServerLlmRunParams;
    mcpToolContext: {
      client: RainbondQueryToolClient | null;
      readOnlyDefinitions: McpToolDefinition[];
      mutableDefinitions: McpToolDefinition[];
      byName: Map<string, McpToolDefinition>;
    };
    toolResultCache?: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >;
  }): Promise<PendingWorkflowAction[]> {
    const {
      toolCalls,
      startIndex,
      executeParams,
      mcpToolContext,
      toolResultCache,
    } = params;
    const followUps: PendingWorkflowAction[] = [];

    for (let index = startIndex; index < toolCalls.length; index += 1) {
      const action = await this.buildPendingActionFromToolCall(
        toolCalls[index],
        executeParams,
        mcpToolContext,
        toolResultCache
      );
      if (action) {
        followUps.push(action);
      }
    }

    return this.attachFollowUpActions(followUps);
  }

  private attachFollowUpActions(
    actions: PendingWorkflowAction[]
  ): PendingWorkflowAction[] {
    return actions.map((action, index) => ({
      ...action,
      followUpActions:
        index + 1 < actions.length ? actions.slice(index + 1) : undefined,
    }));
  }

  private async buildPendingActionFromToolCall(
    toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number],
    params: ExecuteServerLlmRunParams,
    mcpToolContext: {
      client: RainbondQueryToolClient | null;
      readOnlyDefinitions: McpToolDefinition[];
      mutableDefinitions: McpToolDefinition[];
      byName: Map<string, McpToolDefinition>;
    },
    toolResultCache?: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >
  ): Promise<PendingWorkflowAction | null> {
    const toolName = toolCall.function.name;
    // AI creation must pass the plan/evidence gate in the main loop, not be
    // queued as an unvalidated follow-up to another approval.
    if (toolName === AI_CREATE_TOOL) return null;
    const toolInput = JSON.parse(toolCall.function.arguments || "{}");

    const mcpTool = mcpToolContext.byName.get(toolName);
    if (!mcpTool || !mcpToolContext.client) {
      return null;
    }

    const enrichedInput = this.enrichQueryToolInput(
      mcpTool.name,
      toolInput,
      params.sessionContext,
      params.actor,
      mcpTool
    );
    const resolvedInput = await this.resolveComponentScopedInput(
      mcpTool.name,
      enrichedInput,
      mcpToolContext.client,
      params.sessionContext,
      params.actor
    );
    const sourceUrlSafeInput = preserveExplicitSourceGitUrl(
      mcpTool.name,
      resolvedInput,
      params.message
    );
    const displayReadyInput = constrainEnrichedToolInput(mcpTool, toolInput, normalizeRainbondMcpToolInput(
      mcpTool.name,
      this.enrichMutableToolInputForDisplay(
        mcpTool.name,
        sourceUrlSafeInput,
        toolResultCache
      )
    ));

    if (validateToolInput(mcpTool, displayReadyInput)) return null;

    if (isMutableMcpToolName(mcpTool.name)) {
      const kubeCreatePreflightBlock = await preflightKubernetesCreateResource({
        toolName: mcpTool.name,
        args: displayReadyInput,
        callTool: (name, args) =>
          mcpToolContext.client!.callTool(name, args, {
            timeoutMs: resolveToolTimeout(name),
          }),
      });
      if (kubeCreatePreflightBlock) {
        return null;
      }

      const approvalDecision = this.normalizeMutableApprovalDecision(
        mcpTool.name,
        displayReadyInput,
        toolResultCache
      );
      return {
        kind: "mcp_tool",
        toolName: mcpTool.name,
        toolCallId: toolCall.id,
        requiresApproval: approvalDecision.requiresApproval,
        risk: approvalDecision.risk,
        scope: approvalDecision.scope,
        description: approvalDecision.reason,
        arguments: displayReadyInput,
      };
    }

    return {
      kind: "mcp_tool",
      toolName: mcpTool.name,
      toolCallId: toolCall.id,
      requiresApproval: false,
      risk: "low",
      description: `执行 ${mcpTool.name}`,
      arguments: displayReadyInput,
    };
  }

  private enrichMutableToolInputForDisplay(
    toolName: string,
    resolvedInput: Record<string, unknown>,
    toolResultCache?: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >
  ): Record<string, unknown> {
    if (toolName !== "rainbond_install_app_model") {
      return resolvedInput;
    }

    const templateName = this.resolveTemplateInstallDisplayName(
      resolvedInput,
      toolResultCache
    );
    if (!templateName || this.readString(resolvedInput.app_model_name)) {
      return resolvedInput;
    }

    return {
      ...resolvedInput,
      app_model_name: templateName,
    };
  }

  private normalizeMutableApprovalDecision(
    toolName: string,
    resolvedInput: Record<string, unknown>,
    toolResultCache?: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >
  ) {
    const displayReadyInput = this.enrichMutableToolInputForDisplay(
      toolName,
      resolvedInput,
      toolResultCache
    );
    const approvalDecision = evaluateMutableToolApproval(
      toolName,
      displayReadyInput
    );
    if (toolName !== "rainbond_install_app_model") {
      return approvalDecision;
    }

    const templateName = this.resolveTemplateInstallDisplayName(
      displayReadyInput,
      toolResultCache
    );
    if (!templateName) {
      return approvalDecision;
    }

    return {
      ...approvalDecision,
      reason: `安装模板 ${templateName}`,
    };
  }

  private resolveTemplateInstallDisplayName(
    resolvedInput: Record<string, unknown>,
    toolResultCache?: Map<
      string,
      {
        traceOutput: unknown;
        toolMessageContent: string;
        cachedAtMs: number;
      }
    >
  ): string {
    const direct = this.readString(
      resolvedInput.app_model_name,
      resolvedInput.template_name
    );
    if (direct) {
      return direct;
    }

    const appModelId = this.readString(resolvedInput.app_model_id);
    if (!toolResultCache || !appModelId) {
      return "";
    }

    for (const cached of toolResultCache.values()) {
      const payload = this.asRecord(cached.traceOutput);
      const structured = this.asRecord(payload?.structuredContent) || payload;
      const appModel = this.asRecord(structured?.app_model);
      const appModelName = this.readString(
        appModel?.app_model_name,
        appModel?.app_name,
        appModel?.name
      );
      const appModelIdentifier = this.readString(
        appModel?.app_model_id,
        appModel?.app_id
      );
      if (appModelIdentifier && appModelIdentifier === appModelId && appModelName) {
        return appModelName;
      }

      const items = Array.isArray(structured?.items) ? structured.items : [];
      for (const item of items) {
        const record = this.asRecord(item);
        if (!record) {
          continue;
        }
        const itemId = this.readString(record.app_model_id, record.app_id);
        if (!itemId || itemId !== appModelId) {
          continue;
        }
        const itemName = this.readString(
          record.app_model_name,
          record.app_name,
          record.name
        );
        if (itemName) {
          return itemName;
        }
      }
    }

    return "";
  }

  private asRecord(value: unknown): Record<string, any> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    return value as Record<string, any>;
  }

  private readString(...values: unknown[]): string {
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

  private extractDisplayName(item: Record<string, any>): string {
    return (
      item.component_name ||
      item.service_cname ||
      item.service_alias ||
      item.service_id ||
      item.group_name ||
      item.app_name ||
      item.app_id ||
      item.team_alias ||
      item.team_name ||
      item.region_alias ||
      item.region_name ||
      item.app_model_name ||
      item.version ||
      item.name ||
      item.id ||
      ""
    );
  }

  private async publishTrace(
    params: ExecuteServerLlmRunParams,
    data: Record<string, unknown>
  ): Promise<void> {
    const traceId =
      typeof data.trace_id === "string" && data.trace_id
        ? data.trace_id
        : createServerId("trace");
    const tracePayload = {
      ...data,
      trace_id: traceId,
    };

    await this.deps.eventPublisher.publish({
      type: "chat.trace",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: tracePayload,
    });
  }

  private async publishAssistantMessage(
    params: ExecuteServerLlmRunParams,
    content: string,
    messageId?: string
  ): Promise<void> {
    const visibleContent = sanitizeScheduledTaskAssistantContent(
      params.actor.sourceSystem,
      content
    );
    await this.deps.eventPublisher.publish({
      type: "chat.message",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        role: "assistant",
        content: visibleContent,
        ...(messageId ? { message_id: messageId } : {}),
      },
    });
  }

  private async publishSuggestedActions(
    params: ExecuteServerLlmRunParams,
    payload:
      | ReturnType<typeof extractSuggestedActionsFromText>
      | null
  ): Promise<void> {
    if (!payload || payload.actions.length === 0) {
      return;
    }

    await this.deps.eventPublisher.publish({
      type: "chat.suggested_actions",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        summary: payload.summary,
        actions: payload.actions,
      },
    });
  }

  private async publishAssistantMessageStarted(
    params: ExecuteServerLlmRunParams,
    messageId: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "chat.message.started",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        role: "assistant",
      },
    });
  }

  private async publishAssistantMessageDelta(
    params: ExecuteServerLlmRunParams,
    messageId: string,
    delta: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "chat.message.delta",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        delta,
      },
    });
  }

  private async publishAssistantMessageCompleted(
    params: ExecuteServerLlmRunParams,
    messageId: string,
    content: string
  ): Promise<void> {
    const visibleContent = sanitizeScheduledTaskAssistantContent(
      params.actor.sourceSystem,
      content
    );
    await this.deps.eventPublisher.publish({
      type: "chat.message.completed",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        content: visibleContent,
      },
    });
  }

  private async publishAssistantReasoningStarted(
    params: ExecuteServerLlmRunParams,
    messageId: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "chat.message.reasoning.started",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        role: "assistant",
      },
    });
  }

  private async publishAssistantReasoningDelta(
    params: ExecuteServerLlmRunParams,
    messageId: string,
    delta: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "chat.message.reasoning.delta",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        delta,
      },
    });
  }

  private async publishAssistantReasoningCompleted(
    params: ExecuteServerLlmRunParams,
    messageId: string,
    reasoning: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "chat.message.reasoning.completed",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        message_id: messageId,
        reasoning,
      },
    });
  }

  private async publishRunStatus(
    params: ExecuteServerLlmRunParams,
    status: string
  ): Promise<void> {
    await this.deps.eventPublisher.publish({
      type: "run.status",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        status,
      },
    });
  }
}

function isRefreshableBaseSystemMessage(message: ChatMessage): boolean {
  if (message.role !== "system" || isCompactionSummaryMessage(message)) {
    return false;
  }
  const content = message.content ?? "";
  return !(
    content.startsWith("## Current Session Context") ||
    content.startsWith("[Context anchor") ||
    content.startsWith("[Follow-up turn]") ||
    content.startsWith("## 定时任务输出约束") ||
    content.startsWith("## Rainbond Console MCP 可用性")
  );
}

function isUnknownMutationTransportError(message: string): boolean {
  return /Rainbond MCP request failed with status 5\d\d|ECONNRESET|ETIMEDOUT|ECONNREFUSED|fetch failed|Read timed out|ReadTimeoutError|SocketTimeout|aborted/i.test(
    message
  );
}

/**
 * Returns the set of property names declared by the MCP tool's
 * inputSchema, or null when the schema is missing/unparseable. Callers
 * treat null as "no constraint, accept everything" to preserve legacy
 * behavior on tools that don't declare a schema.
 */
function collectToolPropertyNames(
  mcpTool: McpToolDefinition | undefined
): Set<string> | null {
  if (!mcpTool || !mcpTool.inputSchema) return null;
  const schema = mcpTool.inputSchema as Record<string, unknown>;
  const properties = schema.properties;
  if (!properties || typeof properties !== "object") return null;
  return new Set(Object.keys(properties));
}
