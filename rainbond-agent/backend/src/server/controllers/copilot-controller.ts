import { persistActiveSkills } from "../skills/session-skill-state.js";
import { createHash } from "node:crypto";
import type { RequestActor } from "../../shared/types.js";
import { SHARED_SESSION_TENANT_ID } from "../../shared/session-scope.js";
import { PersistedEventPublisher } from "../events/persisted-event-publisher.js";
import { BlockEventSequenceAllocator } from "../events/event-sequence-allocator.js";
import { createSseBroker, type SseBroker } from "../events/sse-broker.js";
import type { RainbondQueryToolClient } from "../integrations/rainbond-mcp/query-tools.js";
import { copilotRoutes } from "../routes/copilot-routes.js";
import { createServerId } from "../utils/id.js";
import {
  createInMemoryRunResumer,
  type RecoverableRunResumer,
  type RunResumer,
} from "../runtime/run-resumer.js";
import {
  createRunExecutionState,
  recordCompletedMutationTarget,
  type RunExecutionState,
} from "../runtime/run-execution-state.js";
import { ServerLlmExecutor, type ServerChatClient } from "../runtime/server-llm-executor.js";
import { createServerChatClientResolver } from "../runtime/server-chat-client-resolver.js";
import { retryCreateAppOnNameCollision } from "../runtime/create-app-collision-retry.js";
import { getRunAbortRegistry } from "../runtime/run-abort-registry.js";
import { forceCancelRun as forceCancelRunRecord } from "../runtime/force-cancel-run.js";
import { performAsyncHardDelete } from "../runtime/clear-worker.js";
import { truncateOnAbort } from "../runtime/truncate-on-abort.js";
import { truncateToolMessageContent } from "../runtime/tool-message-truncate.js";
import { capPriorTurnMessages } from "../runtime/prior-turn-history.js";
import { resolveToolTimeout } from "../integrations/rainbond-mcp/tool-timeouts.js";
import { CopilotApprovalService } from "../services/copilot-approval-service.js";
import {
  createInMemoryApprovalStore,
  type ApprovalRecord,
  type ApprovalSource,
  type ListApprovalsOptions,
  type ApprovalStore,
} from "../stores/approval-store.js";
import {
  createInMemoryApprovalPolicyStore,
  type ApprovalPolicyKind,
  type ApprovalPolicyStore,
} from "../stores/approval-policy-store.js";
import {
  createInMemoryEventStore,
  type EventRecord,
  type EventStore,
} from "../stores/event-store.js";
import {
  createInMemoryOperationRecordStore,
  type ListOperationLogsOptions,
  type OperationApprovalSummary,
  type OperationLogRecord,
  type OperationRecordDetail,
  type OperationRecordStore,
  type OperationTraceRecord,
} from "../stores/operation-record-store.js";
import {
  createInMemoryRunStore,
  cloneRunExecutionState,
  createRunRecord,
  type RunStore,
} from "../stores/run-store.js";
import {
  applyMessageUpdate,
  cloneChatMessages,
  createSessionRecord,
  createInMemorySessionStore,
  deriveCompletedToolCallIds,
  normalizeSessionScope,
  WEB_SESSION_SCOPE,
  toPendingWorkflowActionFromRunApproval,
  toRunPendingApproval,
  type SessionStore,
  type SessionScope,
} from "../stores/session-store.js";
import {
  createInMemoryScheduledTaskStore,
  type ScheduledTaskRecord,
  type ScheduledTaskRunEventRecord,
  type ScheduledTaskRunRecord,
  type ScheduledTaskStore,
  type ScheduledTaskType,
  type ScheduledTaskConcurrencyPolicy,
  type ScheduledTaskRunStatus,
} from "../stores/scheduled-task-store.js";
import { persistPriorTurnWithLock } from "../stores/persist-prior-turn-with-lock.js";
import {
  CopilotSessionService,
  isSessionOwnedByActor,
  type CreateSessionInput,
} from "../services/copilot-session-service.js";
import { deriveSessionTitle } from "../services/session-title.js";
import { CopilotRunService } from "../services/copilot-run-service.js";
import { WorkflowExecutor } from "../workflows/executor.js";
import type { WorkflowToolClientFactory } from "../workflows/executor.js";
import {
  isContinueWorkflowActionPrompt,
  isWorkflowContinuationReferencePrompt,
} from "../workflows/executor.js";
import type { SkillRouter } from "../skills/skill-router.js";
import type { WorkflowSummarizer } from "../skills/skill-summarizer.js";
import type { LoopLLMClient } from "../workflows/loop-runner.js";
import { logWorkflowDebug } from "../workflows/workflow-debug.js";
import { buildPendingWorkflowActionCompletion } from "../workflows/pending-action-result.js";
import { extractSuggestedActionsFromText } from "../runtime/suggested-actions.js";
import { attachResultRefToToolOutput } from "../services/mutation-navigation-ref.js";
import type {
  PendingLlmContinuation,
  PendingWorkflowAction,
  PendingWorkflowContinuation,
  SuggestedWorkflowAction,
} from "../stores/session-store.js";
import { getMutableToolPolicy } from "../integrations/rainbond-mcp/mutable-tool-policy.js";
import { BadRequestError, NotFoundError } from "../errors.js";
import type { TransactionRunner } from "../db/transaction-runner.js";
import type { TelemetryClient } from "../telemetry/types.js";
import { hashValue, redactSecrets } from "../telemetry/sanitize.js";
import {
  OperationLogProjector,
  operationTypeFromScope,
} from "../operation-records/operation-log-projector.js";
import {
  formatOperationContent,
  replaceOperationTargetIdentifiers,
} from "../operation-records/agent-tool-labels.js";
import type { RainSkillsAuditClient, RainSkillsSkillSnapshot } from "../operation-records/rainskills-audit-client.js";
import type { RainSkillsAuditImporter } from "../operation-records/rainskills-audit-importer.js";
import {
  analyzeScheduledTaskInspection,
  type ScheduledTaskInspectionConclusion,
  type ScheduledTaskPendingApprovalSummary,
} from "../scheduled-tasks/inspection-result-analyzer.js";
import {
  mergeScheduledTaskAssertions,
  normalizeManualScheduledTaskAssertions,
  SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
} from "../scheduled-tasks/inspection-assertion-extractor.js";
import {
  buildCompilingScheduledTaskAssertionContract,
  buildScheduledTaskAssertionContract,
  compileScheduledTaskAssertionContract,
} from "../scheduled-tasks/inspection-assertion-compiler.js";
import {
  buildAssertionFieldCatalogSnapshot,
  buildAssertionFieldCatalogSnapshotId,
  findAssertionFieldDefinition,
  SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
} from "../scheduled-tasks/inspection-assertion-field-catalog.js";
import { mapScheduledTaskObservations } from "../scheduled-tasks/inspection-observation-mapper.js";
import { runScheduledTaskAiJudge } from "../scheduled-tasks/inspection-ai-judge.js";
import { finalizeScheduledTaskInspectionRun } from "../scheduled-tasks/inspection-finalization-service.js";
import { buildScheduledTaskRunInspectionSnapshot } from "../scheduled-tasks/inspection-run-snapshot.js";
import { parseScheduledTaskNotificationPolicy } from "../scheduled-tasks/scheduled-task-notification-policy.js";
import { recoverScheduledTaskNotifications } from "../scheduled-tasks/scheduled-task-notification-recovery.js";
import {
  getScheduledTaskExecutionBlockReason,
} from "../scheduled-tasks/scheduled-task-execution-guard.js";
import type {
  AssertionFieldCatalogSnapshot,
  AssertionFieldCatalogSnapshotField,
  ScheduledTaskAssertion,
  ScheduledTaskAssertionExtractionSnapshot,
  ScheduledTaskResultMode,
} from "../scheduled-tasks/inspection-assertion-types.js";

interface ControllerDeps {
  /**
   * P0-2 step 3: cross-store transaction primitive. Optional — controllers
   * that don't pass one (tests, memory mode) get the prior best-effort
   * sequential behavior. Today it is consumed only by the async hard-delete
   * worker; the abort/run-completion/approval-decision boundaries listed in
   * design §3 decision 5 still rely on the prior sequence-of-writes path.
   *
   * TODO(P0-2 step 4 follow-up): wrap abortRun's run+session writeback,
   * the run-completion path inside server-llm-executor, and the approval
   * decision writeback inside CopilotApprovalService through this runner.
   * Each currently has logic intermingled with non-store side-effects (SSE
   * publish, abort registry, scope verification) that would need careful
   * refactoring to isolate the multi-store write block. Out of scope for
   * step 3 per the brief's "don't change controller business logic".
   */
  txRunner?: TransactionRunner;
  sessionStore?: SessionStore;
  runStore?: RunStore;
  approvalStore?: ApprovalStore;
  approvalPolicyStore?: ApprovalPolicyStore;
  eventStore?: EventStore;
  operationRecordStore?: OperationRecordStore;
  operationProjector?: OperationLogProjector;
  rainskillsAuditImporter?: RainSkillsAuditImporter;
  rainskillsAuditClient?: RainSkillsAuditClient;
  scheduledTaskStore?: ScheduledTaskStore;
  scheduledTaskNotificationReadiness?: (input: {
    enterpriseId: string;
    groupPolicyId?: string;
    chatId?: string;
  }) => Promise<{
    notification_ready: boolean;
    notification_reason: string | null;
    group?: {
      policyId: string;
      chatId: string;
      displayName?: string;
      status: "pending" | "active" | "disabled" | "revoked";
      expiresAt?: string;
    };
  }>;
  scheduledTaskNotifier?: {
    notify(task: ScheduledTaskRecord, run: ScheduledTaskRunRecord): Promise<void>;
  };
  broker?: SseBroker;
  eventPublisher?: PersistedEventPublisher;
  runResumer?: RunResumer;
  llmClient?: ServerChatClient | null;
  llmConfigProvider?: (ctx?: {
    enterpriseId?: string;
    sourceSystem?: string;
  }) => Promise<import("../../llm/types.js").LLMConfig>;
  workflowToolClientFactory?: WorkflowToolClientFactory;
  queryToolClientFactory?: (params: {
    actor: RequestActor;
    sessionId: string;
    runId?: string;
  }) => Promise<RainbondQueryToolClient> | RainbondQueryToolClient;
  enableRainbondAppAssistantWorkflow?: boolean;
  skillRouter?: SkillRouter;
  workflowSummarizer?: WorkflowSummarizer;
  loopLLMClient?: LoopLLMClient;
  /**
   * Post-turn compaction service. The server entrypoint wires it to the same
   * runtime LLM configuration as the conversation; tests may omit it.
   */
  compactionService?: import("../runtime/compaction.js").CompactionService;
  telemetry?: TelemetryClient;
  telemetryHashSalt?: string;
}

/**
 * Resolve the ordered active-skill list that the LLM executor should load
 * narratives for on this turn. Falls back to a single-element list built
 * from `selectedWorkflow` so sessions written before the activeSkillIds
 * field existed still work.
 */
function resolveActiveSkillIdsFromSession(session: {
  pendingWorkflowContinuation?: PendingWorkflowContinuation;
}): string[] {
  const continuation = session.pendingWorkflowContinuation;
  if (!continuation) return [];
  if (continuation.activeSkillIds && continuation.activeSkillIds.length > 0) {
    return [...continuation.activeSkillIds];
  }
  if (continuation.selectedWorkflow) {
    return [continuation.selectedWorkflow];
  }
  return [];
}

interface CreateSessionRequest {
  actor: RequestActor;
  /** Trusted process-internal channel scope. HTTP handlers never populate it. */
  scope?: SessionScope;
  body?: {
    context?: Record<string, unknown>;
  };
}

interface CreateMessageRunRequest {
  actor: RequestActor;
  /** Trusted process-internal channel scope. HTTP handlers never populate it. */
  scope?: SessionScope;
  /** Durable Feishu event-derived id. HTTP handlers never populate it. */
  internalRunId?: string;
  params: {
    sessionId: string;
  };
  body: {
    message: string;
    selected_action_id?: string;
    selected_action_key?: string;
    stream?: boolean;
    context?: Record<string, unknown>;
  };
}

interface StreamRunEventsRequest {
  actor: RequestActor;
  params: {
    sessionId: string;
    runId: string;
  };
  query?: {
    after_sequence?: string;
  };
}

interface DecideApprovalRequest {
  actor: RequestActor;
  params: {
    approvalId: string;
  };
  body: {
    decision: "approved" | "rejected";
    comment?: string;
    remember_policy?: { kind: ApprovalPolicyKind };
  };
}

function readContextString(
  context: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!context) {
    return "";
  }
  for (const key of keys) {
    const value = context[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function readContextInt(
  context: Record<string, unknown> | undefined,
  ...keys: string[]
): number {
  const raw = readContextString(context, ...keys);
  if (!raw) {
    return 0;
  }
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : 0;
}

function hasEnterpriseAdminRole(actor: RequestActor): boolean {
  const roles = actor.roles || [];
  return roles.some((role) => {
    const normalized = String(role).trim().toLowerCase();
    return (
      normalized === "admin" ||
      normalized === "owner" ||
      normalized === "enterprise_admin" ||
      normalized === "enterprise-admin" ||
      normalized === "管理员"
    );
  });
}

function assertEnterpriseAdmin(actor: RequestActor): void {
  if (!hasEnterpriseAdminRole(actor)) {
    const error = new Error(
      "Only enterprise administrators can view AI operation records."
    );
    (error as Error & { statusCode?: number; code?: string }).statusCode = 403;
    (error as Error & { statusCode?: number; code?: string }).code =
      "FORBIDDEN_ENTERPRISE_ADMIN_REQUIRED";
    throw error;
  }
}

function inferRainSkillsAuditTool(log: OperationLogRecord): string {
  if (log.source !== "rainskills_cli") return "";
  if (log.operationType.startsWith("rainbond_")) return log.operationType;
  const rawDescriptor = log.targetContext?.operation_descriptor;
  const descriptor = rawDescriptor && typeof rawDescriptor === "object" && !Array.isArray(rawDescriptor)
    ? rawDescriptor as Record<string, unknown>
    : undefined;
  const action = readContextString(descriptor, "action");
  if (!action) return "";
  const candidate = action.startsWith("rainbond_") ? action : `rainbond_${action}`;
  if (
    !candidate.includes("_ai_engine_") &&
    candidate !== "rainbond_install_platform_plugin"
  ) {
    return "";
  }
  return getMutableToolPolicy(candidate) ? candidate : "";
}

function shouldRepairRainSkillsAuditContent(
  log: OperationLogRecord,
  toolName: string
): boolean {
  if (!toolName) return false;
  if (log.operationType.startsWith("rainbond_")) return true;
  const content = log.operationContent || "";
  return !content || /ai engine|工作空间/i.test(content);
}

function serializeOperationLog(
  log: OperationLogRecord,
  question?: string,
  approvalSummary?: OperationApprovalSummary
) {
  const rainSkillsTool = inferRainSkillsAuditTool(log);
  const rainSkillsPolicy = rainSkillsTool
    ? getMutableToolPolicy(rainSkillsTool)
    : null;
  const operationType = rainSkillsTool
    ? operationTypeFromScope(rainSkillsPolicy?.scope || "enterprise", rainSkillsTool)
    : log.operationType;
  const rawOperationContent = shouldRepairRainSkillsAuditContent(log, rainSkillsTool)
    ? formatOperationContent({
        toolName: rainSkillsTool,
        input: log.targetContext,
      })
    : log.operationContent || "";
  const operationContent = log.source === "rainskills_cli"
    ? replaceOperationTargetIdentifiers(rawOperationContent, log.targetContext)
    : rawOperationContent;
  return {
    operation_id: log.operationId,
    session_id: log.sessionId,
    run_id: log.runId,
    task_id: log.taskId || null,
    task_run_id: log.taskRunId || null,
    user_id: log.userId,
    user: log.username || log.userId,
    username: log.username || "",
    enterprise_id: log.enterpriseId || "",
    source: log.source,
    operation_type: operationType,
    operation_time: log.createdAt,
    operation_content: operationContent,
    question: log.question || question || "",
    target_context: log.targetContext || {},
    status: log.status,
    risk: log.risk,
    tool_count: log.toolCount,
    approval_count: log.approvalCount,
    approval_summary: approvalSummary || {
      total: log.approvalCount,
      manual: log.approvalCount,
      auto: 0,
    },
    sensitive_redacted: log.sensitiveRedacted,
    created_at: log.createdAt,
    finished_at: log.finishedAt || null,
  };
}

function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function firstDisplayValue(
  context: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const value = displayValue(context[key]);
    if (value) return value;
  }
  return "";
}

function buildOperationContextView(
  log: OperationLogRecord
): Array<{ title: string; items: Array<{ label: string; value: string; key: string }> }> {
  const context = log.targetContext || {};
  const groups: Array<{
    title: string;
    items: Array<{ label: string; value: string; key: string }>;
  }> = [];
  const used = new Set<string>();
  const addGroup = (
    title: string,
    definitions: Array<{ label: string; key: string; keys: string[] }>
  ) => {
    const items = definitions
      .map((item) => {
        const value = firstDisplayValue(context, ...item.keys);
        if (!value) return null;
        item.keys.forEach((key) => used.add(key));
        return { label: item.label, value, key: item.key };
      })
      .filter(Boolean) as Array<{ label: string; value: string; key: string }>;
    if (items.length > 0) groups.push({ title, items });
  };

  addGroup("触发来源", [
    { label: "触发方式", key: "source", keys: ["source", "sourceSystem", "source_system"] },
    { label: "企业 ID", key: "enterprise_id", keys: ["enterprise_id", "enterpriseId"] },
    { label: "会话 ID", key: "session_id", keys: ["session_id", "sessionId"] },
    { label: "运行 ID", key: "run_id", keys: ["run_id", "runId"] },
  ]);
  addGroup("集群与团队", [
    { label: "集群", key: "region_name", keys: ["region_name", "regionName", "cluster"] },
    { label: "团队", key: "team_name", keys: ["team_display_name", "teamDisplayName", "team_alias", "teamAlias", "team_name", "teamName", "tenant_name", "tenantName"] },
  ]);
  addGroup("应用与组件", [
    { label: "应用", key: "app_name", keys: ["app_name", "appName", "group_name", "groupName"] },
    { label: "应用 ID", key: "app_id", keys: ["app_id", "appId", "group_id", "groupId"] },
    { label: "组件", key: "component_name", keys: ["component_alias", "componentAlias", "component_name", "componentName", "service_alias", "serviceAlias", "service_cname", "serviceCname"] },
    { label: "组件 ID", key: "component_id", keys: ["component_id", "componentId", "service_id", "serviceId"] },
  ]);
  addGroup("Kubernetes 资源", [
    { label: "命名空间", key: "namespace", keys: ["namespace"] },
    { label: "资源类型", key: "kind", keys: ["kind"] },
    { label: "资源名称", key: "name", keys: ["name", "resource_name", "resourceName"] },
  ]);

  const otherItems = Object.entries(context)
    .filter(([key, value]) => !used.has(key) && displayValue(value))
    .map(([key, value]) => ({
      label: key,
      key,
      value: displayValue(value),
    }));
  if (otherItems.length > 0) {
    groups.push({ title: "其他信息", items: otherItems });
  }
  return groups;
}

function traceTitle(trace: ReturnType<typeof serializeOperationTrace>): string {
  if (trace.output_summary) return trace.output_summary;
  if (trace.tool_name) return trace.tool_name;
  if (trace.skill_id) return trace.skill_id;
  switch (trace.event_type) {
    case "approval_requested":
      return "发起审批";
    case "approval_resolved":
      return "审批处理完成";
    case "tool_call_started":
      return "开始调用工具";
    case "tool_call_finished":
      return "工具调用完成";
    case "tool_call_failed":
      return "工具调用失败";
    case "run_completed":
      return "任务执行完成";
    case "run_failed":
      return "任务执行失败";
    default:
      return trace.event_type;
  }
}

function buildOperationExecutionTree(
  traces: ReturnType<typeof serializeOperationTrace>[]
) {
  const grouped = new Map<string, ReturnType<typeof serializeOperationTrace>[]>();
  const standalone: ReturnType<typeof serializeOperationTrace>[] = [];
  for (const trace of traces) {
    const key = trace.tool_call_id || trace.approval_id || "";
    if (!key) {
      standalone.push(trace);
      continue;
    }
    const current = grouped.get(key) || [];
    current.push(trace);
    grouped.set(key, current);
  }

  const nodes = Array.from(grouped.entries()).map(([key, items]) => {
    const sorted = [...items].sort((a, b) => a.sequence - b.sequence);
    const approval = sorted.find((trace) => trace.event_type === "approval_requested");
    const result =
      [...sorted].reverse().find((trace) =>
        ["tool_call_finished", "tool_call_failed", "approval_resolved"].includes(
          trace.event_type
        )
      ) || sorted[sorted.length - 1];
    const primary =
      sorted.find((trace) => trace.tool_name) ||
      sorted.find((trace) => trace.skill_id) ||
      sorted[0];
    return {
      id: key,
      type: primary.tool_name ? "mcp_call" : "approval",
      title: traceTitle(primary),
      sequence: sorted[0]?.sequence ?? 0,
      skill_id: primary.skill_id || null,
      tool_name: primary.tool_name || null,
      tool_call_id: primary.tool_call_id || null,
      approval: approval
        ? {
            approval_id: approval.approval_id,
            status: approval.approval_status,
            mode: approval.approval_mode,
            risk: approval.risk,
            summary: approval.output_summary,
            created_at: approval.created_at,
          }
        : null,
      result: result
        ? {
            event_type: result.event_type,
            status: result.error_message ? "failed" : result.approval_status,
            summary: result.output_summary,
            error_message: result.error_message,
            output_truncated: result.output_truncated,
            created_at: result.created_at,
          }
        : null,
      children: sorted.map((trace) => ({
        id: trace.trace_id,
        sequence: trace.sequence,
        type: trace.event_type,
        title: traceTitle(trace),
        trace,
      })),
    };
  });

  for (const trace of standalone) {
    nodes.push({
      id: trace.trace_id,
      type: trace.event_type,
      title: traceTitle(trace),
      sequence: trace.sequence,
      skill_id: trace.skill_id,
      tool_name: trace.tool_name,
      tool_call_id: trace.tool_call_id,
      approval: null,
      result: {
        event_type: trace.event_type,
        status: trace.error_message ? "failed" : trace.approval_status,
        summary: trace.output_summary,
        error_message: trace.error_message,
        output_truncated: trace.output_truncated,
        created_at: trace.created_at,
      },
      children: [
        {
          id: trace.trace_id,
          sequence: trace.sequence,
          type: trace.event_type,
          title: traceTitle(trace),
          trace,
        },
      ],
    });
  }

  return {
    nodes: nodes.sort((a, b) => a.sequence - b.sequence),
  };
}

function buildApprovalSummaryFromTraces(
  traces: ReturnType<typeof serializeOperationTrace>[]
): OperationApprovalSummary {
  const summary: OperationApprovalSummary = { total: 0, manual: 0, auto: 0 };
  const seen = new Set<string>();
  for (const trace of traces) {
    if (trace.event_type !== "approval_requested") continue;
    if (!trace.approval_id) continue;
    if (seen.has(trace.approval_id)) continue;
    seen.add(trace.approval_id);
    summary.total += 1;
    if (trace.approval_mode === "auto") {
      summary.auto += 1;
    } else {
      summary.manual += 1;
    }
  }
  return summary;
}

function serializeOperationTrace(trace: OperationTraceRecord) {
  return {
    trace_id: trace.traceId,
    sequence: trace.sequence,
    event_type: trace.eventType,
    skill_id: trace.skillId || null,
    tool_name: trace.toolName || null,
    tool_call_id: trace.toolCallId || null,
    risk: trace.risk,
    requires_approval: trace.requiresApproval,
    approval_id: trace.approvalId || null,
    approval_status: trace.approvalStatus,
    approval_mode: trace.approvalMode || "manual",
    decision_source: trace.decisionSource || null,
    approval_policy_id: trace.approvalPolicyId || null,
    resolved_by: trace.resolvedBy || null,
    input_json: trace.inputJson ?? null,
    output_summary: trace.outputSummary || "",
    output_truncated: trace.outputTruncated,
    error_message: trace.errorMessage || "",
    context_snapshot: trace.contextSnapshot || {},
    event_id: trace.eventId || null,
    root_skill_id: trace.rootSkillId || null,
    package_version: trace.skillVersion || null,
    source_revision: trace.skillRevision || null,
    content_sha256: trace.skillDigest || null,
    bundle_sha256: trace.skillBundleDigest || null,
    skill_profile: trace.skillProfile || null,
    skill_provenance: trace.skillProvenance || null,
    confirmation_type: trace.confirmationType || null,
    external_event_id: trace.externalEventId || null,
    created_at: trace.createdAt,
  };
}

function serializeOperationDetail(
  detail: OperationRecordDetail,
  question?: string,
  snapshot?: RainSkillsSkillSnapshot | null
) {
  const traces = detail.traces.map(serializeOperationTrace);
  const approvalSummary = buildApprovalSummaryFromTraces(traces);
  return {
    operation: serializeOperationLog(detail.log, question, approvalSummary),
    context: detail.log.targetContext || {},
    context_view: buildOperationContextView(detail.log),
    execution_tree: buildOperationExecutionTree(traces),
    skills: traces
      .filter((trace) => trace.event_type === "skill_selected" && trace.skill_id)
      .map((trace) => ({
        skill_id: trace.skill_id,
        name: trace.output_summary || trace.skill_id,
        root_skill_id: trace.root_skill_id,
        profile: trace.skill_profile,
        package_version: trace.package_version,
        source_revision: trace.source_revision,
        content_sha256: trace.content_sha256,
        bundle_sha256: trace.bundle_sha256,
        provenance: trace.skill_provenance,
        content: snapshot?.content ?? null,
        content_available: Boolean(snapshot),
      })),
    confirmation: detail.log.source === "rainskills_cli"
      ? { type: traces.find((trace) => trace.confirmation_type)?.confirmation_type || "rainskills_cli" }
      : null,
    tool_calls: traces.filter((trace) => trace.tool_name),
    approvals: traces
      .filter((trace) => trace.approval_id)
      .map((trace) => ({
        approval_id: trace.approval_id,
        risk: trace.risk,
        status: trace.approval_status,
        mode: trace.approval_mode,
        description: trace.output_summary,
        created_at: trace.created_at,
      })),
    traces,
    partial: !["completed", "failed", "cancelled", "rejected"].includes(
      detail.log.status
    ),
  };
}

function serializeApprovalRecord(approval: {
  approvalId: string;
  source: string;
  taskId?: string;
  taskRunId?: string;
  skillId: string;
  description: string;
  risk: string;
  scope?: string;
  status: string;
  requestedBy: string;
  requestedAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  comment?: string;
  decisionSource?: string;
  policyId?: string;
}) {
  return {
    approval_id: approval.approvalId,
    source: approval.source,
    task_id: approval.taskId || null,
    task_run_id: approval.taskRunId || null,
    skill_id: approval.skillId,
    description: approval.description,
    risk: approval.risk,
    scope: approval.scope || null,
    status: approval.status,
    requested_by: approval.requestedBy,
    requested_at: approval.requestedAt,
    resolved_by: approval.resolvedBy || null,
    resolved_at: approval.resolvedAt || null,
    comment: approval.comment || "",
    decision_source: approval.decisionSource || null,
    policy_id: approval.policyId || null,
  };
}

interface ScheduledTaskRunProjection {
  pendingApproval?: ScheduledTaskPendingApprovalSummary | null;
  inspectionConclusion?: ScheduledTaskInspectionConclusion;
}

function serializePendingApprovalSummary(
  pendingApproval?: ScheduledTaskPendingApprovalSummary | null
) {
  if (!pendingApproval) return null;
  return {
    count: pendingApproval.count,
    approval_id: pendingApproval.approvalId,
    task_run_id: pendingApproval.taskRunId,
    description: pendingApproval.description,
    risk: pendingApproval.risk,
    requested_at: pendingApproval.requestedAt,
  };
}

function serializeInspectionConclusion(
  conclusion?: ScheduledTaskInspectionConclusion
) {
  if (!conclusion) return null;
  return {
    status: conclusion.status,
    label: conclusion.label,
    confidence: conclusion.confidence,
    decision_source: conclusion.decisionSource || "deterministic",
    reason: conclusion.reason,
    handoff_action: conclusion.handoffAction,
    handoff_label: conclusion.handoffLabel,
    evidence: conclusion.evidence.map((item) => ({
      source: item.source,
      field: item.field,
      expected: item.expected,
      actual: item.actual,
      message: item.message,
    })),
    assertion_results: (conclusion.assertionResults || []).map((item) => ({
      assertion_id: item.assertion_id,
      description: item.description,
      field: item.field,
      operator: item.operator,
      expected: item.expected,
      actual: item.actual,
      matched: item.matched,
      severity: item.severity,
      confidence: item.confidence,
      source_tool: item.source_tool,
      source_event_sequence: item.source_event_sequence,
      metric_refs: item.metric_refs || [],
      message: item.message,
    })),
  };
}

function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function readBodyField(
  body: Record<string, unknown>,
  snakeCaseKey: string,
  camelCaseKey: string
): { present: boolean; value: unknown } {
  if (hasOwn(body, snakeCaseKey)) return { present: true, value: body[snakeCaseKey] };
  if (hasOwn(body, camelCaseKey)) return { present: true, value: body[camelCaseKey] };
  return { present: false, value: undefined };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

function buildStableLegacyAssertionIdentities(
  assertions: ScheduledTaskAssertion[]
): ScheduledTaskAssertion[] {
  const usedIds = new Set<string>();
  return assertions.map((assertion, index) => {
    const readableId = String(assertion.assertion_id || "legacy-assertion").trim() ||
      "legacy-assertion";
    if (!usedIds.has(readableId)) {
      usedIds.add(readableId);
      return readableId === assertion.assertion_id
        ? assertion
        : { ...assertion, assertion_id: readableId };
    }
    const {
      catalog_snapshot_id: _catalogSnapshotId,
      catalog_field_ref_id: _catalogFieldRefId,
      extraction_status: _extractionStatus,
      ...stableAssertion
    } = assertion;
    const digest = createHash("sha256")
      .update(stableJson({ index, assertion: stableAssertion }), "utf8")
      .digest("hex")
      .slice(0, 12);
    const base = `${readableId}__legacy_${index + 1}_${digest}`;
    let uniqueId = base;
    let suffix = 2;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${base}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(uniqueId);
    return { ...assertion, assertion_id: uniqueId };
  });
}

function inferLegacyAssertionValueType(
  assertion: ScheduledTaskAssertion
): AssertionFieldCatalogSnapshotField["value_type"] {
  if (
    assertion.value_type === "string" ||
    assertion.value_type === "number" ||
    assertion.value_type === "boolean" ||
    assertion.value_type === "object"
  ) {
    return assertion.value_type;
  }
  if (assertion.quantifier === "count") return "number";
  const sample = Array.isArray(assertion.expected)
    ? assertion.expected[0]
    : assertion.expected;
  if (typeof sample === "number") return "number";
  if (typeof sample === "boolean") return "boolean";
  if (sample && typeof sample === "object") return "object";
  return "string";
}

function buildCompositeAssertionCatalogSnapshot(params: {
  currentAssertions: ScheduledTaskAssertion[];
  legacyAssertions: ScheduledTaskAssertion[];
  previousSnapshot?: AssertionFieldCatalogSnapshot;
  previousCatalogVersion?: string;
}): AssertionFieldCatalogSnapshot {
  const currentMetricKeys = [
    ...new Set(
      params.currentAssertions
        .map((item) => item.metric_key || item.field)
        .filter((metricKey) => Boolean(findAssertionFieldDefinition(metricKey)))
    ),
  ];
  const currentSnapshot = buildAssertionFieldCatalogSnapshot(currentMetricKeys);
  const fields: AssertionFieldCatalogSnapshotField[] = currentSnapshot.fields.map(
    (field) => ({
      ...field,
      field_ref_id: `current:${field.metric_key}`,
      source_catalog_version: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
      quality: "current",
    })
  );

  for (const assertion of params.legacyAssertions) {
    const metricKey = assertion.metric_key || assertion.field;
    const fieldRefId =
      assertion.catalog_field_ref_id ||
      `legacy:${metricKey}:${assertion.assertion_id}`;
    const previous =
      params.previousSnapshot?.fields.find(
        (field) => field.field_ref_id === fieldRefId
      ) ||
      params.previousSnapshot?.fields.find(
        (field) => field.metric_key === metricKey
      );
    fields.push(
      previous
        ? {
            ...structuredClone(previous),
            field_ref_id: fieldRefId,
            source_catalog_version:
              assertion.field_catalog_version ||
              previous.source_catalog_version ||
              params.previousCatalogVersion ||
              "legacy",
            quality: "legacy",
          }
        : {
            field_ref_id: fieldRefId,
            metric_key: metricKey,
            subject: assertion.subject,
            value_type: inferLegacyAssertionValueType(assertion),
            ...(assertion.unit !== undefined ? { unit: assertion.unit } : {}),
            allowed_operators: [assertion.operator],
            allowed_quantifiers: [assertion.quantifier || "single"],
            source_catalog_version:
              assertion.field_catalog_version ||
              params.previousCatalogVersion ||
              "legacy",
            quality: "legacy",
          }
    );
  }

  return {
    snapshot_id: buildAssertionFieldCatalogSnapshotId(
      SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
      fields
    ),
    catalog_version: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
    fields,
  };
}

function toPendingApprovalSummary(
  approvals: ApprovalRecord[]
): ScheduledTaskPendingApprovalSummary | null {
  if (!approvals.length) return null;
  const first = approvals[0];
  return {
    count: approvals.length,
    approvalId: first.approvalId,
    taskRunId: first.taskRunId || "",
    description: first.description,
    risk: first.risk,
    requestedAt: first.requestedAt,
  };
}

function formatHandoffTarget(context: Record<string, unknown> | undefined): string {
  const parts = [
    readContextString(context, "region_alias", "regionName", "region_name", "cluster"),
    readContextString(context, "team_display_name", "team_name", "namespace"),
    readContextString(context, "app_name", "group_name", "app_id", "group_id"),
    readContextString(context, "component_name", "service_cname", "component_alias", "component_id", "service_id"),
  ].filter(Boolean);
  return parts.length ? parts.join(" / ") : "未指定目标";
}

function eventDataText(event: {
  eventType: string;
  eventData?: Record<string, unknown>;
}): string {
  const data = event.eventData || {};
  const candidates = [
    data.description,
    data.output_summary,
    data.summary,
    data.message,
    data.tool_name,
  ];
  const text = candidates.find((item) => typeof item === "string" && item.trim());
  return typeof text === "string" ? text.trim() : event.eventType;
}

function buildScheduledTaskHandoffDraft(params: {
  task: ScheduledTaskRecord;
  run: ScheduledTaskRunRecord;
  events: Array<{
    sequence: number;
    eventType: string;
    eventData?: Record<string, unknown>;
  }>;
  pendingApproval?: ScheduledTaskPendingApprovalSummary | null;
  conclusion: ScheduledTaskInspectionConclusion;
}): string {
  const { task, run, events, pendingApproval, conclusion } = params;
  const recentEvents = events
    .slice(-8)
    .map((event) => `- ${event.eventType}：${eventDataText(event)}`)
    .join("\n");
  const evidenceText = (conclusion.evidence || [])
    .map((item) => {
      const expected = item.expected ? `期望 ${item.expected}` : "无固定期望";
      const actual = item.actual ? `实际 ${item.actual}` : "未获取实际值";
      return `- ${item.source} ${item.field}：${expected}，${actual}。${item.message}`;
    })
    .join("\n");
  const assertionText = (conclusion.assertionResults || [])
    .map((item) => `- ${item.description}：${item.message}`)
    .join("\n");
  const pendingLine = pendingApproval
    ? `\n当前还有待审批操作：${pendingApproval.description}，风险等级：${pendingApproval.risk}。`
    : "";
  return [
    `请基于以下定时任务巡检结果继续分析，并给出下一步处理建议。`,
    ``,
    `任务名称：${task.name}`,
    `巡检目标：${formatHandoffTarget(run.targetContext || task.targetContext)}`,
    `执行状态：${run.status}`,
    `巡检结论：${conclusion.label}`,
    `判断依据：${conclusion.reason}`,
    assertionText ? `判断标准：\n${assertionText}` : "",
    evidenceText ? `结构化依据：\n${evidenceText}` : "",
    run.resultSummary ? `执行输出：${run.resultSummary}` : "",
    run.errorMessage ? `错误信息：${run.errorMessage}` : "",
    pendingLine.trim(),
    recentEvents ? `最近执行链路：\n${recentEvents}` : "",
    ``,
    `要求：先说明当前问题或需确认点，再说明你建议执行的操作。涉及新增、修改、删除、启动、停止、重启等操作时，继续走审批流程，不要绕过审批。`,
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function serializeScheduledTask(
  task: ScheduledTaskRecord,
  projection?: ScheduledTaskRunProjection & { latestRun?: ScheduledTaskRunRecord | null }
) {
  return {
    task_id: task.taskId,
    enterprise_id: task.enterpriseId,
    name: task.name,
    description: task.description || "",
    cron_expr: task.cronExpr,
    timezone: task.timezone,
    enabled: task.enabled,
    task_type: task.taskType,
    prompt: task.prompt,
    target_context: task.targetContext || {},
    result_mode: task.resultMode || "assertion",
    field_catalog_version: task.fieldCatalogVersion || null,
    field_catalog_snapshot: task.fieldCatalogSnapshot || null,
    assertion_extraction: task.assertionExtraction || null,
    inspection_engine_version: task.inspectionEngineVersion || null,
    assertions: task.assertions || [],
    approval_policy: task.approvalPolicy || null,
    notification_policy: task.notificationPolicy,
    concurrency_policy: task.concurrencyPolicy,
    timeout_seconds: task.timeoutSeconds,
    created_by: task.createdBy,
    updated_by: task.updatedBy || null,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
    latest_run: projection?.latestRun
      ? serializeScheduledTaskRun(projection.latestRun, projection)
      : null,
    pending_approval: serializePendingApprovalSummary(projection?.pendingApproval),
    inspection_conclusion: serializeInspectionConclusion(
      projection?.inspectionConclusion
    ),
  };
}

function serializeScheduledTaskRun(
  run: ScheduledTaskRunRecord,
  projection?: ScheduledTaskRunProjection
) {
  return {
    task_run_id: run.taskRunId,
    task_id: run.taskId,
    run_id: run.runId || null,
    session_id: run.sessionId || null,
    status: run.status,
    trigger_type: run.triggerType,
    scheduled_at: run.scheduledAt || null,
    started_at: run.startedAt || null,
    finished_at: run.finishedAt || null,
    actor_snapshot: run.actorSnapshot || {},
    target_context: run.targetContext || {},
    input_prompt: run.inputPrompt,
    result_mode: run.resultMode || "assertion",
    field_catalog_version: run.fieldCatalogVersion || null,
    field_catalog_snapshot: run.fieldCatalogSnapshot || null,
    assertion_extraction: run.assertionExtraction || null,
    inspection_engine_version: run.inspectionEngineVersion || null,
    assertions: run.assertions || [],
    notification_policy_snapshot: run.notificationPolicySnapshot,
    notification_group_policy_id_snapshot:
      run.notificationGroupPolicyIdSnapshot || null,
    notification_chat_id_snapshot: run.notificationChatIdSnapshot || null,
    result_summary: run.resultSummary || "",
    error_message: run.errorMessage || "",
    created_at: run.createdAt,
    updated_at: run.updatedAt,
    pending_approval: serializePendingApprovalSummary(projection?.pendingApproval),
    inspection_conclusion: serializeInspectionConclusion(
      projection?.inspectionConclusion
    ),
  };
}

function serializeScheduledTaskRunEvent(event: {
  taskRunId: string;
  sequence: number;
  eventType: string;
  eventData?: Record<string, unknown>;
  createdAt: string;
}) {
  return {
    task_run_id: event.taskRunId,
    sequence: event.sequence,
    event_type: event.eventType,
    event_data: event.eventData || {},
    created_at: event.createdAt,
  };
}

function cronFieldMatches(field: string, value: number): boolean {
  const normalized = String(field || "*").trim();
  if (normalized === "*") return true;
  if (normalized.startsWith("*/")) {
    const step = Number(normalized.slice(2));
    return Number.isFinite(step) && step > 0 && value % step === 0;
  }
  return normalized
    .split(",")
    .map((part) => Number(part.trim()))
    .some((num) => Number.isFinite(num) && num === value);
}

function isScheduledTaskDue(task: ScheduledTaskRecord, now: Date): boolean {
  const expr = String(task.cronExpr || "").trim();
  const intervalMatch = expr.match(/^(\d+)m$/i);
  if (intervalMatch && intervalMatch[1]) {
    const minutes = Number(intervalMatch[1]);
    if (!Number.isFinite(minutes) || minutes <= 0) return false;
    return now.getMinutes() % minutes === 0;
  }
  const fields = expr.split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  return (
    cronFieldMatches(minute, now.getMinutes()) &&
    cronFieldMatches(hour, now.getHours()) &&
    cronFieldMatches(dayOfMonth, now.getDate()) &&
    cronFieldMatches(month, now.getMonth() + 1) &&
    cronFieldMatches(dayOfWeek, now.getDay())
  );
}

function scheduleMinuteKey(taskId: string, date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  return `${taskId}:${yyyy}${mm}${dd}${hh}${mi}`;
}

function readContextAppId(
  context: Record<string, unknown> | undefined,
  ...keys: string[]
): number {
  const raw = readContextString(context, ...keys);
  if (!raw) {
    return 0;
  }

  const numeric = Number(raw);
  if (Number.isFinite(numeric)) {
    return numeric;
  }

  const matched = raw.match(/(\d+)/);
  return matched && matched[1] ? Number(matched[1]) : 0;
}

function parseSnapshotRollbackVersion(message: string): string {
  const normalized = (message || "").trim();
  if (!normalized || !/(回滚|rollback)/i.test(normalized)) {
    return "";
  }

  const matched = normalized.match(/(\d+\.\d+\.\d+|\d+\.\d+)/);
  if (!matched || !matched[1]) {
    return "";
  }

  return matched[1];
}

function parseSnapshotCreateVersionInput(message: string): string {
  const normalized = (message || "").trim();
  if (!normalized) {
    return "";
  }

  const matched = normalized.match(/\b(v?\d+\.\d+(?:\.\d+)?)\b/i);
  return matched && matched[1] ? matched[1] : "";
}

function findSuggestedWorkflowAction(
  continuation: PendingWorkflowContinuation | undefined,
  message: string,
  selectedActionId?: string,
  selectedActionKey?: string
): SuggestedWorkflowAction | null {
  if (!continuation || !Array.isArray(continuation.suggestedActions)) {
    return null;
  }

  const suggestions = continuation.suggestedActions;
  if (suggestions.length === 0) {
    return null;
  }

  const normalized = (message || "").trim().toLowerCase();
  if (!normalized) {
    if (!selectedActionId && !selectedActionKey) {
      return null;
    }
  }

  const normalizedSelectedActionId = (selectedActionId || "").trim();
  if (normalizedSelectedActionId) {
    const matchedById = suggestions.find(
      (item) => (item.actionId || "").trim() === normalizedSelectedActionId
    );
    if (matchedById) {
      return matchedById;
    }
  }

  const normalizedSelectedActionKey = (selectedActionKey || "").trim().toUpperCase();
  if (normalizedSelectedActionKey) {
    const matchedByKey = suggestions.find(
      (item) => (item.optionKey || "").trim().toUpperCase() === normalizedSelectedActionKey
    );
    if (matchedByKey) {
      return matchedByKey;
    }
  }

  const optionMatch = normalized.match(/(?:方案|选项|option)\s*([a-z0-9一二三四]+)/i);
  if (optionMatch && optionMatch[1]) {
    const selectedKey = optionMatch[1].toUpperCase();
    const matchedByKey = suggestions.find(
      (item) => (item.optionKey || "").toUpperCase() === selectedKey
    );
    if (matchedByKey) {
      return matchedByKey;
    }
  }

  const matchedByLabel = suggestions.find((item) => {
    const label = (item.label || "").trim().toLowerCase();
    return !!label && normalized.includes(label);
  });
  if (matchedByLabel) {
    return matchedByLabel;
  }

  if (isWorkflowContinuationReferencePrompt(message)) {
    return (
      suggestions.find((item) => item.recommended) ||
      suggestions[0] ||
      null
    );
  }

  return null;
}

function splitAssistantContent(content: string): {
  visibleContent: string;
  suggestedPayload: ReturnType<typeof extractSuggestedActionsFromText> | null;
} {
  const suggestedPayload = extractSuggestedActionsFromText(content);
  if (!suggestedPayload) {
    return {
      visibleContent: content,
      suggestedPayload: null,
    };
  }

  return {
    visibleContent:
      suggestedPayload.mainContent || "已生成后续建议，请查看下方卡片。",
    suggestedPayload,
  };
}

function requestsRollbackToPreviousSnapshot(message: string): boolean {
  const normalized = (message || "").trim();
  if (!normalized || !/(回滚|rollback)/i.test(normalized)) {
    return false;
  }

  return /(上一个版本|上个版本|上一版本|前一个版本|上一个快照|上个快照|上一快照|previous version|previous snapshot)/i.test(
    normalized
  );
}

function requestsCloseWholeApp(message: string): boolean {
  const normalized = (message || "").trim();
  if (!normalized) {
    return false;
  }

  return /(关闭整个应用|关闭当前应用|关闭应用|停止整个应用|停止当前应用|停止应用|close.*app|stop.*app)/i.test(
    normalized
  );
}

function findPreviousSnapshotVersionId(
  payload: Record<string, unknown>
): number {
  if (!payload || !Array.isArray((payload as any).items)) {
    return 0;
  }

  const items = (payload as any).items as Array<Record<string, unknown>>;
  if (items.length < 2) {
    return 0;
  }

  return readContextInt(items[1], "version_id", "ID", "id");
}

function findPreviousSnapshotVersion(
  payload: Record<string, unknown>
): string {
  if (!payload || !Array.isArray((payload as any).items)) {
    return "";
  }

  const items = (payload as any).items as Array<Record<string, unknown>>;
  if (items.length < 2) {
    return "";
  }

  return readContextString(items[1], "version", "share_version", "snapshot_version");
}

async function hydrateVerticalScaleArguments(
  client: {
    callTool: <T = unknown>(
      name: string,
      arguments_: Record<string, unknown>
    ) => Promise<{ structuredContent: T }>;
  },
  arguments_: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (
    typeof arguments_.new_gpu === "number" ||
    typeof arguments_.team_name !== "string" ||
    typeof arguments_.region_name !== "string" ||
    typeof arguments_.service_id !== "string"
  ) {
    return arguments_;
  }

  try {
    const summary = await client.callTool<{
      service?: { container_gpu?: number | null };
    }>("rainbond_get_component_summary", {
      team_name: arguments_.team_name,
      region_name: arguments_.region_name,
      app_id: arguments_.app_id,
      service_id: arguments_.service_id,
      event_limit: 1,
    });
    const gpu = summary.structuredContent?.service?.container_gpu;

    return {
      ...arguments_,
      new_gpu: typeof gpu === "number" ? gpu : 0,
    };
  } catch {
    return {
      ...arguments_,
      new_gpu: 0,
    };
  }
}

/**
 * P0-3 step 5: translate the latest persisted trace event for a run
 * into a human-readable phase description for the rich 409 payload.
 * Falls back to "执行中" when the event_type is unrecognized so Tab B
 * never sees a blank phase.
 */
export function describePhase(event: EventRecord | null | undefined): string {
  if (!event) return "正在分析请求";
  const payload = (event.payload || {}) as Record<string, unknown>;
  switch (event.eventType) {
    case "llm.assistant.delta":
    case "chat.assistant.delta":
      return "正在生成回复";
    case "tool.started":
    case "chat.trace": {
      const data =
        typeof payload.data === "object" && payload.data !== null
          ? (payload.data as Record<string, unknown>)
          : payload;
      const toolName =
        (typeof data.tool_name === "string" && data.tool_name) ||
        (typeof data.toolName === "string" && data.toolName) ||
        "";
      return toolName ? `调用工具 ${toolName} 中` : "执行中";
    }
    case "approval.requested":
      return "等待审批";
    case "run.started":
    case "run.status":
      return "正在分析请求";
    default:
      return "执行中";
  }
}

const USER_MESSAGE_EXCERPT_LIMIT = 100;

export function buildUserMessageExcerpt(text: string | null | undefined): string {
  const value = (text ?? "").trim();
  if (value.length <= USER_MESSAGE_EXCERPT_LIMIT) return value;
  return `${value.slice(0, USER_MESSAGE_EXCERPT_LIMIT)}…`;
}

function findSnapshotVersionId(
  payload: Record<string, unknown>,
  targetVersion: string
): number {
  if (!payload || !Array.isArray((payload as any).items) || !targetVersion) {
    return 0;
  }

  const normalizedTarget = String(targetVersion).trim();
  const matched = (payload as any).items.find((item: Record<string, unknown>) => {
    const version =
      readContextString(item, "version", "share_version", "snapshot_version");
    return version === normalizedTarget;
  });

  if (!matched) {
    return 0;
  }

  return readContextInt(matched, "version_id", "ID", "id");
}

export function createCopilotController(deps: ControllerDeps = {}) {
  const sessionStore = deps.sessionStore ?? createInMemorySessionStore();
  const runStore = deps.runStore ?? createInMemoryRunStore();
  const approvalStore = deps.approvalStore ?? createInMemoryApprovalStore();
  const approvalPolicyStore =
    deps.approvalPolicyStore ?? createInMemoryApprovalPolicyStore();
  // P0-3 step 2: the async hard-delete worker needs direct access to the
  // event store to wipe a session's events. Default to in-memory so
  // existing tests that only override sessionStore/runStore keep working.
  const eventStore = deps.eventStore ?? createInMemoryEventStore();
  const operationRecordStore =
    deps.operationRecordStore ?? createInMemoryOperationRecordStore();
  const scheduledTaskStore =
    deps.scheduledTaskStore ?? createInMemoryScheduledTaskStore();
  const resolveScheduledTaskNotificationReadiness =
    deps.scheduledTaskNotificationReadiness;

  const getScheduledTaskNotificationReadiness = async (
    task: Pick<ScheduledTaskRecord, "enterpriseId">,
    expected?: { policyId: string; chatId: string }
  ) => {
    if (!resolveScheduledTaskNotificationReadiness) {
      return {
        notification_ready: false,
        notification_reason: "feishu_not_configured",
      };
    }
    return resolveScheduledTaskNotificationReadiness({
      enterpriseId: task.enterpriseId,
      ...(expected
        ? { groupPolicyId: expected.policyId, chatId: expected.chatId }
        : {}),
    });
  };

  const assertScheduledTaskNotificationReady = async (
    task: Pick<
      ScheduledTaskRecord,
      "enterpriseId" | "notificationPolicy"
    >
  ) => {
    if (task.notificationPolicy === "record_only") return undefined;
    const readiness = await getScheduledTaskNotificationReadiness(task);
    if (readiness.notification_ready && readiness.group) return readiness;
    throw Object.assign(new Error("Feishu notification is not ready"), {
      statusCode: 409,
      code: "feishu_group_notification_not_ready",
      reason: readiness.notification_reason || "feishu_not_configured",
    });
  };
  const notifyScheduledTaskRun = async (
    task: ScheduledTaskRecord,
    run: ScheduledTaskRunRecord
  ) => {
    if (!deps.scheduledTaskNotifier) return;
    try {
      await deps.scheduledTaskNotifier.notify(task, run);
    } catch {
      console.warn("[scheduled-task] Feishu notification enqueue failed", {
        taskRunId: run.taskRunId,
      });
    }
  };
  const buildScheduledTaskExecutionSnapshot = (
    task: ScheduledTaskRecord,
    notificationGroup?: { policyId: string; chatId: string }
  ) => {
    const snapshot = buildScheduledTaskRunInspectionSnapshot(
      task,
      notificationGroup
    );
    const executionBlockReason = getScheduledTaskExecutionBlockReason(task);
    if (!executionBlockReason) {
      return {
        resultMode: (task.resultMode || "assertion") as ScheduledTaskResultMode,
        ...snapshot,
      };
    }
    const fallbackWarning = `runtime_report_fallback:${executionBlockReason}`;
    return {
      resultMode: "report" as ScheduledTaskResultMode,
      ...snapshot,
      assertions: [],
      assertionExtraction: {
        ...(snapshot.assertionExtraction || {}),
        status: snapshot.assertionExtraction?.status || "unresolved",
        warnings: [
          ...(snapshot.assertionExtraction?.warnings || []),
          ...((snapshot.assertionExtraction?.warnings || []).includes(fallbackWarning)
            ? []
            : [fallbackWarning]),
        ],
      },
    };
  };
  const llmClientResolver = createServerChatClientResolver({
    llmClient: deps.llmClient,
    llmConfigProvider: deps.llmConfigProvider,
  });
  const launchScheduledTaskAssertionCompilation = (input: {
    tenantId: string;
    taskId: string;
    compileRequestId: string;
    updatedBy: string;
    compile: () => Promise<ReturnType<typeof buildScheduledTaskAssertionContract>>;
  }) => {
    void (async () => {
      let assertionContract: ReturnType<
        typeof buildScheduledTaskAssertionContract
      >;
      try {
        assertionContract = await input.compile();
      } catch {
        assertionContract = buildScheduledTaskAssertionContract({
          resultMode: "assertion",
          assertions: [],
          status: "unresolved",
          warnings: ["assertion_compilation_failed"],
        });
      }

      const current = await scheduledTaskStore.getTask(
        input.tenantId,
        input.taskId
      );
      if (
        !current ||
        current.assertionExtraction?.compile_request_id !== input.compileRequestId
      ) {
        return;
      }

      const executionBlockReason = getScheduledTaskExecutionBlockReason({
        resultMode: current.resultMode,
        assertions: assertionContract.assertions,
        assertionExtraction: assertionContract.assertionExtraction,
        fieldCatalogSnapshot: assertionContract.fieldCatalogSnapshot,
      });
      if (!executionBlockReason && current.enabled) {
        try {
          await assertScheduledTaskNotificationReady(current);
        } catch {
          assertionContract = {
            ...assertionContract,
            assertionExtraction: {
              ...assertionContract.assertionExtraction,
              warnings: [
                ...(assertionContract.assertionExtraction.warnings || []),
                "notification_not_ready",
              ],
            },
          };
        }
      }

      await scheduledTaskStore.completeAssertionCompilation(
        {
          ...current,
          fieldCatalogVersion: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
          fieldCatalogSnapshot: assertionContract.fieldCatalogSnapshot,
          assertionExtraction: assertionContract.assertionExtraction,
          inspectionEngineVersion: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
          assertions: assertionContract.assertions,
          updatedBy: input.updatedBy,
          updatedAt: new Date().toISOString(),
        },
        input.compileRequestId
      );
    })().catch((error) => {
      console.warn("[scheduled-task] assertion compilation failed", {
        taskId: input.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };
  const compileScheduledTaskAssertionUpdateContract = async (input: {
    task: ScheduledTaskRecord;
    prompt: string;
    targetContext: Record<string, unknown>;
    resultMode: ScheduledTaskResultMode;
    promptOrTargetChanged: boolean;
    resultModeChanged: boolean;
  }): Promise<ReturnType<typeof buildScheduledTaskAssertionContract>> => {
    const preservedManualAssertions = buildStableLegacyAssertionIdentities(
      (input.task.assertions || []).filter(
        (assertion) => assertion.source === "manual"
      )
    );
    const supportedManualAssertions: ScheduledTaskAssertion[] = [];
    const removedManualAssertions: ScheduledTaskAssertion[] = [];
    for (const assertion of preservedManualAssertions) {
      try {
        supportedManualAssertions.push(
          ...normalizeManualScheduledTaskAssertions([assertion])
        );
      } catch {
        removedManualAssertions.push(assertion);
      }
    }
    const compiledContract = await compileScheduledTaskAssertionContract({
      prompt: input.prompt,
      targetContext: input.targetContext,
      resultMode: input.resultMode,
      llmClient: await llmClientResolver.resolve({
        enterpriseId: input.task.enterpriseId,
      }),
      manualAssertions: supportedManualAssertions,
    });
    const compiled = compiledContract.assertions;
    const manualCount =
      supportedManualAssertions.length + removedManualAssertions.length;
    const baseWarnings =
      manualCount > 0
        ? [
            ...(input.promptOrTargetChanged
              ? ["prompt_or_target_changed"]
              : []),
            ...(input.resultModeChanged ? ["result_mode_changed"] : []),
          ]
        : compiled.length > 0
          ? []
          : ["no_assertions_compiled"];

    if (removedManualAssertions.length === 0) {
      return buildScheduledTaskAssertionContract({
        resultMode: input.resultMode,
        assertions: compiled,
        status:
          manualCount > 0 ? "manual_confirmation_required" : undefined,
        warnings: baseWarnings,
      });
    }

    const pendingLegacyAssertions = removedManualAssertions.map((assertion) => {
      const metricKey = assertion.metric_key || assertion.field;
      return {
        ...assertion,
        catalog_field_ref_id: `legacy:${metricKey}:${assertion.assertion_id}`,
      };
    });
    const combined = mergeScheduledTaskAssertions(
      compiled,
      pendingLegacyAssertions
    );
    const assertionsWithFieldRefs = combined.map((assertion) => {
      const metricKey = assertion.metric_key || assertion.field;
      return assertion.catalog_field_ref_id?.startsWith("legacy:")
        ? assertion
        : {
            ...assertion,
            catalog_field_ref_id: `current:${metricKey}`,
          };
    });
    const legacyAssertions = assertionsWithFieldRefs.filter((item) =>
      item.catalog_field_ref_id?.startsWith("legacy:")
    );
    const currentAssertions = assertionsWithFieldRefs.filter((item) =>
      item.catalog_field_ref_id?.startsWith("current:")
    );
    const compositeSnapshot = buildCompositeAssertionCatalogSnapshot({
      currentAssertions,
      legacyAssertions,
      previousSnapshot: input.task.fieldCatalogSnapshot,
      previousCatalogVersion: input.task.fieldCatalogVersion,
    });
    const assertions = assertionsWithFieldRefs.map((assertion) => {
      const isRemoved = assertion.catalog_field_ref_id?.startsWith("legacy:");
      return {
        ...assertion,
        catalog_snapshot_id: compositeSnapshot.snapshot_id,
        extraction_status: isRemoved
          ? "unresolved" as const
          : assertion.source === "manual"
            ? "manual_confirmation_required" as const
            : "resolved" as const,
      };
    });
    return {
      assertions,
      fieldCatalogSnapshot: compositeSnapshot,
      assertionExtraction: {
        status: "manual_confirmation_required",
        compiler_version: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
        catalog_snapshot_id: compositeSnapshot.snapshot_id,
        warnings: [
          ...baseWarnings,
          ...[
            ...new Set(
              legacyAssertions.map((item) => item.metric_key || item.field)
            ),
          ].map((metricKey) => `legacy_removed_metric:${metricKey}`),
        ],
        extracted_at: new Date().toISOString(),
      },
    };
  };
  const operationProjector =
    deps.operationProjector ?? new OperationLogProjector(operationRecordStore);
  const txRunner = deps.txRunner;
  const broker = deps.broker ?? createSseBroker(eventStore);
  const runResumer = deps.runResumer ?? createInMemoryRunResumer();
  const sequenceAllocator = new BlockEventSequenceAllocator(eventStore);
  const eventPublisher =
    deps.eventPublisher ??
    new PersistedEventPublisher(
      broker,
      deps.telemetry,
      async (event) => {
        const session = await sessionStore.getById(event.sessionId, event.tenantId);
        return session?.context || {};
      },
      sequenceAllocator,
      undefined,
      operationProjector
    );
  const sessionService = new CopilotSessionService(sessionStore);
  const runService = new CopilotRunService(runStore, sessionStore);
  const telemetryHashSalt = deps.telemetryHashSalt || "rainbond-agent";
  const workflowExecutor = new WorkflowExecutor({
    eventPublisher,
    sessionStore,
    runStore,
    workflowToolClientFactory: deps.workflowToolClientFactory,
    enableRainbondAppAssistantWorkflow:
      deps.enableRainbondAppAssistantWorkflow,
    skillRouter: deps.skillRouter,
    workflowSummarizer: deps.workflowSummarizer,
    loopLLMClient: deps.loopLLMClient,
  });
  const approvalService = new CopilotApprovalService({
    approvalStore,
    runStore,
    sessionStore,
    eventPublisher,
    broker,
    runResumer,
    approvalPolicyStore,
    txRunner,
  });
  const scheduledTaskLastFire = new Map<string, string>();

  const buildScheduledTaskRunProjection = async (
    run: ScheduledTaskRunRecord,
    options: {
      events?: ScheduledTaskRunEventRecord[];
      assertions?: ScheduledTaskAssertion[];
    } = {}
  ): Promise<ScheduledTaskRunProjection> => {
    const pendingApprovals = await approvalStore.list(run.tenantId, {
      sources: ["scheduled_task", "scheduled_task_test"],
      status: "pending",
      taskRunId: run.taskRunId,
      page: 1,
      pageSize: 20,
    });
    const pendingApproval = toPendingApprovalSummary(pendingApprovals.items);
    const events =
      options.events ||
      (await scheduledTaskStore.listRunEvents(run.tenantId, run.taskRunId));
    return {
      pendingApproval,
      inspectionConclusion:
        run.inspectionConclusion ||
        analyzeScheduledTaskInspection({
          run,
          pendingApproval,
          events,
          assertions:
            run.assertions ||
            options.assertions ||
            (await scheduledTaskStore.getTask(run.tenantId, run.taskId))?.assertions ||
            [],
        }),
    };
  };

  const buildLatestScheduledTaskProjection = async (
    task: ScheduledTaskRecord
  ): Promise<ScheduledTaskRunProjection & { latestRun?: ScheduledTaskRunRecord | null }> => {
    const latestRuns = await scheduledTaskStore.listRuns(task.tenantId, {
      taskId: task.taskId,
      page: 1,
      pageSize: 1,
    });
    const latestRun = latestRuns.items[0] || null;
    if (!latestRun) {
      return {
        latestRun: null,
        pendingApproval: null,
        inspectionConclusion: undefined,
      };
    }
    const events = await scheduledTaskStore.listRunEvents(
      task.tenantId,
      latestRun.taskRunId
    );
    return {
      latestRun,
      ...(await buildScheduledTaskRunProjection(latestRun, {
        events,
        assertions: task.assertions || [],
      })),
    };
  };

  const resolvePendingMcpClient = async (params: {
    actor: RequestActor;
    sessionId: string;
  }) => {
    const factory = deps.queryToolClientFactory ?? deps.workflowToolClientFactory;
    if (!factory) {
      throw new Error("MCP tool client factory is required");
    }
    return factory(params);
  };

  const emitTelemetry = async (
    input: Parameters<TelemetryClient["enqueue"]>[0]
  ) => {
    if (!deps.telemetry) return;
    try {
      await deps.telemetry.enqueue({
        ...input,
        context: input.context
          ? (redactSecrets(input.context) as Record<string, unknown>)
          : undefined,
        payload: input.payload
          ? (redactSecrets(input.payload) as Record<string, unknown>)
          : undefined,
      });
    } catch {
      // Telemetry must never affect the copilot request path.
    }
  };

  const hashActorField = (value: string | undefined) =>
    value ? hashValue(value, telemetryHashSalt) : undefined;

  const createLlmExecutor = async (_params: {
    actor: RequestActor;
    sessionId: string;
    scope?: SessionScope;
  }) => {
    return new ServerLlmExecutor({
      broker,
      eventPublisher,
      llmClient: deps.llmClient,
      llmConfigProvider: deps.llmConfigProvider,
      queryToolClientFactory: deps.queryToolClientFactory,
      requestApproval: async (input) => {
        await queuePendingActionApproval({ ...input, scope: _params.scope });
      },
      persistTurnHistory: async ({ actor, sessionId, runId, messages }) => {
        // F7 — wrap with optimistic lock so a concurrent compaction or a
        // recovery-cron sweep cannot silently overwrite a run's appended
        // history. On a second conflict the helper falls back to a raw
        // write so this run's tail is preserved (compaction loss in that
        // rare race is the lesser evil — compactAsync re-arms via its own
        // failure cooldown).
        await persistPriorTurnWithLock({
          sessionStore,
          sessionId,
          tenantId: actor.tenantId,
          enterpriseId: actor.enterpriseId,
          sourceSystem: actor.sourceSystem,
          runId,
          // Give compaction the full completed history. The persistence helper
          // applies the last-resort storage cap only after compaction skips or
          // fails, so older facts are not discarded before summarization.
          completedMessages: cloneChatMessages(messages),
          compactionService: deps.compactionService,
        });
      },
      // Persist deep-dive skill expansions onto the session's pending
      // workflow continuation so they survive across user turns. The
      // executor mutates messages[0] in-memory for the current run so
      // the LLM sees the new narrative immediately; this hook owns
      // durability for the next run.
      persistSkillSelection: async ({ actor, sessionId, runId, activeSkillIds }) => {
        await persistActiveSkills(sessionStore, {tenantId: actor.tenantId, sessionId, runId, activeSkillIds});
      },
      // P0-3 step 1: when an in-flight run is aborted, persist truncated
      // priorTurnMessages and clear the pending continuation/action slots
      // so the next message starts from a clean state and Anthropic
      // provider does not see orphan tool_calls.
      persistAbortTruncation: async ({ actor, sessionId, runId, truncatedMessages }) => {
        const latestSession = await sessionStore.getById(sessionId, actor.tenantId);
        if (latestSession) {
          await sessionStore.update(
            applyMessageUpdate(
              latestSession,
              capPriorTurnMessages(truncatedMessages),
              {
                pendingLlmContinuation: undefined,
                pendingWorkflowAction: undefined,
              }
            )
          );
        }
        const run = await runStore.getById(runId, actor.tenantId);
        if (run) {
          await runStore.update({
            ...run,
            status: "cancelled",
            errorMessage: run.errorMessage ?? "user_aborted",
            finishedAt: new Date().toISOString(),
          });
        }
      },
    });
  };

  const serializeToolResultForContinuation = (params: {
    pendingAction: PendingWorkflowAction;
    output: {
      isError: boolean;
      structuredContent: Record<string, unknown>;
      content: Array<{ type: string; text: string }>;
    };
  }): string => {
    const raw = JSON.stringify({
      isError: params.output.isError,
      structuredContent: params.output.structuredContent || {},
    });
    return truncateToolMessageContent(raw, {
      toolName: params.pendingAction.toolName,
    });
  };

  const buildRunExecutionState = (params: {
    runId: string;
    sessionId: string;
    tenantId: string;
    messageText: string;
    continuation?: PendingLlmContinuation;
    pendingAction?: PendingWorkflowAction;
    existingState?: RunExecutionState;
  }): RunExecutionState => {
    const state =
      cloneRunExecutionState(params.existingState) ??
      createRunExecutionState({
          runId: params.runId,
          sessionId: params.sessionId,
          tenantId: params.tenantId,
          initialMessage: params.messageText,
        });

    if (params.continuation) {
      state.messages = cloneChatMessages(params.continuation.messages);
      state.iteration = params.continuation.iteration;
      state.completedToolCallIds = deriveCompletedToolCallIds(state.messages);
    }

    if (params.pendingAction) {
      state.pendingApprovals = [toRunPendingApproval(params.pendingAction)];
    }

    state.nextStep = { type: "interruption" };
    state.status = "waiting_approval";
    state.finalOutput = null;
    return state;
  };

  const toExecutionStateContinuation = (
    state: RunExecutionState
  ): PendingLlmContinuation => ({
    iteration: state.iteration,
    messages: cloneChatMessages(state.messages),
    completedMutationTargets: state.completedMutationTargets?.map((target) => ({
      ...target,
    })),
  });

  const shouldResumeRunLoop = (state: RunExecutionState): boolean =>
    state.messages.some(
      (message) =>
        message.role === "assistant" &&
        Array.isArray(message.tool_calls) &&
        message.tool_calls.length > 0
    );

  const executePendingAction = async (params: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    scope?: SessionScope;
  }) => {
    let currentRun = await runStore.getById(
      params.runId,
      params.actor.tenantId
    );
    if (!currentRun) {
      throw new Error("Run not found");
    }

    let currentSession = await sessionService.getSession(
      params.sessionId,
      params.actor,
      params.scope
    );
    let currentExecutionState = buildRunExecutionState({
      runId: params.runId,
      sessionId: params.sessionId,
      tenantId: params.actor.tenantId,
      messageText: currentRun.messageText,
      continuation: currentSession.pendingLlmContinuation,
      pendingAction: currentSession.pendingWorkflowAction,
      existingState: currentRun.executionState,
    });
    let pendingAction = currentExecutionState.pendingApprovals[0]
      ? toPendingWorkflowActionFromRunApproval(
          currentExecutionState.pendingApprovals[0]
        )
      : currentSession.pendingWorkflowAction;
    if (!pendingAction) {
      if (
        currentRun.status === "completed" ||
        currentRun.status === "failed" ||
        currentRun.status === "cancelled"
      ) {
        runResumer.unregister(params.actor.tenantId, params.runId);
        return;
      }
      throw new Error("Pending workflow action not found");
    }

    const completedSummaries: string[] = [];
    const executedToolCalls: Array<{ name: string; status: string }> = [];

    while (pendingAction) {
      let traceToolName = pendingAction.toolName;
      let output: {
        isError: boolean;
        structuredContent: Record<string, unknown>;
        content: Array<{ type: string; text: string }>;
      };
      const traceId = createServerId("trace");

      await eventPublisher.publish({
        type: "chat.trace",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          trace_id: traceId,
          tool_call_id: pendingAction.toolCallId,
          tool_name: traceToolName,
          input: pendingAction.arguments,
        },
      });
      try {
        const client = await resolvePendingMcpClient({
          actor: params.actor,
          sessionId: params.sessionId,
        });
        const pendingArguments =
          pendingAction.toolName === "rainbond_vertical_scale_component"
            ? await hydrateVerticalScaleArguments(client as any, pendingAction.arguments)
            : pendingAction.arguments;
        // Apply per-tool timeout overrides on the approval-resume path too.
        // Without this, approved long operations (e.g. create_component_from_source
        // repo detection on a large repo) get the 30s default and die with
        // "This operation was aborted" while the backend is still working.
        output = await client.callTool(
          pendingAction.toolName,
          pendingArguments,
          {
            timeoutMs: resolveToolTimeout(pendingAction.toolName),
            onProgress: async (progress) => {
              await eventPublisher.publish({
                type: "chat.trace",
                tenantId: params.actor.tenantId,
                sessionId: params.sessionId,
                runId: params.runId,
                data: {
                  trace_id: traceId,
                  tool_call_id: pendingAction?.toolCallId,
                  tool_name: traceToolName,
                  input: pendingArguments,
                  progress,
                },
              });
            },
          }
        );
        pendingAction.arguments = pendingArguments;

        // The user already approved "create an app called <X>"; if the
        // backend rejects the literal name due to a same-team collision,
        // silently retry with -2/-3/-4 (regenerating k8s_app each time)
        // so the approved intent still resolves. The rename is reported
        // back to the LLM via a notice field on the structured result.
        if (pendingAction.toolName === "rainbond_create_app" && output.isError) {
          const retry = await retryCreateAppOnNameCollision({
            client: client as any,
            input: pendingArguments as Record<string, unknown>,
            firstError: output as any,
          });
          output = retry.output as typeof output;
          pendingAction.arguments = retry.finalInput;
        }
      } catch (error: any) {
        const errorMessage =
          error && typeof error.message === "string" && error.message
            ? error.message
            : "执行过程中发生错误，请稍后重试。";

        await sessionStore.update({
          ...currentSession,
          pendingWorkflowAction: undefined,
          pendingLlmContinuation: undefined,
        });
        currentExecutionState.nextStep = { type: "failed" };
        currentExecutionState.status = "failed";
        currentExecutionState.finalOutput = errorMessage;
        currentExecutionState.pendingApprovals = [];
        await runStore.update({
          ...currentRun,
          executionState: currentExecutionState,
          status: "failed",
          errorMessage,
          finishedAt: new Date().toISOString(),
        });
        runResumer.unregister(params.actor.tenantId, params.runId);

        await eventPublisher.publish({
          type: "run.error",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            code: "internal_error",
            message: errorMessage,
          },
        });
        await eventPublisher.publish({
          type: "run.status",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            status: "error",
          },
        });
        return;
      }

      const finalizedOutput = output;
      const traceOutput =
        pendingAction.kind === "mcp_tool"
          ? attachResultRefToToolOutput(
              pendingAction.toolName,
              pendingAction.arguments,
              finalizedOutput
            )
          : finalizedOutput;

      await eventPublisher.publish({
        type: "chat.trace",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          trace_id: traceId,
          tool_call_id: pendingAction.toolCallId,
          tool_name: traceToolName,
          input: pendingAction.arguments,
          output: traceOutput,
        },
      });

      const latestRunAfterTool = await runStore.getById(
        params.runId,
        params.actor.tenantId
      );
      if (
        !latestRunAfterTool ||
        latestRunAfterTool.status === "completed" ||
        latestRunAfterTool.status === "failed" ||
        latestRunAfterTool.status === "cancelled"
      ) {
        const latestSession = await sessionStore.getById(
          params.sessionId,
          params.actor.tenantId
        );
        if (latestSession?.latestRunId === params.runId) {
          await sessionStore.update({
            ...latestSession,
            pendingWorkflowAction: undefined,
            pendingLlmContinuation: undefined,
          });
        }
        runResumer.unregister(params.actor.tenantId, params.runId);
        return;
      }
      currentRun = latestRunAfterTool;
      const completion = buildPendingWorkflowActionCompletion(
        pendingAction,
        finalizedOutput
      );
      if (!finalizedOutput.isError) {
        recordCompletedMutationTarget(
          currentExecutionState,
          pendingAction.toolName,
          pendingAction.arguments
        );
      }
      completedSummaries.push(completion.summary);
      executedToolCalls.push({
        name: pendingAction.toolName,
        status: output.isError ? "error" : "success",
      });
      if (pendingAction.toolCallId) {
        currentExecutionState.messages.push({
          role: "tool",
          content: serializeToolResultForContinuation({
            pendingAction,
            output,
          }),
          name: pendingAction.toolName,
          tool_call_id: pendingAction.toolCallId,
        });
        if (
          !currentExecutionState.completedToolCallIds.includes(
            pendingAction.toolCallId
          )
        ) {
          currentExecutionState.completedToolCallIds.push(
            pendingAction.toolCallId
          );
        }
      }
      currentExecutionState.pendingApprovals = [];
      currentExecutionState.nextStep = { type: "run_again" };
      currentExecutionState.status = "running";
      currentExecutionState.finalOutput = null;
      const nextPendingLlmContinuation =
        currentExecutionState.messages.length > 0
          ? toExecutionStateContinuation(currentExecutionState)
          : undefined;

      const nextPendingAction: PendingWorkflowAction | undefined = pendingAction.followUpActions?.[0]
        ? {
            ...pendingAction.followUpActions[0],
            followUpActions:
              pendingAction.followUpActions.slice(1).length > 0
                ? pendingAction.followUpActions.slice(1)
                : undefined,
          }
        : undefined;

      if (nextPendingAction?.requiresApproval) {
        currentExecutionState.pendingApprovals = [
          toRunPendingApproval(nextPendingAction),
        ];
        currentExecutionState.nextStep = { type: "interruption" };
        currentExecutionState.status = "waiting_approval";
        await sessionStore.update({
          ...currentSession,
          pendingWorkflowAction: nextPendingAction,
          pendingLlmContinuation: nextPendingLlmContinuation,
        });
        await runStore.update({
          ...currentRun,
          executionState: currentExecutionState,
        });
        currentRun = {
          ...currentRun,
          executionState: currentExecutionState,
        };

        await eventPublisher.publish({
          type: "chat.message",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            role: "assistant",
            content: completedSummaries.join("\n"),
          },
        });
        runResumer.register(
          params.actor.tenantId,
          params.runId,
          async ({ runId }) => {
            await executePendingAction({
              actor: params.actor,
              sessionId: params.sessionId,
              runId,
              scope: params.scope,
            });
            await syncScheduledTaskRunFromRun({
              tenantId: params.actor.tenantId,
              runId,
            });
          }
        );

        await approvalService.createPendingApproval({
          actor: params.actor,
          sessionId: params.sessionId,
          runId: params.runId,
          skillId: nextPendingAction.toolName,
          description:
            nextPendingAction.description ||
            `执行 ${nextPendingAction.toolName}`,
          risk: nextPendingAction.risk || "high",
          scope: nextPendingAction.scope,
          source:
            (currentSession.context?.source as ApprovalSource | undefined) ||
            "chat",
          taskId:
            readContextString(currentSession.context, "task_id", "taskId") ||
            undefined,
          taskRunId:
            readContextString(
              currentSession.context,
              "task_run_id",
              "taskRunId"
            ) || undefined,
          approverPolicy:
            currentSession.context?.approval_policy &&
            typeof currentSession.context.approval_policy === "object"
              ? (currentSession.context.approval_policy as Record<string, unknown>)
              : undefined,
        });
        return;
      }

      if (!nextPendingAction) {
        if (
          nextPendingLlmContinuation &&
          currentExecutionState.nextStep.type === "run_again" &&
          shouldResumeRunLoop(currentExecutionState)
        ) {
          await sessionStore.update({
            ...currentSession,
            pendingWorkflowAction: undefined,
            pendingLlmContinuation: undefined,
          });
          await runStore.update({
            ...currentRun,
            executionState: currentExecutionState,
          });

          const llmExecutor = await createLlmExecutor({
            actor: params.actor,
            sessionId: params.sessionId,
            scope: {
              channel: currentSession.channel,
              conversationKey: currentSession.conversationKey,
            },
          });
          const llmOutcome = await llmExecutor.execute({
            actor: params.actor,
            sessionId: params.sessionId,
            runId: params.runId,
            message: currentRun.messageText,
            sessionContext: currentSession.context,
            activeSkillIds: resolveActiveSkillIdsFromSession(currentSession),
            continuation: toExecutionStateContinuation(currentExecutionState),
          });

          if (llmOutcome === "completed") {
            // Mirror the createMessageRun terminal-status fix at the
            // approval-continuation path. Without this, an approve-then-resume
            // run that the LLM finishes only publishes SSE run.status:done
            // and leaves the run row stuck at 'running' until recovery-cron
            // sweeps it, which trips the 409 conflict on the very next
            // sendMessage. Skip if another path already settled the row
            // (cancellation, failure, or a fresh approval gate).
            const latest = await runStore.getById(
              params.runId,
              params.actor.tenantId
            );
            if (
              latest &&
              latest.status !== "completed" &&
              latest.status !== "cancelled" &&
              latest.status !== "failed" &&
              latest.status !== "waiting_approval"
            ) {
              const completedRun = {
                ...latest,
                status: "completed" as const,
                finishedAt: new Date().toISOString(),
              };
              await runStore.update(completedRun);
              // Same race as createMessageRun: the executor's run.status:done
              // fired before this persist, so report success explicitly.
              await eventPublisher.reportRunCompleted({
                run: completedRun,
                sessionId: params.sessionId,
                context: currentSession.context || {},
              });
            }
            return;
          }
          if (llmOutcome === "interrupted") return;
        }

        await sessionStore.update({
          ...currentSession,
          pendingWorkflowAction: undefined,
          pendingLlmContinuation: undefined,
        });
        currentExecutionState.pendingApprovals = [];
        currentExecutionState.nextStep = { type: "final_output" };
        currentExecutionState.status = "completed";
        const assistantContent = completedSummaries.join("\n");
        const { visibleContent, suggestedPayload } = splitAssistantContent(
          assistantContent
        );
        currentExecutionState.finalOutput = visibleContent;
        await runStore.update({
          ...currentRun,
          executionState: currentExecutionState,
          status: "completed",
          finishedAt: new Date().toISOString(),
        });
        runResumer.unregister(params.actor.tenantId, params.runId);

        await eventPublisher.publish({
          type: "chat.message",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            role: "assistant",
            content: visibleContent,
          },
        });
        if (suggestedPayload) {
          await eventPublisher.publish({
            type: "chat.suggested_actions",
            tenantId: params.actor.tenantId,
            sessionId: params.sessionId,
            runId: params.runId,
            data: {
              summary: suggestedPayload.summary,
              actions: suggestedPayload.actions,
            },
          });
        }

        await eventPublisher.publish({
          type: "workflow.completed",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            workflow_id: "pending-workflow-action",
            workflow_stage: completion.workflowStage,
            next_action: completion.nextAction,
            structured_result: {
              ...completion.structuredResult,
              summary: visibleContent,
              ...(suggestedPayload
                ? { suggestedActions: suggestedPayload.actions }
                : {}),
              tool_calls: executedToolCalls,
            },
          },
        });
        await eventPublisher.publish({
          type: "run.status",
          tenantId: params.actor.tenantId,
          sessionId: params.sessionId,
          runId: params.runId,
          data: {
            status: "done",
          },
        });
        return;
      }

      currentSession = {
        ...currentSession,
        pendingWorkflowAction: nextPendingAction,
        pendingLlmContinuation: nextPendingLlmContinuation,
      };
      currentExecutionState.pendingApprovals = [];
      await sessionStore.update(currentSession);
      currentRun = {
        ...currentRun,
        executionState: currentExecutionState,
        status: "running",
      };
      await runStore.update(currentRun);
      pendingAction = nextPendingAction;
    }
  };

  const syncScheduledTaskRunFromRun = async (params: {
    tenantId: string;
    runId: string;
  }) => {
    const taskRun = await scheduledTaskStore.getRunByRunId(
      params.tenantId,
      params.runId
    );
    if (!taskRun) return;
    const run = await runStore.getById(params.runId, params.tenantId);
    if (!run) return;
    const now = new Date().toISOString();
    if (run.status === "waiting_approval") {
      await scheduledTaskStore.updateRun({
        ...taskRun,
        status: "waiting_approval",
        updatedAt: now,
      });
      return;
    }
    if (run.status === "completed") {
      const nextRun: ScheduledTaskRunRecord = {
        ...taskRun,
        status: "completed",
        finishedAt: run.finishedAt || now,
        resultSummary:
          run.executionState?.finalOutput || taskRun.resultSummary || "执行完成",
        updatedAt: now,
      };
      if (!nextRun.inspectionConclusion) {
        const finalized = await finalizeScheduledTaskInspectionRun({
          store: scheduledTaskStore,
          run: nextRun,
          now,
          buildConclusion: async ({ recordJudgeAttempt }) => {
            const events = await scheduledTaskStore.listRunEvents(
              nextRun.tenantId,
              nextRun.taskRunId
            );
            const observations = mapScheduledTaskObservations(
              events,
              nextRun.targetContext,
              nextRun.fieldCatalogSnapshot
            );
            const snapshotEnterpriseId = readContextString(
              nextRun.actorSnapshot,
              "enterprise_id",
              "enterpriseId"
            );
            const resolveEnterpriseId = async () =>
              snapshotEnterpriseId
                ? snapshotEnterpriseId
                : (
                    await scheduledTaskStore.getTask(
                      nextRun.tenantId,
                      nextRun.taskId
                    )
                  )?.enterpriseId;
            let judgeLlmClient:
              | Awaited<ReturnType<typeof llmClientResolver.resolve>>
              | null
              | undefined;
            const resolveJudgeLlmClient = async () => {
              if (judgeLlmClient !== undefined) return judgeLlmClient;
              const enterpriseId = await resolveEnterpriseId();
              judgeLlmClient = enterpriseId
                ? await llmClientResolver.resolve({ enterpriseId })
                : null;
              return judgeLlmClient;
            };
            const effectiveAssertions = nextRun.assertions || [];
            let conclusion = analyzeScheduledTaskInspection({
              run: nextRun,
              events,
              assertions: effectiveAssertions,
            });
            if (
              conclusion.status === "needs_confirmation" &&
              effectiveAssertions.length > 0
            ) {
              await recordJudgeAttempt();
              const judged = await runScheduledTaskAiJudge({
                llmClient: await resolveJudgeLlmClient(),
                prompt: nextRun.inputPrompt,
                targetContext: nextRun.targetContext,
                assistantOutput: nextRun.resultSummary,
                assertions: effectiveAssertions,
                observations,
              });
              if (judged) conclusion = judged;
            }
            return conclusion;
          },
        });
        if (!finalized.conclusion) return;
        nextRun.inspectionConclusion = finalized.conclusion;
        nextRun.inspectionConcludedAt =
          finalized.run.inspectionConcludedAt || now;
      }
      await scheduledTaskStore.updateRun(nextRun);
      const task = await scheduledTaskStore.getTask(nextRun.tenantId, nextRun.taskId);
      if (task) await notifyScheduledTaskRun(task, nextRun);
      return;
    }
    if (run.status === "failed" || run.status === "cancelled") {
      const nextRun: ScheduledTaskRunRecord = {
        ...taskRun,
        status: run.status,
        finishedAt: run.finishedAt || now,
        errorMessage: run.errorMessage || taskRun.errorMessage,
        updatedAt: now,
      };
      await scheduledTaskStore.updateRun(nextRun);
      const task = await scheduledTaskStore.getTask(nextRun.tenantId, nextRun.taskId);
      if (task) await notifyScheduledTaskRun(task, nextRun);
    }
  };

  const persistCompletedRunIfNeeded = async (params: {
    tenantId: string;
    runId: string;
    sessionId: string;
    context?: Record<string, unknown>;
  }) => {
    const latest = await runStore.getById(params.runId, params.tenantId);
    if (
      !latest ||
      latest.status === "completed" ||
      latest.status === "cancelled" ||
      latest.status === "failed" ||
      latest.status === "waiting_approval"
    ) {
      return;
    }
    const completedRun = {
      ...latest,
      status: "completed" as const,
      finishedAt: new Date().toISOString(),
    };
    await runStore.update(completedRun);
    await eventPublisher.reportRunCompleted({
      run: completedRun,
      sessionId: params.sessionId,
      context: params.context || {},
    });
  };

  if ("setFallback" in runResumer) {
    (runResumer as RecoverableRunResumer).setFallback(async ({
      tenantId,
      runId,
      approval,
    }) => {
      const session = await sessionStore.getById(approval.sessionId, tenantId);
      const run = await runStore.getById(runId, tenantId);
      if (!session || !run || !session.pendingWorkflowAction) return false;
      const feishuRequesterUserId = readContextString(
        session.context,
        "feishu_requester_user_id"
      );
      if (session.userId !== approval.requestedBy && feishuRequesterUserId !== approval.requestedBy) return false;
      const enterpriseId = readContextString(
        session.context,
        "enterprise_id",
        "enterpriseId"
      );
      const groupPolicyId = readContextString(session.context, "feishu_group_policy_id");
      const memberGrantId = readContextString(session.context, "feishu_member_grant_id");
      const delegatedByUserId = readContextString(session.context, "feishu_delegated_by_user_id");
      const policyRevision = Number(readContextString(session.context, "feishu_policy_revision"));
      const actor: RequestActor = {
        tenantId,
        userId: feishuRequesterUserId || session.userId,
        username: readContextString(session.context, "feishu_requester_username") || session.username || approval.requestedBy,
        sourceSystem: session.sourceSystem,
        authMode: session.channel === "feishu" ? "internal" : session.authMode,
        roles: session.channel === "feishu" ? ["enterprise_admin"] : [],
        ...(enterpriseId ? { enterpriseId } : {}),
        ...(session.teamName ? { tenantName: session.teamName } : {}),
        ...(groupPolicyId && memberGrantId && delegatedByUserId && Number.isInteger(policyRevision) && policyRevision > 0
          ? {
              groupDelegation: {
                groupPolicyId,
                memberGrantId,
                delegatedByUserId,
                policyRevision,
              },
            }
          : {}),
      };
      await executePendingAction({
        actor,
        sessionId: session.sessionId,
        runId,
        scope: {
          channel: session.channel,
          conversationKey: session.conversationKey,
        },
      });
      await syncScheduledTaskRunFromRun({ tenantId, runId });
      return true;
    });
  }

  const queuePendingActionApproval = async (params: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    pendingAction: PendingWorkflowAction;
    continuation?: PendingLlmContinuation;
    description: string;
    risk: "low" | "medium" | "high";
    scope?: SessionScope;
  }) => {
    const currentRun = await runStore.getById(params.runId, params.actor.tenantId);
    if (!currentRun) {
      throw new Error("Run not found");
    }

    const currentSession = await sessionService.getSession(
      params.sessionId,
      params.actor,
      params.scope
    );
    const normalizedPendingAction: PendingWorkflowAction = {
      kind: params.pendingAction.kind || "mcp_tool",
      toolName: params.pendingAction.toolName,
      toolCallId: params.pendingAction.toolCallId,
      requiresApproval: true,
      risk: params.pendingAction.risk || params.risk,
      scope:
        params.pendingAction.scope ||
        getMutableToolPolicy(params.pendingAction.toolName)?.scope,
      description: params.pendingAction.description || params.description,
      arguments: params.pendingAction.arguments,
      followUpActions: params.pendingAction.followUpActions,
    };
    const nextExecutionState = buildRunExecutionState({
      runId: params.runId,
      sessionId: params.sessionId,
      tenantId: params.actor.tenantId,
      messageText: currentRun.messageText,
      continuation: params.continuation,
      pendingAction: normalizedPendingAction,
      existingState: currentRun.executionState,
    });

    await sessionStore.update({
      ...currentSession,
      pendingWorkflowAction: normalizedPendingAction,
      pendingLlmContinuation: params.continuation,
    });
    await runStore.update({
      ...currentRun,
      executionState: nextExecutionState,
    });

    runResumer.register(
      params.actor.tenantId,
      params.runId,
      async ({ runId }) => {
        await executePendingAction({
          actor: params.actor,
          sessionId: params.sessionId,
          runId,
          scope: params.scope,
        });
        await syncScheduledTaskRunFromRun({
          tenantId: params.actor.tenantId,
          runId,
        });
      }
    );

    await approvalService.createPendingApproval({
      actor: params.actor,
      sessionId: params.sessionId,
      runId: params.runId,
      skillId: normalizedPendingAction.toolName,
      description:
        normalizedPendingAction.description ||
        `执行 ${normalizedPendingAction.toolName}`,
      risk: normalizedPendingAction.risk || params.risk,
      scope: normalizedPendingAction.scope,
      source:
        currentSession.sourceSystem === "feishu"
          ? "feishu"
          : (currentSession.context?.source as ApprovalSource | undefined) ||
            "chat",
      taskId: readContextString(currentSession.context, "task_id", "taskId") || undefined,
      taskRunId:
        readContextString(currentSession.context, "task_run_id", "taskRunId") ||
        undefined,
      approverPolicy:
        currentSession.context?.approval_policy &&
        typeof currentSession.context.approval_policy === "object"
          ? (currentSession.context.approval_policy as Record<string, unknown>)
          : undefined,
    });
  };

  const updateTaskRunStatus = async (
    taskRun: ScheduledTaskRunRecord,
    patch: Partial<ScheduledTaskRunRecord>
  ) => {
    await scheduledTaskStore.updateRun({
      ...taskRun,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  };

  const executeScheduledTaskRun = async (params: {
    task: ScheduledTaskRecord;
    taskRun: ScheduledTaskRunRecord;
    actor: RequestActor;
  }) => {
    const source: ApprovalSource =
      params.taskRun.triggerType === "manual_test"
        ? "scheduled_task_test"
        : "scheduled_task";
    const sessionId = createServerId("task_session");
    const runId = createServerId("run");
    const scheduledUserId = `scheduled:${params.taskRun.taskRunId}`;
    const now = new Date().toISOString();
    const taskActor: RequestActor = {
      ...params.actor,
      userId: scheduledUserId,
      username: params.actor.username || params.task.createdBy,
      displayName: params.actor.displayName || params.actor.username,
      sourceSystem: source,
    };
    const sessionContext = {
      ...(params.task.targetContext || {}),
      source,
      task_id: params.task.taskId,
      task_run_id: params.taskRun.taskRunId,
      scheduled_task_name: params.task.name,
      enterprise_id: params.task.enterpriseId,
      approval_policy: params.task.approvalPolicy || {},
    };

    try {
      await sessionStore.create(
        createSessionRecord({
          sessionId,
          tenantId: params.actor.tenantId,
          userId: scheduledUserId,
          username: params.actor.username,
          sourceSystem: source,
          authMode: params.actor.authMode,
          teamName: params.actor.tenantName,
          context: sessionContext,
          latestRunId: runId,
        })
      );
      await runStore.create(
        createRunRecord({
          runId,
          tenantId: params.actor.tenantId,
          sessionId,
          messageText: params.task.prompt,
          status: "running",
          startedAt: now,
        })
      );
      await updateTaskRunStatus(params.taskRun, {
        sessionId,
        runId,
        status: "running",
        startedAt: now,
      });
      await scheduledTaskStore.appendRunEvent({
        tenantId: params.actor.tenantId,
        taskRunId: params.taskRun.taskRunId,
        eventType: "task_run.started",
        eventData: {
          trigger_type: params.taskRun.triggerType,
          task_name: params.task.name,
        },
      });
      await scheduledTaskStore.appendRunEvent({
        tenantId: params.actor.tenantId,
        taskRunId: params.taskRun.taskRunId,
        eventType: "ai.plan.created",
        eventData: {
          summary:
            "已创建隔离任务执行上下文，开始按普通会话链路匹配 skills 并调用工具。",
          prompt: params.task.prompt,
          target_context: params.task.targetContext,
        },
      });

      let handledByWorkflow = false;
      try {
        handledByWorkflow = await workflowExecutor.execute({
          actor: taskActor,
          sessionId,
          runId,
          message: params.task.prompt,
        });
      } catch (workflowError) {
        await scheduledTaskStore.appendRunEvent({
          tenantId: params.actor.tenantId,
          taskRunId: params.taskRun.taskRunId,
          eventType: "ai.step.finished",
          eventData: {
            status: "warning",
            description: `Workflow 路由未完成，继续进入通用 AI 执行链路：${
              workflowError instanceof Error
                ? workflowError.message
                : String(workflowError)
            }`,
          },
        });
      }
      if (handledByWorkflow) {
        await persistCompletedRunIfNeeded({
          tenantId: params.actor.tenantId,
          runId,
          sessionId,
          context: sessionContext,
        });
        await syncScheduledTaskRunFromRun({
          tenantId: params.actor.tenantId,
          runId,
        });
        return;
      }

      const latestSession = await sessionStore.getById(
        sessionId,
        params.actor.tenantId
      );
      const llmExecutor = await createLlmExecutor({
        actor: taskActor,
        sessionId,
      });
      const llmOutcome = await llmExecutor.execute({
        actor: taskActor,
        sessionId,
        runId,
        message: params.task.prompt,
        sessionContext: latestSession?.context || sessionContext,
        activeSkillIds: latestSession
          ? resolveActiveSkillIdsFromSession(latestSession)
          : [],
      });
      if (llmOutcome === "unavailable") {
        throw new Error("LLM executor is not configured");
      }
      if (llmOutcome === "completed") {
        await persistCompletedRunIfNeeded({
          tenantId: params.actor.tenantId,
          runId,
          sessionId,
          context: sessionContext,
        });
      }
      await syncScheduledTaskRunFromRun({
        tenantId: params.actor.tenantId,
        runId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const latest = await scheduledTaskStore.getRun(
        params.actor.tenantId,
        params.taskRun.taskRunId
      );
      if (latest) {
        const failedRun: ScheduledTaskRunRecord = {
          ...latest,
          status: "failed",
          finishedAt: new Date().toISOString(),
          errorMessage: message,
          updatedAt: new Date().toISOString(),
        };
        await scheduledTaskStore.updateRun(failedRun);
        await notifyScheduledTaskRun(params.task, failedRun);
      }
      await scheduledTaskStore.appendRunEvent({
        tenantId: params.actor.tenantId,
        taskRunId: params.taskRun.taskRunId,
        eventType: "task_run.failed",
        eventData: { message },
      });
    }
  };

  const clearScopedSession = async (request: {
    actor: RequestActor;
    params: { sessionId: string };
    scope: SessionScope;
  }) => {
    const session = await sessionStore.getById(
      request.params.sessionId,
      request.actor.tenantId
    );
    if (!session) {
      return { status: 204, body: null as unknown };
    }
    if (
      !isSessionOwnedByActor(session, request.actor) ||
      session.channel !== request.scope.channel ||
      session.conversationKey !== request.scope.conversationKey
    ) {
      throw new NotFoundError("Session not found");
    }

    const runs = await runStore.listBySession(
      request.params.sessionId,
      request.actor.tenantId
    );
    const inFlight = runs.find(
      (run) => run.status === "running" || run.status === "waiting_approval"
    );
    if (inFlight) {
      try {
        await getRunAbortRegistry().requestAbort(
          inFlight.runId,
          request.actor.tenantId
        );
      } catch {
        await runStore.setCancelRequested(
          inFlight.runId,
          request.actor.tenantId,
          true
        );
      }
    }

    const scrubbed = applyMessageUpdate(session, [], {
      priorTurnMessagesRaw: null,
      priorTurnTokenEstimate: null,
      compactionState: "none",
      compactionCount: 0,
      pendingLlmContinuation: undefined,
      pendingWorkflowAction: undefined,
    });
    scrubbed.pendingWorkflowContinuation = undefined;
    scrubbed.verifiedScope = undefined;
    scrubbed.lastVerifiedScopeSignature = undefined;
    scrubbed.updatedAt = new Date().toISOString();
    await sessionStore.update(scrubbed);

    const marked = await sessionStore.markCleared(
      request.params.sessionId,
      request.actor.tenantId
    );
    if (!marked) {
      return { status: 204, body: null as unknown };
    }
    const clearedAt = new Date().toISOString();

    // Only the browser consumes session.cleared as an SSE transport signal.
    if (inFlight && request.scope.channel === WEB_SESSION_SCOPE.channel) {
      try {
        await eventPublisher.publish({
          type: "session.cleared",
          tenantId: request.actor.tenantId,
          sessionId: request.params.sessionId,
          runId: inFlight.runId,
          data: { cleared_at: clearedAt },
        });
      } catch {
        // The tombstone is authoritative; stream notification is best-effort.
      }
    }

    const sessionId = request.params.sessionId;
    const tenantId = request.actor.tenantId;
    setTimeout(() => {
      void performAsyncHardDelete(sessionId, tenantId, {
        sessionStore,
        runStore,
        approvalStore,
        approvalPolicyStore,
        eventStore,
        txRunner,
      }).catch((err) => {
        console.error(
          "[clear-worker] hard delete failed",
          { sessionId, tenantId },
          err
        );
      });
    }, 0);

    return {
      status: 202,
      body: { ack: true, cleared_at: clearedAt, degraded: false },
    };
  };

  return {
    async recoverScheduledTaskNotifications() {
      if (!deps.scheduledTaskNotifier) return { inspected: 0 };
      return recoverScheduledTaskNotifications({
        store: scheduledTaskStore,
        notifier: deps.scheduledTaskNotifier,
        tenantId: SHARED_SESSION_TENANT_ID,
      });
    },

    async recoverApprovedRuns(limit = 20) {
      return approvalService.recoverResumableApprovals(limit);
    },

    async runDueScheduledTasks(request?: { now?: Date }) {
      const now = request?.now || new Date();
      const result = await scheduledTaskStore.listTasks(SHARED_SESSION_TENANT_ID, {
        enabled: true,
        page: 1,
        pageSize: 100,
      });
      let triggered = 0;
      for (const task of result.items) {
        if (!isScheduledTaskDue(task, now)) continue;
        const key = scheduleMinuteKey(task.taskId, now);
        if (scheduledTaskLastFire.get(task.taskId) === key) continue;
        scheduledTaskLastFire.set(task.taskId, key);
        const notificationReadiness =
          task.notificationPolicy === "record_only"
            ? undefined
            : await getScheduledTaskNotificationReadiness(task);
        const notificationGroup = notificationReadiness?.notification_ready
          ? notificationReadiness.group
          : undefined;
        const running = await scheduledTaskStore.listRuns(task.tenantId, {
          taskId: task.taskId,
          page: 1,
          pageSize: 20,
        });
        if (
          task.concurrencyPolicy === "forbid" &&
          running.items.some((run) =>
            ["pending", "running", "waiting_approval"].includes(run.status)
          )
        ) {
          const skipped = await scheduledTaskStore.createRun({
            tenantId: task.tenantId,
            taskId: task.taskId,
            status: "skipped",
            triggerType: "schedule",
            scheduledAt: now.toISOString(),
            actorSnapshot: {
              user_id: "scheduled-system",
              enterprise_id: task.enterpriseId,
            },
            targetContext: task.targetContext,
            inputPrompt: task.prompt,
            ...buildScheduledTaskExecutionSnapshot(task, notificationGroup),
          });
          await scheduledTaskStore.appendRunEvent({
            tenantId: task.tenantId,
            taskRunId: skipped.taskRunId,
            eventType: "task_run.skipped",
            eventData: { reason: "previous_run_in_progress" },
          });
          await notifyScheduledTaskRun(task, skipped);
          continue;
        }
        const taskRun = await scheduledTaskStore.createRun({
          tenantId: task.tenantId,
          taskId: task.taskId,
          status: "pending",
          triggerType: "schedule",
          scheduledAt: now.toISOString(),
          actorSnapshot: {
            user_id: "scheduled-system",
            enterprise_id: task.enterpriseId,
          },
          targetContext: task.targetContext,
          inputPrompt: task.prompt,
          ...buildScheduledTaskExecutionSnapshot(task, notificationGroup),
        });
        const actor: RequestActor = {
          tenantId: task.tenantId,
          userId: "scheduled-system",
          username: "scheduled-system",
          sourceSystem: "scheduled_task",
          roles: ["enterprise_admin"],
          authMode: "internal",
          enterpriseId: task.enterpriseId,
          regionName: readContextString(task.targetContext, "region_name", "regionName"),
        };
        void executeScheduledTaskRun({ task, taskRun, actor });
        triggered += 1;
      }
      return { data: { triggered } };
    },

    async listScheduledTasks(request: {
      actor: RequestActor;
      query?: Record<string, string | undefined>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const result = await scheduledTaskStore.listTasks(request.actor.tenantId, {
        enabled:
          request.query?.enabled === undefined
            ? undefined
            : request.query.enabled === "true" || request.query.enabled === "1",
        query: request.query?.q,
        page: Number(request.query?.page || 1),
        pageSize: Number(request.query?.page_size || 10),
      });
      const data = await Promise.all(
        result.items.map(async (task) =>
          serializeScheduledTask(
            task,
            await buildLatestScheduledTaskProjection(task)
          )
        )
      );
      return {
        data,
        meta: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
        },
      };
    },

    async createScheduledTask(request: {
      actor: RequestActor;
      body: Record<string, unknown>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const body = request.body || {};
      const prompt = String(body.prompt || body.description || "");
      const targetContext =
        body.target_context && typeof body.target_context === "object"
          ? (body.target_context as Record<string, unknown>)
          : body.targetContext && typeof body.targetContext === "object"
            ? (body.targetContext as Record<string, unknown>)
            : {};
      const assertionsField = readBodyField(
        body,
        "assertions",
        "inspection_assertions"
      );
      const submittedAssertions = assertionsField.present
        ? normalizeManualScheduledTaskAssertions(assertionsField.value)
        : [];
      const explicitResultMode = readBodyField(body, "result_mode", "resultMode");
      const enterpriseId = String(
        body.enterprise_id || body.enterpriseId || request.actor.enterpriseId || ""
      );
      if (
        explicitResultMode.present &&
        explicitResultMode.value !== "report" &&
        explicitResultMode.value !== "assertion"
      ) {
        throw new BadRequestError("result_mode must be assertion or report");
      }
      const resultMode = (explicitResultMode.present
        ? explicitResultMode.value
        : "assertion") as ScheduledTaskResultMode;
      let notificationPolicy;
      try {
        notificationPolicy = parseScheduledTaskNotificationPolicy(
          body.notification_policy ?? body.notificationPolicy
        );
      } catch {
        throw Object.assign(new Error("Unsupported scheduled task notification policy"), {
          statusCode: 400,
          code: "invalid_notification_policy",
        });
      }
      const requestedEnabled =
        typeof body.enabled === "boolean" ? body.enabled : true;
      const compileRequestId = createServerId("scheduled_task_assertion_compile");
      const compileInBackground =
        resultMode === "assertion" && !assertionsField.present;
      const assertionContract = compileInBackground
        ? buildCompilingScheduledTaskAssertionContract({
            compileRequestId,
            requestedEnabled,
          })
        : buildScheduledTaskAssertionContract({
            resultMode,
            assertions:
              resultMode === "report" ? [] : submittedAssertions,
            status: resultMode === "report" ? "resolved" : undefined,
            warnings:
              resultMode === "report"
                ? ["result_mode_report"]
                : submittedAssertions.length === 0
                  ? ["explicit_empty_assertions"]
                  : [],
          });
      const enabled = requestedEnabled;
      if (enabled && !compileInBackground) {
        await assertScheduledTaskNotificationReady({
          enterpriseId,
          notificationPolicy,
        });
      }
      const task = await scheduledTaskStore.createTask({
        tenantId: request.actor.tenantId,
        enterpriseId,
        name: String(body.name || ""),
        description:
          typeof body.description === "string" ? body.description : undefined,
        cronExpr: String(body.cron_expr || body.cronExpr || "0 9 * * *"),
        timezone: String(body.timezone || "Asia/Shanghai"),
        enabled,
        taskType: (body.task_type || body.taskType || "kubernetes") as ScheduledTaskType,
        prompt,
        targetContext,
        resultMode,
        fieldCatalogVersion: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
        fieldCatalogSnapshot: assertionContract.fieldCatalogSnapshot,
        assertionExtraction: assertionContract.assertionExtraction,
        inspectionEngineVersion: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
        assertions: assertionContract.assertions,
        approvalPolicy:
          body.approval_policy && typeof body.approval_policy === "object"
            ? (body.approval_policy as Record<string, unknown>)
            : body.approvalPolicy && typeof body.approvalPolicy === "object"
              ? (body.approvalPolicy as Record<string, unknown>)
              : undefined,
        notificationPolicy,
        concurrencyPolicy: (body.concurrency_policy ||
          body.concurrencyPolicy ||
          "forbid") as ScheduledTaskConcurrencyPolicy,
        timeoutSeconds: Number(body.timeout_seconds || body.timeoutSeconds || 600),
        createdBy: request.actor.userId,
      });
      if (compileInBackground) {
        launchScheduledTaskAssertionCompilation({
          tenantId: task.tenantId,
          taskId: task.taskId,
          compileRequestId,
          updatedBy: request.actor.userId,
          compile: async () =>
            compileScheduledTaskAssertionContract({
              prompt,
              targetContext,
              resultMode,
              llmClient: await llmClientResolver.resolve({ enterpriseId }),
            }),
        });
      }
      return { data: serializeScheduledTask(task) };
    },

    async getScheduledTask(request: {
      actor: RequestActor;
      params: { taskId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      if (
        request.actor.sourceSystem === "feishu" &&
        (task.enterpriseId !== request.actor.enterpriseId ||
          task.createdBy !== request.actor.userId)
      ) {
        throw new NotFoundError("Scheduled task run not found");
      }
      return { data: serializeScheduledTask(task) };
    },

    async getScheduledTaskNotificationReadiness(request: {
      actor: RequestActor;
      params: { taskId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      const readiness = await getScheduledTaskNotificationReadiness(task);
      return {
        data: {
          task_id: task.taskId,
          notification_policy: task.notificationPolicy,
          notification_ready: readiness.notification_ready,
          notification_reason: readiness.notification_reason,
          group: readiness.group
            ? {
                policy_id: readiness.group.policyId,
                chat_id: readiness.group.chatId,
                display_name: readiness.group.displayName || null,
                status: readiness.group.status,
                expires_at: readiness.group.expiresAt || null,
              }
            : null,
        },
      };
    },

    async updateScheduledTask(request: {
      actor: RequestActor;
      params: { taskId: string };
      body: Record<string, unknown>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      const body = request.body || {};
      const nextPrompt =
        typeof body.prompt === "string" ? body.prompt : task.prompt;
      const nextTargetContext =
        body.target_context && typeof body.target_context === "object"
          ? (body.target_context as Record<string, unknown>)
          : body.targetContext && typeof body.targetContext === "object"
            ? (body.targetContext as Record<string, unknown>)
            : task.targetContext;
      const assertionsField = readBodyField(
        body,
        "assertions",
        "inspection_assertions"
      );
      const submittedAssertions = assertionsField.present
        ? normalizeManualScheduledTaskAssertions(assertionsField.value)
        : [];
      const resultModeField = readBodyField(body, "result_mode", "resultMode");
      if (
        resultModeField.present &&
        resultModeField.value !== "report" &&
        resultModeField.value !== "assertion"
      ) {
        throw new BadRequestError("result_mode must be assertion or report");
      }
      const nextResultMode =
        resultModeField.value === "report" || resultModeField.value === "assertion"
          ? resultModeField.value
          : task.resultMode || "assertion";
      let nextNotificationPolicy = task.notificationPolicy;
      if (
        Object.prototype.hasOwnProperty.call(body, "notification_policy") ||
        Object.prototype.hasOwnProperty.call(body, "notificationPolicy")
      ) {
        try {
          nextNotificationPolicy = parseScheduledTaskNotificationPolicy(
            body.notification_policy ?? body.notificationPolicy
          );
        } catch {
          throw Object.assign(new Error("Unsupported scheduled task notification policy"), {
            statusCode: 400,
            code: "invalid_notification_policy",
          });
        }
      }
      const promptOrTargetChanged =
        nextPrompt !== task.prompt ||
        stableJson(nextTargetContext) !== stableJson(task.targetContext);
      const resultModeChanged = nextResultMode !== (task.resultMode || "assertion");
      const assertionInputsChanged =
        assertionsField.present || promptOrTargetChanged || resultModeChanged;
      const requestedEnabled =
        typeof body.enabled === "boolean"
          ? body.enabled
          : task.assertionExtraction?.status === "compiling" &&
              typeof task.assertionExtraction.requested_enabled === "boolean"
            ? task.assertionExtraction.requested_enabled
            : task.enabled;
      const compileRequestId = createServerId("scheduled_task_assertion_compile");
      const compileInBackground =
        assertionInputsChanged &&
        nextResultMode === "assertion" &&
        !assertionsField.present;
      let nextFieldCatalogVersion = assertionInputsChanged
        ? SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION
        : task.fieldCatalogVersion;
      let nextInspectionEngineVersion = assertionInputsChanged
        ? SCHEDULED_TASK_ASSERTION_COMPILER_VERSION
        : task.inspectionEngineVersion;
      let assertionContract: ReturnType<typeof buildScheduledTaskAssertionContract>;
      if (!assertionInputsChanged) {
        assertionContract = {
          assertions: task.assertions || [],
          fieldCatalogSnapshot: task.fieldCatalogSnapshot as AssertionFieldCatalogSnapshot,
          assertionExtraction:
            task.assertionExtraction?.status === "compiling" &&
            typeof body.enabled === "boolean"
              ? {
                  ...task.assertionExtraction,
                  requested_enabled: body.enabled,
                }
              : task.assertionExtraction as ScheduledTaskAssertionExtractionSnapshot,
        };
      } else if (nextResultMode === "report") {
        assertionContract = buildScheduledTaskAssertionContract({
          resultMode: nextResultMode,
          assertions: [],
          status: "resolved",
          warnings: ["result_mode_report"],
        });
      } else if (assertionsField.present) {
        assertionContract = buildScheduledTaskAssertionContract({
          resultMode: nextResultMode,
          assertions: submittedAssertions,
          warnings:
            submittedAssertions.length === 0 ? ["explicit_empty_assertions"] : [],
        });
      } else {
        assertionContract = buildCompilingScheduledTaskAssertionContract({
          compileRequestId,
          requestedEnabled,
        });
      }
      const updated: ScheduledTaskRecord = {
        ...task,
        name: typeof body.name === "string" ? body.name : task.name,
        description:
          typeof body.description === "string" ? body.description : task.description,
        cronExpr:
          typeof body.cron_expr === "string"
            ? body.cron_expr
            : typeof body.cronExpr === "string"
              ? body.cronExpr
              : task.cronExpr,
        timezone:
          typeof body.timezone === "string" ? body.timezone : task.timezone,
        enabled: typeof body.enabled === "boolean" ? body.enabled : task.enabled,
        taskType: (body.task_type || body.taskType || task.taskType) as ScheduledTaskType,
        prompt: nextPrompt,
        targetContext: nextTargetContext,
        resultMode: nextResultMode,
        fieldCatalogVersion: nextFieldCatalogVersion,
        fieldCatalogSnapshot: assertionContract.fieldCatalogSnapshot,
        assertionExtraction: assertionContract.assertionExtraction,
        inspectionEngineVersion: nextInspectionEngineVersion,
        assertions: assertionContract.assertions,
        approvalPolicy:
          body.approval_policy && typeof body.approval_policy === "object"
            ? (body.approval_policy as Record<string, unknown>)
            : body.approvalPolicy && typeof body.approvalPolicy === "object"
              ? (body.approvalPolicy as Record<string, unknown>)
              : task.approvalPolicy,
        notificationPolicy: nextNotificationPolicy,
        concurrencyPolicy: (body.concurrency_policy ||
          body.concurrencyPolicy ||
          task.concurrencyPolicy) as ScheduledTaskConcurrencyPolicy,
        timeoutSeconds: Number(
          body.timeout_seconds || body.timeoutSeconds || task.timeoutSeconds
        ),
        updatedBy: request.actor.userId,
        updatedAt: new Date().toISOString(),
      };
      if (updated.enabled && !compileInBackground) {
        await assertScheduledTaskNotificationReady(updated);
      }
      await scheduledTaskStore.updateTask(updated);
      if (compileInBackground) {
        launchScheduledTaskAssertionCompilation({
          tenantId: updated.tenantId,
          taskId: updated.taskId,
          compileRequestId,
          updatedBy: request.actor.userId,
          compile: () =>
            compileScheduledTaskAssertionUpdateContract({
              task,
              prompt: nextPrompt,
              targetContext: nextTargetContext,
              resultMode: nextResultMode,
              promptOrTargetChanged,
              resultModeChanged,
            }),
        });
      }
      return { data: serializeScheduledTask(updated) };
    },

    async deleteScheduledTask(request: {
      actor: RequestActor;
      params: { taskId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      await scheduledTaskStore.deleteTask(
        request.actor.tenantId,
        request.params.taskId
      );
      return { data: { deleted: true } };
    },

    async recompileScheduledTaskAssertions(request: {
      actor: RequestActor;
      params: { taskId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");

      const manualAssertions: ScheduledTaskAssertion[] = [];
      for (const assertion of task.assertions || []) {
        if (assertion.source !== "manual") continue;
        try {
          manualAssertions.push(
            ...normalizeManualScheduledTaskAssertions([assertion])
          );
        } catch {
          throw new BadRequestError(
            `legacy manual assertion requires editing before recompilation: ${assertion.assertion_id}`
          );
        }
      }
      const resultMode = task.resultMode || "assertion";
      const assertionContract = await compileScheduledTaskAssertionContract({
        prompt: task.prompt,
        targetContext: task.targetContext,
        resultMode,
        llmClient:
          resultMode === "report"
            ? null
            : await llmClientResolver.resolve({
                enterpriseId: task.enterpriseId,
              }),
        manualAssertions,
      });
      const updated: ScheduledTaskRecord = {
        ...task,
        fieldCatalogVersion: SCHEDULED_TASK_ASSERTION_FIELD_CATALOG_VERSION,
        fieldCatalogSnapshot: assertionContract.fieldCatalogSnapshot,
        assertionExtraction: assertionContract.assertionExtraction,
        inspectionEngineVersion: SCHEDULED_TASK_ASSERTION_COMPILER_VERSION,
        assertions: assertionContract.assertions,
        updatedBy: request.actor.userId,
        updatedAt: new Date().toISOString(),
      };
      await scheduledTaskStore.updateTask(updated);
      return { data: serializeScheduledTask(updated) };
    },

    async setScheduledTaskEnabled(request: {
      actor: RequestActor;
      params: { taskId: string };
      enabled: boolean;
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      if (request.enabled) await assertScheduledTaskNotificationReady(task);
      const updatedAt = new Date().toISOString();
      const changed = await scheduledTaskStore.setTaskEnabled(
        request.actor.tenantId,
        task.taskId,
        request.enabled,
        request.actor.userId,
        updatedAt
      );
      if (!changed) throw new NotFoundError("Scheduled task not found");
      const updated = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        task.taskId
      );
      if (!updated) throw new NotFoundError("Scheduled task not found");
      return { data: serializeScheduledTask(updated) };
    },

    async testScheduledTask(request: {
      actor: RequestActor;
      params: { taskId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        request.params.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      const notificationReadiness =
        await assertScheduledTaskNotificationReady(task);
      const running = await scheduledTaskStore.listRuns(request.actor.tenantId, {
        taskId: task.taskId,
        page: 1,
        pageSize: 20,
      });
      if (
        task.concurrencyPolicy === "forbid" &&
        running.items.some((run) =>
          ["pending", "running", "waiting_approval"].includes(run.status)
        )
      ) {
        const skipped = await scheduledTaskStore.createRun({
          tenantId: request.actor.tenantId,
          taskId: task.taskId,
          status: "skipped",
          triggerType: "manual_test",
          actorSnapshot: {
            user_id: request.actor.userId,
            username: request.actor.username,
            enterprise_id: task.enterpriseId,
          },
          targetContext: task.targetContext,
          inputPrompt: task.prompt,
          ...buildScheduledTaskExecutionSnapshot(
            task,
            notificationReadiness?.group
          ),
        });
        await scheduledTaskStore.appendRunEvent({
          tenantId: request.actor.tenantId,
          taskRunId: skipped.taskRunId,
          eventType: "task_run.skipped",
          eventData: { reason: "previous_run_in_progress" },
        });
        await notifyScheduledTaskRun(task, skipped);
        return { data: serializeScheduledTaskRun(skipped) };
      }
      const taskRun = await scheduledTaskStore.createRun({
        tenantId: request.actor.tenantId,
        taskId: task.taskId,
        status: "pending",
        triggerType: "manual_test",
        actorSnapshot: {
          user_id: request.actor.userId,
          username: request.actor.username,
          source_system: request.actor.sourceSystem,
          enterprise_id: task.enterpriseId,
        },
        targetContext: task.targetContext,
        inputPrompt: task.prompt,
        ...buildScheduledTaskExecutionSnapshot(
          task,
          notificationReadiness?.group
        ),
      });
      void executeScheduledTaskRun({
        task,
        taskRun,
        actor: request.actor,
      });
      return { data: serializeScheduledTaskRun(taskRun) };
    },

    async listScheduledTaskRuns(request: {
      actor: RequestActor;
      params?: { taskId?: string };
      query?: Record<string, string | undefined>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const result = await scheduledTaskStore.listRuns(request.actor.tenantId, {
        taskId: request.params?.taskId || request.query?.task_id,
        status: request.query?.status as ScheduledTaskRunStatus | undefined,
        page: Number(request.query?.page || 1),
        pageSize: Number(request.query?.page_size || 10),
      });
      const data = await Promise.all(
        result.items.map(async (run) =>
          serializeScheduledTaskRun(run, await buildScheduledTaskRunProjection(run))
        )
      );
      return {
        data,
        meta: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
        },
      };
    },

    async getScheduledTaskRun(request: {
      actor: RequestActor;
      params: { taskRunId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const run = await scheduledTaskStore.getRun(
        request.actor.tenantId,
        request.params.taskRunId
      );
      if (!run) throw new NotFoundError("Scheduled task run not found");
      return {
        data: serializeScheduledTaskRun(
          run,
          await buildScheduledTaskRunProjection(run)
        ),
      };
    },

    async createScheduledTaskRunHandoff(request: {
      actor: RequestActor;
      params: { taskRunId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const run = await scheduledTaskStore.getRun(
        request.actor.tenantId,
        request.params.taskRunId
      );
      if (!run) throw new NotFoundError("Scheduled task run not found");
      const task = await scheduledTaskStore.getTask(
        request.actor.tenantId,
        run.taskId
      );
      if (!task) throw new NotFoundError("Scheduled task not found");
      if (
        request.actor.sourceSystem === "feishu" &&
        (task.enterpriseId !== request.actor.enterpriseId ||
          task.createdBy !== request.actor.userId)
      ) {
        throw new NotFoundError("Scheduled task run not found");
      }
      const events = await scheduledTaskStore.listRunEvents(
        request.actor.tenantId,
        run.taskRunId
      );
      const projection = await buildScheduledTaskRunProjection(run, {
        events,
        assertions: task.assertions || [],
      });
      const conclusion =
        projection.inspectionConclusion ||
        analyzeScheduledTaskInspection({
          run,
          events,
          pendingApproval: projection.pendingApproval,
          assertions: task.assertions || [],
        });
      const context = {
        ...(task.targetContext || {}),
        ...(run.targetContext || {}),
        enterprise_id: task.enterpriseId,
        task_id: task.taskId,
        task_name: task.name,
        task_run_id: run.taskRunId,
        source: "scheduled_task_handoff",
        inspection_conclusion: serializeInspectionConclusion(conclusion),
      };
      return {
        data: {
          task_id: task.taskId,
          task_run_id: run.taskRunId,
          created_by: task.createdBy,
          source_session_id: run.sessionId || null,
          source_run_id: run.runId || null,
          context,
          message: buildScheduledTaskHandoffDraft({
            task,
            run,
            events,
            pendingApproval: projection.pendingApproval,
            conclusion,
          }),
          handoff_action: conclusion.handoffAction,
          handoff_label: conclusion.handoffLabel,
        },
      };
    },

    async listScheduledTaskRunEvents(request: {
      actor: RequestActor;
      params: { taskRunId: string };
      query?: Record<string, string | undefined>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const events = await scheduledTaskStore.listRunEvents(
        request.actor.tenantId,
        request.params.taskRunId,
        { afterSequence: Number(request.query?.after_sequence || 0) }
      );
      return {
        data: events
          .filter((event) => event.eventType !== "inspection.conclusion")
          .map(serializeScheduledTaskRunEvent),
      };
    },

    async listApprovals(request: {
      actor: RequestActor;
      query?: Record<string, string | undefined>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const source = request.query?.source as ApprovalSource | undefined;
      const options: ListApprovalsOptions = {
        source,
        sources: source ? undefined : ["scheduled_task", "scheduled_task_test"],
        status: request.query?.status as ListApprovalsOptions["status"],
        risk: request.query?.risk as ListApprovalsOptions["risk"],
        taskId: request.query?.task_id,
        taskRunId: request.query?.task_run_id,
        page: Number(request.query?.page || 1),
        pageSize: Number(request.query?.page_size || 10),
      };
      const result = await approvalStore.list(request.actor.tenantId, options);
      return {
        data: result.items.map(serializeApprovalRecord),
        meta: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
        },
      };
    },

    async getApproval(request: {
      actor: RequestActor;
      params: { approvalId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      const approval = await approvalStore.getById(
        request.params.approvalId,
        request.actor.tenantId
      );
      if (!approval) throw new NotFoundError("Approval not found");
      return { data: serializeApprovalRecord(approval) };
    },

    async listOperationRecords(request: {
      actor: RequestActor;
      query?: Record<string, string | undefined>;
    }) {
      assertEnterpriseAdmin(request.actor);
      const options: ListOperationLogsOptions = {
        userId: request.query?.user_id,
        source: request.query?.source as ListOperationLogsOptions["source"],
        approvalMode: request.query
          ?.approval_mode as ListOperationLogsOptions["approvalMode"],
        status: request.query?.status as ListOperationLogsOptions["status"],
        risk: request.query?.risk as ListOperationLogsOptions["risk"],
        operationType: request.query?.operation_type,
        query: request.query?.q,
        startTime: request.query?.start_time,
        endTime: request.query?.end_time,
        page: Number(request.query?.page || 1),
        pageSize: Number(request.query?.page_size || 10),
        externalEnterpriseId: request.actor.enterpriseId || "",
      };
      if (request.actor.enterpriseId) {
        await deps.rainskillsAuditImporter?.syncEnterprise(
          request.actor.tenantId, request.actor.enterpriseId, 300);
      }
      const result = await operationRecordStore.listLogs(
        request.actor.tenantId,
        options
      );
      return {
        data: result.items.map((log) =>
          serializeOperationLog(
            log,
            undefined,
            result.approvalSummaries[log.operationId]
          )
        ),
        meta: {
          page: result.page,
          page_size: result.pageSize,
          total: result.total,
          stats: result.stats,
        },
      };
    },

    async getOperationRecord(request: {
      actor: RequestActor;
      params: { operationId: string };
    }) {
      assertEnterpriseAdmin(request.actor);
      if (request.actor.enterpriseId) {
        await deps.rainskillsAuditImporter?.syncEnterprise(
          request.actor.tenantId, request.actor.enterpriseId, 300);
      }
      const detail = await operationRecordStore.getDetail(
        request.actor.tenantId,
        request.params.operationId
      );
      if (!detail) {
        const error = new Error("Operation record not found");
        (error as Error & { statusCode?: number; code?: string }).statusCode = 404;
        (error as Error & { statusCode?: number; code?: string }).code =
          "OPERATION_RECORD_NOT_FOUND";
        throw error;
      }
      if (detail.log.source === "rainskills_cli" &&
        detail.log.enterpriseId !== request.actor.enterpriseId) {
        const error = new Error("Operation record not found");
        (error as Error & { statusCode?: number; code?: string }).statusCode = 404;
        (error as Error & { statusCode?: number; code?: string }).code = "OPERATION_RECORD_NOT_FOUND";
        throw error;
      }
      const run = await runStore.getById(detail.log.runId, request.actor.tenantId);
      const skillTrace = detail.traces.find((trace) =>
        trace.eventType === "skill_selected" && trace.skillId && trace.skillDigest && trace.skillProfile);
      const snapshot = detail.log.source === "rainskills_cli" && skillTrace && request.actor.enterpriseId
        ? await deps.rainskillsAuditClient?.getSnapshot(
            request.actor.enterpriseId, skillTrace.skillId!, skillTrace.skillProfile!, skillTrace.skillDigest!)
        : null;
      return { data: serializeOperationDetail(detail, run?.messageText, snapshot) };
    },

    async createSession(request: CreateSessionRequest) {
      const sessionScope = normalizeSessionScope(request.scope);
      logWorkflowDebug("session.create.received", {
        actorTenantId: request.actor.tenantId,
        actorTenantName: request.actor.tenantName,
        actorEnterpriseId: request.actor.enterpriseId,
        bodyContextKeys: request.body?.context
          ? Object.keys(request.body.context)
          : [],
        bodyContext: request.body?.context || {},
      });

      const session = await sessionService.createSession({
        actor: request.actor,
        context: request.body?.context,
        scope: sessionScope,
      } satisfies CreateSessionInput);

      await emitTelemetry({
        event_kind: "agent.session.created",
        event_id: `evt_${session.sessionId}_created`,
        occurred_at: session.createdAt,
        tenant_id_hash: hashActorField(request.actor.tenantId),
        user_id_hash: hashActorField(request.actor.userId),
        session_id: session.sessionId,
        status: "success",
        context: request.body?.context || {},
        payload: {
          source_system: request.actor.sourceSystem,
          auth_mode: request.actor.authMode,
          session_channel: session.channel,
        },
      });

      return {
        data: {
          session_id: session.sessionId,
          tenant_id: session.tenantId,
          created_at: session.createdAt,
          status: session.status,
        },
      };
    },

    async getSession(request: {
      actor: RequestActor;
      params: { sessionId: string };
    }) {
      const session = await sessionService.getSession(
        request.params.sessionId,
        {
          tenantId: request.actor.tenantId,
          userId: request.actor.userId,
        },
        WEB_SESSION_SCOPE
      );
      const pendingApprovals = await approvalStore.listPendingBySession(
        request.params.sessionId,
        request.actor.tenantId
      );

      return {
        data: {
          session_id: session.sessionId,
          tenant_id: session.tenantId,
          status: session.status,
          latest_run_id: session.latestRunId,
          pending_workflow_action: session.pendingWorkflowAction
            ? {
                tool_name: session.pendingWorkflowAction.toolName,
                requires_approval: session.pendingWorkflowAction.requiresApproval,
                arguments: session.pendingWorkflowAction.arguments,
              }
            : null,
          pending_approvals: pendingApprovals.map((approval) => ({
            approval_id: approval.approvalId,
            description: approval.description,
            risk: approval.risk,
            scope: approval.scope,
          })),
        },
      };
    },

    async listSessions(request: {
      actor: RequestActor;
      query?: { limit?: string; offset?: string };
    }) {
      const limit = parseInt(request.query?.limit ?? "20", 10) || 20;
      const offset = parseInt(request.query?.offset ?? "0", 10) || 0;
      const records = await sessionStore.listByUser(
        request.actor.tenantId,
        request.actor.userId,
        {
          limit,
          offset,
          channel: WEB_SESSION_SCOPE.channel,
          conversationKey: WEB_SESSION_SCOPE.conversationKey,
        }
      );
      return {
        data: records.map((s) => ({
          session_id: s.sessionId,
          title: deriveSessionTitle(s),
          created_at: s.createdAt,
          updated_at: s.updatedAt,
        })),
      };
    },

    /**
     * P0-3 step 2: clear (soft-delete) a session, then schedule async
     * hard-delete. Sequence per design §4:
     *   1. Verify ownership (sessionStore.getById already filters out
     *      already-cleared records, so a second DELETE returns 204).
     *   2. If a run is in flight, fire the abort signal so the executor
     *      starts winding down immediately.
     *   3. Mark `cleared_at = now()` — every read path now sees
     *      not-found.
     *   4. Publish a `cleared` SSE on any active run stream so the
     *      browser closes its EventSource.
     *   5. Return 202 Accepted with `{ cleared_at, ack: true }`.
     *   6. Schedule async hard-delete (no await) — waits up to 35s for
     *      the run to settle, then physically deletes events/approvals/
     *      runs/session.
     */
    async clearSession(request: {
      actor: RequestActor;
      params: { sessionId: string };
      scope: SessionScope;
    }) {
      return clearScopedSession(request);
    },

    async deleteSession(request: {
      actor: RequestActor;
      params: { sessionId: string };
    }) {
      return clearScopedSession({ ...request, scope: WEB_SESSION_SCOPE });
    },

    async getSessionMessages(request: {
      actor: RequestActor;
      params: { sessionId: string };
    }) {
      let session;
      try {
        session = await sessionService.getSession(
          request.params.sessionId,
          {
            tenantId: request.actor.tenantId,
            userId: request.actor.userId,
          },
          WEB_SESSION_SCOPE
        );
      } catch {
        throw new NotFoundError("Session not found");
      }

      // Prefer the latest run's in-progress executionState.messages because
      // priorTurnMessages only commits on full LLM completion. A session
      // pausing at approval (or crashing mid-tool) leaves priorTurnMessages
      // stale; the active run still has the freshest user/assistant turn.
      const runs = await runStore.listBySession(
        request.params.sessionId,
        request.actor.tenantId
      );
      const latestRun = runs
        .slice()
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
      const sourceMessages =
        latestRun?.executionState?.messages?.length
          ? latestRun.executionState.messages
          : session.priorTurnMessages ?? [];
      const messages = sourceMessages.filter((m) => m.role !== "system");

      const pendingApprovals = await approvalStore.listPendingBySession(
        request.params.sessionId,
        request.actor.tenantId
      );

      return {
        data: {
          messages,
          pending_approvals: pendingApprovals.map((approval) => ({
            approval_id: approval.approvalId,
            description: approval.description,
            risk: approval.risk,
            scope: approval.scope,
          })),
        },
      };
    },

    /**
     * P0-3 step 1: abort an in-flight run.
     *  1. Verify session ownership.
     *  2. Look up the run; reject if not found or already terminal.
     *  3. Call registry.requestAbort which persists cancel_requested=1
     *     AND triggers the local AbortController (signals propagate into
     *     in-flight LLM and MCP fetch instantly).
     *  4. Return 202 Accepted equivalent payload.
     *
     * The actual status transition to 'cancelled' happens inside the
     * executor when its catch path runs the truncation protocol.
     */
    async abortRun(request: {
      actor: RequestActor;
      params: { sessionId: string; runId: string };
    }) {
      try {
        await sessionService.getSession(
          request.params.sessionId,
          {
            tenantId: request.actor.tenantId,
            userId: request.actor.userId,
          },
          WEB_SESSION_SCOPE
        );
      } catch {
        throw new NotFoundError("Session not found");
      }

      const run = await runStore.getById(
        request.params.runId,
        request.actor.tenantId
      );
      const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
        "completed",
        "failed",
        "cancelled",
      ]);
      if (!run || run.sessionId !== request.params.sessionId || TERMINAL_STATUSES.has(run.status)) {
        return {
          status: 404,
          body: { error: "run_not_found_or_terminal" },
        };
      }

      try {
        const registry = getRunAbortRegistry();
        await registry.requestAbort(
          request.params.runId,
          request.actor.tenantId
        );
      } catch (err: any) {
        // Only fall through when the registry literally hasn't been
        // initialized (boot-order edge case). For any other error —
        // most importantly a DB failure inside requestAbort's own
        // setCancelRequested call — rethrow so the HTTP layer can log
        // it. The previous blanket catch silently re-tried the same
        // failing DB write, masking the real cause and surfacing a
        // bare 500 to clients.
        const message = err?.message ?? String(err);
        if (message.includes("RunAbortRegistry has not been initialized")) {
          await runStore.setCancelRequested(
            request.params.runId,
            request.actor.tenantId,
            true
          );
        } else {
          throw err;
        }
      }

      return {
        status: 202,
        body: { cancel_acknowledged: true },
      };
    },

    /**
     * Force-clear a wedged/active run so the session unlocks immediately.
     * Backs the 409 conflict panel's "强制清除并重发": unlike `abortRun`
     * (async 202 that only flips status once a live executor reaches a
     * checkpoint), this synchronously runs the recovery truncation
     * protocol and commits the terminal status, so the very next message
     * POST no longer 409s — even when the run is a zombie left behind by a
     * crashed/OOM-killed executor (no live loop to consume the abort).
     */
    async forceCancelRun(request: {
      actor: RequestActor;
      params: { sessionId: string; runId: string };
    }) {
      try {
        await sessionService.getSession(
          request.params.sessionId,
          {
            tenantId: request.actor.tenantId,
            userId: request.actor.userId,
          },
          WEB_SESSION_SCOPE
        );
      } catch {
        throw new NotFoundError("Session not found");
      }

      const result = await forceCancelRunRecord(
        {
          runStore,
          sessionStore,
          // Graceful stop of a live loop on this pod. Mirror abortRun's
          // registry-not-initialized fallback so a boot-order edge case
          // still persists cancel_requested.
          requestAbort: async (runId, tenantId) => {
            try {
              const registry = getRunAbortRegistry();
              return await registry.requestAbort(runId, tenantId);
            } catch (err: any) {
              const message = err?.message ?? String(err);
              if (
                message.includes("RunAbortRegistry has not been initialized")
              ) {
                return runStore.setCancelRequested(runId, tenantId, true);
              }
              throw err;
            }
          },
        },
        {
          sessionId: request.params.sessionId,
          runId: request.params.runId,
          tenantId: request.actor.tenantId,
        }
      );

      if (result.outcome === "run_not_found") {
        return {
          status: 404,
          body: { error: "run_not_found_or_terminal" },
        };
      }

      if (result.outcome === "already_terminal") {
        // Idempotent: nothing to clear, the session is already unlocked.
        return {
          status: 200,
          body: { cleared: false, status: result.status },
        };
      }

      // Notify any tab still attached to this run's SSE stream so it
      // stops showing "AI 正在工作中" without waiting for a reconnect.
      try {
        await eventPublisher.publish({
          type: "run.status",
          tenantId: request.actor.tenantId,
          sessionId: request.params.sessionId,
          runId: request.params.runId,
          data: { status: "cancelled" },
        });
      } catch {
        // best-effort; the durable terminal write already unlocked it
      }

      return {
        status: 200,
        body: { cleared: true, status: "cancelled" },
      };
    },

    async cancelPendingApprovals(request: {
      actor: RequestActor;
      params: { sessionId: string };
    }) {
      try {
        await sessionService.getSession(
          request.params.sessionId,
          {
            tenantId: request.actor.tenantId,
            userId: request.actor.userId,
          },
          WEB_SESSION_SCOPE
        );
      } catch {
        throw new NotFoundError("Session not found");
      }

      const pending = await approvalStore.listPendingBySession(
        request.params.sessionId,
        request.actor.tenantId
      );

      let cancelled = 0;
      for (const approval of pending) {
        try {
          await approvalService.decide(approval.approvalId, {
            actor: request.actor,
            decision: "rejected",
            comment: "user_cancelled_session_pending",
          });
          cancelled += 1;
        } catch {
          // best-effort; another concurrent decide may have already resolved it
        }
      }

      return { data: { cancelled } };
    },

    async createMessageRun(request: CreateMessageRunRequest) {
      const sessionScope = normalizeSessionScope(request.scope);
      const trustedFeishuRequest =
        request.scope?.channel === "feishu" &&
        request.actor.authMode === "internal" &&
        request.actor.sourceSystem === "feishu";
      if (request.internalRunId && !trustedFeishuRequest) {
        throw new BadRequestError(
          "Internal run id requires trusted Feishu scope"
        );
      }
      const internalRunId = trustedFeishuRequest
        ? request.internalRunId
        : undefined;
      if (internalRunId && !/^run_fs_[a-f0-9]{48}$/.test(internalRunId)) {
        throw new BadRequestError("Invalid internal run id");
      }
      const buildRunResponse = (runId: string, sessionId: string) => ({
        data: {
          run_id: runId,
          session_id: sessionId,
          stream_url: copilotRoutes.streamRunEvents(sessionId, runId),
        },
      });
      if (request.body.context && Object.keys(request.body.context).length > 0) {
        await sessionService.updateSessionContext(
          request.params.sessionId,
          request.actor,
          request.body.context,
          sessionScope
        );
      }

      let previousSession = await sessionService.getSession(
        request.params.sessionId,
        request.actor,
        sessionScope
      );

      if (internalRunId) {
        const existing = await runStore.getById(
          internalRunId,
          request.actor.tenantId
        );
        if (existing) {
          if (
            existing.sessionId !== request.params.sessionId ||
            existing.messageText !== request.body.message
          ) {
            throw new BadRequestError(
              "Internal run id conflicts with existing run"
            );
          }
          return buildRunResponse(existing.runId, existing.sessionId);
        }
      }

      // P0-3 step 5: rich 409 — if the session's latest run is still
      // active (running / waiting_approval), reject the new message and
      // tell the caller what the other tab is doing so the UI can offer
      // a "stop & send" affordance.
      if (previousSession.latestRunId) {
        const latestRun = await runStore.getById(
          previousSession.latestRunId,
          request.actor.tenantId
        );
        if (
          latestRun &&
          (latestRun.status === "pending" ||
            latestRun.status === "running" ||
            latestRun.status === "waiting_approval")
        ) {
          // Pull the most recent trace event for current_phase. Cheap
          // single read; no schema change required.
          const recentEvents = await eventStore.listByRun(
            latestRun.runId,
            request.actor.tenantId,
            { limit: 5, order: "desc" }
          );
          const iteration =
            (latestRun.executionState?.iteration as number | undefined) ?? 0;

          // [diag-409] Dump everything we need to tell apart a real
          // concurrent run from a stuck/zombie run. Search /tmp/copilot.log
          // for "[diag-409]" after the user hits "另一个窗口在运行".
          const nowMs = Date.now();
          const startedAtMs = latestRun.startedAt
            ? new Date(latestRun.startedAt).getTime()
            : 0;
          const finishedAtMs = latestRun.finishedAt
            ? new Date(latestRun.finishedAt).getTime()
            : 0;
          console.log("[diag-409] run_in_progress conflict", {
            tenantId: request.actor.tenantId,
            userId: request.actor.userId,
            sessionId: request.params.sessionId,
            latestRunId: latestRun.runId,
            runStatus: latestRun.status,
            startedAt: latestRun.startedAt,
            ageMs: startedAtMs ? nowMs - startedAtMs : null,
            finishedAt: latestRun.finishedAt,
            finishedAgeMs: finishedAtMs ? nowMs - finishedAtMs : null,
            iteration,
            recentEvents: recentEvents.map((e) => ({
              type: e.eventType,
              seq: e.sequence,
              at: e.createdAt,
            })),
            sessionLatestRunId: previousSession.latestRunId,
          });

          return {
            status: 409,
            body: {
              error: "run_in_progress",
              current_run: {
                run_id: latestRun.runId,
                started_at: latestRun.startedAt,
                status: latestRun.status,
                user_message_excerpt: buildUserMessageExcerpt(
                  latestRun.messageText
                ),
                iteration,
                current_phase: describePhase(recentEvents[0]),
              },
              retry_after_seconds: 30,
            },
          };
        }

        if (
          latestRun &&
          (latestRun.status === "failed" || latestRun.status === "cancelled") &&
          (previousSession.pendingLlmContinuation ||
            previousSession.pendingWorkflowAction)
        ) {
          const repairedSession = applyMessageUpdate(
            previousSession,
            truncateOnAbort(
              previousSession.priorTurnMessages ?? [],
              "before_tool"
            ),
            {
              pendingLlmContinuation: undefined,
              pendingWorkflowAction: undefined,
            }
          );
          repairedSession.updatedAt = new Date().toISOString();
          await sessionStore.update(repairedSession);
          previousSession = repairedSession;
        }
      }

      let run;
      if (internalRunId) {
        const result = await runService.createRunIfAbsent({
          actor: request.actor,
          sessionId: request.params.sessionId,
          message: request.body.message,
          runId: internalRunId,
        });
        if (!result.created) {
          return buildRunResponse(result.run.runId, result.run.sessionId);
        }
        run = result.run;
      } else {
        run = await runService.createRun({
          actor: request.actor,
          sessionId: request.params.sessionId,
          message: request.body.message,
        });
      }

      const telemetryContext =
        request.body.context && Object.keys(request.body.context).length > 0
          ? request.body.context
          : previousSession.context || {};

      await operationProjector.createForRun({
        actor: request.actor,
        run,
        context: telemetryContext,
      });

      await emitTelemetry({
        event_kind: "agent.run.created",
        event_id: `evt_${run.runId}_created`,
        occurred_at: run.startedAt,
        tenant_id_hash: hashActorField(request.actor.tenantId),
        user_id_hash: hashActorField(request.actor.userId),
        session_id: run.sessionId,
        run_id: run.runId,
        status: "started",
        context: telemetryContext,
        payload: {
          selected_action_id: request.body.selected_action_id || "",
          selected_action_key: request.body.selected_action_key || "",
        },
      });

      await emitTelemetry({
        event_kind: "agent.question.created",
        event_id: `evt_${run.runId}_question`,
        occurred_at: run.startedAt,
        tenant_id_hash: hashActorField(request.actor.tenantId),
        user_id_hash: hashActorField(request.actor.userId),
        session_id: run.sessionId,
        run_id: run.runId,
        status: "success",
        context: telemetryContext,
        payload: {
          message_text: request.body.message,
          selected_action_id: request.body.selected_action_id || "",
          selected_action_key: request.body.selected_action_key || "",
        },
      });

      await eventPublisher.publish({
        type: "run.status",
        tenantId: request.actor.tenantId,
        sessionId: request.params.sessionId,
        runId: run.runId,
        data: {
          status: "thinking",
        },
      });

      const response = buildRunResponse(run.runId, run.sessionId);

      const failRunInBackground = async (error: unknown) => {
        // This runs as the terminal `.catch` of a fire-and-forget background
        // run. Its own writes hit MySQL, so when the DB is the thing that
        // failed (e.g. ECONNREFUSED after a mysql restart) these awaits throw
        // too. If that throw escapes, it becomes an unhandled rejection on a
        // promise nobody is awaiting → process crash, leaving the run stuck
        // `running` and the session 409-locked. Swallow here: marking the
        // run failed is best-effort, and the recovery cron / startup sweep
        // reap whatever we couldn't write.
        try {
          const currentRun = await runStore.getById(
            run.runId,
            request.actor.tenantId
          );
          if (
            !currentRun ||
            currentRun.status === "completed" ||
            currentRun.status === "failed" ||
            currentRun.status === "cancelled"
          ) {
            return;
          }

          await runStore.update({
            ...currentRun,
            status: "failed",
            errorMessage:
              error instanceof Error ? error.message : "Copilot run failed",
            finishedAt: new Date().toISOString(),
          });

          await eventPublisher.publish({
            type: "run.error",
            tenantId: request.actor.tenantId,
            sessionId: request.params.sessionId,
            runId: run.runId,
            data: {
              message:
                error instanceof Error ? error.message : "Copilot run failed",
            },
          });
          await eventPublisher.publish({
            type: "run.status",
            tenantId: request.actor.tenantId,
            sessionId: request.params.sessionId,
            runId: run.runId,
            data: {
              status: "error",
            },
          });
        } catch (failError) {
          console.error(
            "[copilot-run] failed to mark run failed (DB unavailable?)",
            {
              runId: run.runId,
              sessionId: request.params.sessionId,
              originalError:
                error instanceof Error ? error.message : String(error),
              failError:
                failError instanceof Error
                  ? failError.message
                  : String(failError),
            }
          );
        }
      };

      const executeRunInBackground = async () => {
        const session = await sessionService.getSession(
          request.params.sessionId,
          request.actor,
          sessionScope
        );
        const previousRun = previousSession.latestRunId
          ? await runStore.getById(previousSession.latestRunId, request.actor.tenantId)
          : null;
        const deferredAction = previousRun?.executionState?.deferredAction;
        const clearDeferredAction = async () => {
          if (!previousRun?.executionState) {
            return;
          }

          await runStore.update({
            ...previousRun,
            executionState: {
              ...previousRun.executionState,
              deferredAction: null,
            },
          });
        };

        if (
          session.pendingWorkflowAction &&
          session.pendingWorkflowAction.requiresApproval &&
          isContinueWorkflowActionPrompt(request.body.message)
        ) {
          await queuePendingActionApproval({
            actor: request.actor,
            sessionId: request.params.sessionId,
            runId: run.runId,
            scope: sessionScope,
            pendingAction: session.pendingWorkflowAction,
            continuation: session.pendingLlmContinuation,
            description:
              session.pendingWorkflowAction.description ||
              `执行 ${session.pendingWorkflowAction.toolName}`,
            risk: session.pendingWorkflowAction.risk || "high",
          });

          return;
        }

        const pendingSnapshotVersion = parseSnapshotCreateVersionInput(
          request.body.message
        );
        const suggestedWorkflowAction = findSuggestedWorkflowAction(
          session.pendingWorkflowContinuation,
          request.body.message,
          request.body.selected_action_id,
          request.body.selected_action_key
        );
        logWorkflowDebug("workflow.suggested_action.match", {
          message: request.body.message,
          selectedActionId: request.body.selected_action_id,
          selectedActionKey: request.body.selected_action_key,
          hasContinuation: !!session.pendingWorkflowContinuation,
          suggestedActionCount:
            session.pendingWorkflowContinuation?.suggestedActions?.length || 0,
          matchedAction: suggestedWorkflowAction
            ? {
                actionId: suggestedWorkflowAction.actionId,
                optionKey: suggestedWorkflowAction.optionKey,
                label: suggestedWorkflowAction.label,
                toolName: suggestedWorkflowAction.pendingAction.toolName,
                requiresApproval:
                  suggestedWorkflowAction.pendingAction.requiresApproval,
              }
            : null,
        });
        if (
          !session.pendingWorkflowAction &&
          suggestedWorkflowAction
        ) {
          const selectedPendingAction = suggestedWorkflowAction.pendingAction;
          await sessionStore.update({
            ...session,
            pendingWorkflowAction: selectedPendingAction,
            pendingWorkflowContinuation: undefined,
          });

          if (selectedPendingAction.requiresApproval) {
            await queuePendingActionApproval({
              actor: request.actor,
              sessionId: request.params.sessionId,
              runId: run.runId,
              scope: sessionScope,
              pendingAction: selectedPendingAction,
              continuation: session.pendingLlmContinuation,
              description:
                selectedPendingAction.description ||
                suggestedWorkflowAction.description,
              risk: selectedPendingAction.risk || "medium",
            });
            return;
          }

          const handledByWorkflow = await workflowExecutor.execute({
            actor: request.actor,
            sessionId: request.params.sessionId,
            runId: run.runId,
            message: "继续执行",
          });
          if (handledByWorkflow) {
            return;
          }
        }

        if (
          session.pendingWorkflowAction &&
          deferredAction &&
          session.pendingWorkflowAction.toolName === deferredAction.toolName &&
          pendingSnapshotVersion
        ) {
          if (
            deferredAction.toolName === "rainbond_create_app_version_snapshot" &&
            deferredAction.missingArgument === "version" &&
            !deferredAction.requiresApproval
          ) {
            const nextArguments: Record<string, unknown> = {
              ...session.pendingWorkflowAction.arguments,
              version: pendingSnapshotVersion,
            };
            delete nextArguments.__await_version_input;
            delete nextArguments.suggested_version;

            await sessionStore.update({
              ...session,
              pendingWorkflowAction: {
                ...session.pendingWorkflowAction,
                arguments: nextArguments,
              },
            });
            await clearDeferredAction();

            const handledByWorkflow = await workflowExecutor.execute({
              actor: request.actor,
              sessionId: request.params.sessionId,
              runId: run.runId,
              message: "继续执行",
            });
            if (handledByWorkflow) {
              return;
            }
          }

          if (
            deferredAction.toolName === "rainbond_install_app_model" &&
            deferredAction.missingArgument === "app_model_version"
          ) {
            const nextArguments: Record<string, unknown> = {
              ...session.pendingWorkflowAction.arguments,
              app_model_version: pendingSnapshotVersion,
            };
            delete nextArguments.__await_version_input;
            delete nextArguments.suggested_version;

            await sessionStore.update({
              ...session,
              pendingWorkflowAction: {
                ...session.pendingWorkflowAction,
                arguments: nextArguments,
              },
            });
            await clearDeferredAction();

            await queuePendingActionApproval({
              actor: request.actor,
              sessionId: request.params.sessionId,
              runId: run.runId,
              scope: sessionScope,
              pendingAction: {
                ...session.pendingWorkflowAction,
                arguments: nextArguments,
              },
              description:
                session.pendingWorkflowAction.description ||
                `执行 ${session.pendingWorkflowAction.toolName}`,
              risk: session.pendingWorkflowAction.risk || "high",
            });

            return;
          }

          if (
            deferredAction.toolName === "rainbond_rollback_app_version_snapshot" &&
            deferredAction.missingArgument === "version_id" &&
            deferredAction.resolutionTool
          ) {
            const client = await resolvePendingMcpClient({
              actor: request.actor,
              sessionId: request.params.sessionId,
            });
            const snapshotListResult = await client.callTool<Record<string, unknown>>(
              deferredAction.resolutionTool.toolName,
              deferredAction.resolutionTool.arguments
            );
            const versionId = findSnapshotVersionId(
              (snapshotListResult.structuredContent || {}) as Record<string, unknown>,
              pendingSnapshotVersion
            );

            if (versionId > 0) {
              const nextArguments: Record<string, unknown> = {
                ...session.pendingWorkflowAction.arguments,
                version_id: versionId,
              };
              delete nextArguments.__await_version_input;
              delete nextArguments.suggested_version;

              await sessionStore.update({
                ...session,
                pendingWorkflowAction: {
                  ...session.pendingWorkflowAction,
                  arguments: nextArguments,
                },
              });
              await clearDeferredAction();

              await queuePendingActionApproval({
                actor: request.actor,
                sessionId: request.params.sessionId,
                runId: run.runId,
                scope: sessionScope,
                pendingAction: {
                  ...session.pendingWorkflowAction,
                  description: `回滚当前应用到快照版本 ${pendingSnapshotVersion}`,
                  arguments: nextArguments,
                },
                description: `回滚当前应用到快照版本 ${pendingSnapshotVersion}`,
                risk: session.pendingWorkflowAction.risk || "high",
              });

              return;
            }
          }
        }

        if (
          !deferredAction &&
          session.pendingWorkflowAction &&
          !session.pendingWorkflowAction.requiresApproval &&
          session.pendingWorkflowAction.toolName === "rainbond_create_app_version_snapshot" &&
          session.pendingWorkflowAction.arguments &&
          session.pendingWorkflowAction.arguments.__await_version_input === true &&
          pendingSnapshotVersion
        ) {
          const nextArguments: Record<string, unknown> = {
            ...session.pendingWorkflowAction.arguments,
            version: pendingSnapshotVersion,
          };
          delete nextArguments.__await_version_input;
          delete nextArguments.suggested_version;

          await sessionStore.update({
            ...session,
            pendingWorkflowAction: {
              ...session.pendingWorkflowAction,
              arguments: nextArguments,
            },
          });

          const handledByWorkflow = await workflowExecutor.execute({
            actor: request.actor,
            sessionId: request.params.sessionId,
            runId: run.runId,
            message: "继续执行",
          });
          if (handledByWorkflow) {
            return;
          }
        }

        if (
          !deferredAction &&
          session.pendingWorkflowAction &&
          session.pendingWorkflowAction.arguments &&
          session.pendingWorkflowAction.arguments.__await_version_input === true &&
          pendingSnapshotVersion
        ) {
          if (session.pendingWorkflowAction.toolName === "rainbond_install_app_model") {
            const nextArguments: Record<string, unknown> = {
              ...session.pendingWorkflowAction.arguments,
              app_model_version: pendingSnapshotVersion,
            };
            delete nextArguments.__await_version_input;
            delete nextArguments.suggested_version;

            await sessionStore.update({
              ...session,
              pendingWorkflowAction: {
                ...session.pendingWorkflowAction,
                arguments: nextArguments,
              },
            });

            await queuePendingActionApproval({
              actor: request.actor,
              sessionId: request.params.sessionId,
              runId: run.runId,
              scope: sessionScope,
              pendingAction: {
                ...session.pendingWorkflowAction,
                arguments: nextArguments,
              },
              description:
                session.pendingWorkflowAction.description ||
                `执行 ${session.pendingWorkflowAction.toolName}`,
              risk: session.pendingWorkflowAction.risk || "high",
            });

            return;
          }

          if (
            session.pendingWorkflowAction.toolName ===
            "rainbond_rollback_app_version_snapshot"
          ) {
            const teamName =
              readContextString(session.context, "teamName", "team_name") ||
              request.actor.tenantName ||
              request.actor.tenantId;
            const regionName =
              readContextString(session.context, "regionName", "region_name") ||
              request.actor.regionName ||
              "";
            const appId = readContextAppId(session.context, "appId", "app_id");

            if (teamName && regionName && appId) {
              const client = await resolvePendingMcpClient({
                actor: request.actor,
                sessionId: request.params.sessionId,
              });
              const snapshotListResult = await client.callTool<Record<string, unknown>>(
                "rainbond_list_app_version_snapshots",
                {
                  team_name: teamName,
                  region_name: regionName,
                  app_id: appId,
                }
              );
              const versionId = findSnapshotVersionId(
                (snapshotListResult.structuredContent || {}) as Record<string, unknown>,
                pendingSnapshotVersion
              );

              if (versionId > 0) {
                const nextArguments: Record<string, unknown> = {
                  ...session.pendingWorkflowAction.arguments,
                  version_id: versionId,
                };
                delete nextArguments.__await_version_input;
                delete nextArguments.suggested_version;

                await sessionStore.update({
                  ...session,
                  pendingWorkflowAction: {
                    ...session.pendingWorkflowAction,
                    arguments: nextArguments,
                  },
                });

                await queuePendingActionApproval({
                  actor: request.actor,
                  sessionId: request.params.sessionId,
                  runId: run.runId,
                  scope: sessionScope,
                  pendingAction: {
                    ...session.pendingWorkflowAction,
                    description: `回滚当前应用到快照版本 ${pendingSnapshotVersion}`,
                    arguments: nextArguments,
                  },
                  description: `回滚当前应用到快照版本 ${pendingSnapshotVersion}`,
                  risk: session.pendingWorkflowAction.risk || "high",
                });

                return;
              }
            }
          }
        }

        const targetSnapshotVersion = parseSnapshotRollbackVersion(
          request.body.message
        );
        const rollbackToPreviousSnapshot = requestsRollbackToPreviousSnapshot(
          request.body.message
        );
        if (targetSnapshotVersion || rollbackToPreviousSnapshot) {
          const teamName =
            readContextString(session.context, "teamName", "team_name") ||
            request.actor.tenantName ||
            request.actor.tenantId;
          const regionName =
            readContextString(session.context, "regionName", "region_name") ||
            request.actor.regionName ||
            "";
          const appId = readContextAppId(session.context, "appId", "app_id");

          if (teamName && regionName && appId) {
            const client = await resolvePendingMcpClient({
              actor: request.actor,
              sessionId: request.params.sessionId,
            });
            const snapshotListResult = await client.callTool<Record<string, unknown>>(
              "rainbond_list_app_version_snapshots",
              {
                team_name: teamName,
                region_name: regionName,
                app_id: appId,
              }
            );
            const snapshotPayload = (snapshotListResult.structuredContent ||
              {}) as Record<string, unknown>;
            const versionId = targetSnapshotVersion
              ? findSnapshotVersionId(snapshotPayload, targetSnapshotVersion)
              : findPreviousSnapshotVersionId(snapshotPayload);
            const resolvedVersion = targetSnapshotVersion || findPreviousSnapshotVersion(
              snapshotPayload
            );

            if (versionId > 0) {
              await queuePendingActionApproval({
                actor: request.actor,
                sessionId: request.params.sessionId,
                runId: run.runId,
                scope: sessionScope,
                pendingAction: {
                  kind: "mcp_tool",
                  toolName: "rainbond_rollback_app_version_snapshot",
                  requiresApproval: true,
                  risk: "high",
                  scope: "app",
                  description: `回滚当前应用到快照版本 ${resolvedVersion}`,
                  arguments: {
                    team_name: teamName,
                    region_name: regionName,
                    app_id: appId,
                    version_id: versionId,
                  },
                  followUpActions: requestsCloseWholeApp(request.body.message)
                    ? [
                        {
                          kind: "mcp_tool",
                          toolName: "rainbond_operate_app",
                          requiresApproval: true,
                          risk: "high",
                          scope: "app",
                          description: "关闭当前应用",
                          arguments: {
                            team_name: teamName,
                            region_name: regionName,
                            app_id: appId,
                            action: "stop",
                          },
                        },
                      ]
                    : undefined,
                },
                description: `回滚当前应用到快照版本 ${resolvedVersion}`,
                risk: "high",
              });

              return;
            }
          }
        }

        const handledByWorkflow = await workflowExecutor.execute({
          actor: request.actor,
          sessionId: request.params.sessionId,
          runId: run.runId,
          message: request.body.message,
        });
        if (handledByWorkflow) {
          return;
        }

        // The workflow router may have stamped a narrative-only skill onto
        // the session (the controller's local `session` snapshot was taken
        // before that write). Refresh so currentSkillId reflects the
        // routing decision the router just made.
        const refreshedSession =
          (await sessionStore.getById(
            request.params.sessionId,
            request.actor.tenantId
          )) ?? session;

        const llmExecutor = await createLlmExecutor({
          actor: request.actor,
          sessionId: request.params.sessionId,
          scope: sessionScope,
        });
        // No more controller-side continuation prompt wrapping. The
        // priorTurnMessages persistence already replays the previous turn's
        // full message history (system prompt, tool_call/tool_result pairs,
        // assistant text) so the LLM resumes seamlessly without an inlined
        // summary.
        const llmMessage = request.body.message;

        // Post-turn compaction (see compaction.ts) runs inside the LLM
        // executor at turn end. No pre-LLM compaction step here.
        const reusablePriorMessages =
          !refreshedSession.pendingLlmContinuation &&
          Array.isArray(refreshedSession.priorTurnMessages) &&
          refreshedSession.priorTurnMessages.length > 0
            ? refreshedSession.priorTurnMessages
            : null;
        const crossTurnContinuation = reusablePriorMessages
          ? {
              iteration: 0,
              messages: capPriorTurnMessages([
                ...cloneChatMessages(reusablePriorMessages),
                { role: "user" as const, content: llmMessage },
              ]),
            }
          : refreshedSession.pendingLlmContinuation;
        logWorkflowDebug("controller.llm_executor.invoke", {
          sessionId: request.params.sessionId,
          runId: run.runId,
          messageHead: (llmMessage || "").slice(0, 60),
          activeSkillIds: resolveActiveSkillIdsFromSession(refreshedSession),
          hasPendingWorkflowContinuation: !!refreshedSession.pendingWorkflowContinuation,
          continuationKind: crossTurnContinuation ? (reusablePriorMessages ? "crossTurn" : "pendingLlm") : "none",
          priorTurnMessageCount: refreshedSession.priorTurnMessages?.length ?? 0,
        });
        const llmOutcome = await llmExecutor.execute({
          actor: request.actor,
          sessionId: request.params.sessionId,
          runId: run.runId,
          message: llmMessage,
          sessionContext: refreshedSession.context,
          activeSkillIds: resolveActiveSkillIdsFromSession(refreshedSession),
          continuation: crossTurnContinuation,
        });

        // Persist completion only when this executor reached final output.
        // An approval interruption is handled by the registered resumer,
        // including when a session policy approves it immediately.
        // The legacy planner had its own status-update
        // call, but the LLM executor only published SSE 'run.status' events
        // and never persisted the run row's terminal status — leaving DB
        // rows stuck at 'pending' indefinitely. That broke the 409
        // concurrent-run check (latestRun never appeared as 'running') and
        // produced zombie 'pending' rows. Skip the update if the run is
        // already in a terminal state (abort/error/approval-gate paths set
        // their own status earlier and must not be overwritten).
        if (llmOutcome === "completed") {
          const latest = await runStore.getById(
            run.runId,
            request.actor.tenantId
          );
          if (
            latest &&
            latest.status !== "completed" &&
            latest.status !== "cancelled" &&
            latest.status !== "failed" &&
            latest.status !== "waiting_approval"
          ) {
            const completedRun = {
              ...latest,
              status: "completed" as const,
              finishedAt: new Date().toISOString(),
            };
            await runStore.update(completedRun);
            // The executor already published run.status:done from inside
            // execute(), before this terminal persist — so the SSE-triggered
            // completion telemetry saw a non-terminal row and bailed (the
            // structural success-rate-0% bug). Report the success completion
            // explicitly from the authoritative row; the publisher dedupes.
            await eventPublisher.reportRunCompleted({
              run: completedRun,
              sessionId: request.params.sessionId,
              context: refreshedSession.context || {},
            });
          }
        }

        if (llmOutcome === "unavailable") {
          await eventPublisher.publish({
            type: "chat.message",
            tenantId: request.actor.tenantId,
            sessionId: request.params.sessionId,
            runId: run.runId,
            data: {
              role: "assistant",
              content:
                "抱歉，我暂时没能理解你的请求。请尝试更具体地描述一下，例如：\n\n• 「把这个仓库部署到 nginx-deploy 应用下：https://gitee.com/xxx/yyy」\n• 「查看 wordpress 组件的运行状态」\n• 「重启 backend-api 组件」",
            },
          });
          await eventPublisher.publish({
            type: "run.status",
            tenantId: request.actor.tenantId,
            sessionId: request.params.sessionId,
            runId: run.runId,
            data: {
              status: "done",
            },
          });

          // Persist the run row's terminal status. Without this the run row
          // stays at "pending" forever and the next createMessageRun call
          // returns 409 "another window is running". The completed branch
          // above already does this; the fallback branch must do the same
          // now that the legacy planner (which used to own status updates
          // here) has been removed.
          const latest = await runStore.getById(
            run.runId,
            request.actor.tenantId
          );
          if (
            latest &&
            latest.status !== "completed" &&
            latest.status !== "cancelled" &&
            latest.status !== "failed" &&
            latest.status !== "waiting_approval"
          ) {
            const completedRun = {
              ...latest,
              status: "completed" as const,
              finishedAt: new Date().toISOString(),
            };
            await runStore.update(completedRun);
            // run.status:done was published above before this persist, so
            // report the success completion from the authoritative row.
            await eventPublisher.reportRunCompleted({
              run: completedRun,
              sessionId: request.params.sessionId,
              context: refreshedSession.context || {},
            });
          }
        }
      };

      void executeRunInBackground().catch(async (error) => {
        await failRunInBackground(error);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      return response;
    },

    async streamRunEvents(request: StreamRunEventsRequest) {
      const afterSequence = Number(request.query?.after_sequence ?? 0);
      const events = await broker.replay(
        request.params.runId,
        request.actor.tenantId,
        {
          afterSequence,
        }
      );

      const payloads = events.map((event) => event.payload);

      // If the client is reattaching to a run that's already finished
      // and `after_sequence` skipped past the run.status:done event,
      // the replay returns nothing and the subscribe path will block
      // forever (no new events will be emitted on a completed run).
      // The frontend's EventSource stays OPEN, sendMessage saga's
      // for-await loop never terminates, and the "正在思考..."
      // indicator persists indefinitely. Detect this case and
      // synthesize a terminal event so the SSE close path fires.
      const replayHasTerminal = payloads.some(
        (p: any) =>
          p &&
          p.type === "run.status" &&
          p.data &&
          ["done", "error", "cancelled"].includes(p.data.status)
      );
      if (!replayHasTerminal) {
        const run = await runStore.getById(
          request.params.runId,
          request.actor.tenantId
        );
        if (
          run &&
          ["completed", "cancelled", "failed", "error"].includes(run.status)
        ) {
          const synthesizedStatus =
            run.status === "completed"
              ? "done"
              : run.status === "failed"
                ? "error"
                : run.status;
          payloads.push({
            type: "run.status",
            tenantId: request.actor.tenantId,
            sessionId: request.params.sessionId,
            runId: request.params.runId,
            // Place after any real events we did replay; sequence is
            // advisory here — the frontend only uses it for ordering
            // and we just need this terminal marker to be last.
            sequence: events.length
              ? events[events.length - 1].sequence + 1
              : afterSequence + 1,
            data: { status: synthesizedStatus },
          } as unknown as (typeof payloads)[number]);
        }
      }

      return {
        contentType: "text/event-stream",
        events: payloads,
      };
    },

    async decideApproval(request: DecideApprovalRequest) {
      const approval = await approvalService.decide(
        request.params.approvalId,
        {
          actor: request.actor,
          decision: request.body.decision,
          comment: request.body.comment,
          rememberPolicy: request.body.remember_policy,
        }
      );

      if (approval.status === "rejected") {
        const session = await sessionStore.getById(
          approval.sessionId,
          request.actor.tenantId
        );
        const run = await runStore.getById(approval.runId, request.actor.tenantId);

        if (
          session &&
          (session.userId === request.actor.userId ||
            readContextString(session.context, "feishu_requester_user_id") === request.actor.userId) &&
          session.pendingWorkflowAction?.toolName === approval.skillId
        ) {
          await sessionStore.update({
            ...session,
            pendingWorkflowAction: undefined,
            pendingLlmContinuation: undefined,
          });
        }
        if (run?.executionState) {
          await runStore.update({
            ...run,
            executionState: {
              ...run.executionState,
              pendingApprovals: [],
              nextStep: { type: "failed" },
              status: "failed",
              finalOutput: request.body.comment || "Approval rejected",
            },
          });
        }
        runResumer.unregister(request.actor.tenantId, approval.runId);
      }

      if (approval.taskRunId) {
        const taskRun = await scheduledTaskStore.getRun(
          request.actor.tenantId,
          approval.taskRunId
        );
        if (taskRun) {
          if (approval.status === "rejected") {
            await scheduledTaskStore.updateRun({
              ...taskRun,
              status: "rejected",
              finishedAt: new Date().toISOString(),
              errorMessage: approval.comment || "Approval rejected",
              updatedAt: new Date().toISOString(),
            });
          } else {
            await scheduledTaskStore.updateRun({
              ...taskRun,
              status: "running",
              updatedAt: new Date().toISOString(),
            });
          }
        }
      }

      return {
        data: {
          approval_id: approval.approvalId,
          status: approval.status,
          resolved_at: approval.resolvedAt,
          resolved_by: {
            user_id: approval.resolvedBy,
          },
        },
      };
    },
  };
}
