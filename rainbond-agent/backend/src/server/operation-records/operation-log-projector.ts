import type { PublicCopilotEvent } from "../../shared/contracts.js";
import type { RequestActor } from "../../shared/types.js";
import { getMutableToolPolicy } from "../integrations/rainbond-mcp/mutable-tool-policy.js";
import type { RunRecord } from "../stores/run-store.js";
import type {
  OperationLogRecord,
  OperationApprovalMode,
  OperationDecisionSource,
  OperationRecordStore,
  OperationRisk,
  OperationSource,
  OperationStatus,
} from "../stores/operation-record-store.js";
import {
  createOperationLogRecord,
  createOperationTraceRecord,
} from "../stores/operation-record-store.js";
import {
  sanitizeOperationTracePayload,
  summarizeOperationTraceOutput,
  truncateOperationText,
} from "./sanitize-operation-trace.js";
import {
  formatOperationContent,
  formatToolLabel,
} from "./agent-tool-labels.js";

const RISK_ORDER: Record<OperationRisk, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
};

function maxRisk(current: OperationRisk, next: OperationRisk): OperationRisk {
  return RISK_ORDER[next] > RISK_ORDER[current] ? next : current;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readString(
  object: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!object) return "";
  for (const key of keys) {
    const value = object[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function resolveSource(
  actor: RequestActor,
  context?: Record<string, unknown>
): OperationSource {
  const raw = (
    readString(context, "source", "sourceSystem", "source_system") ||
    actor.sourceSystem ||
    "chat"
  ).toLowerCase();
  if (raw.includes("scheduled_task_test")) return "scheduled_task_test";
  if (raw.includes("scheduled") || raw.includes("task")) return "scheduled_task";
  if (raw.includes("feishu")) return "feishu";
  return "chat";
}

function buildTargetContext(
  context?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const target: Record<string, unknown> = {};
  for (const key of [
    "enterprise_id",
    "enterpriseId",
    "context_id",
    "contextId",
    "region_name",
    "regionName",
    "cluster",
    "team_name",
    "teamName",
    "team_alias",
    "teamAlias",
    "team_display_name",
    "teamDisplayName",
    "tenant_name",
    "tenantName",
    "tenant_alias",
    "tenantAlias",
    "tenant_display_name",
    "tenantDisplayName",
    "app_id",
    "appId",
    "app_name",
    "appName",
    "group_name",
    "groupName",
    "group_alias",
    "groupAlias",
    "component_id",
    "componentId",
    "component_name",
    "componentName",
    "component_alias",
    "componentAlias",
    "service_id",
    "serviceId",
    "service_alias",
    "serviceAlias",
    "service_cname",
    "serviceCname",
    "pathname",
    "model_key", "model_id", "instance_id", "instance_name", "job_name", "plugin_id",
  ]) {
    if (context[key] !== undefined && context[key] !== null && context[key] !== "") {
      target[key] = context[key];
    }
  }
  return Object.keys(target).length > 0
    ? (sanitizeOperationTracePayload(target) as Record<string, unknown>)
    : undefined;
}

function isKubernetesTool(toolName: string): boolean {
  return toolName.startsWith("rainbond_kube_");
}

function buildKubernetesTargetContext(
  context?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const manifest = asObject(context.manifest);
  const metadata = asObject(manifest?.metadata);
  const target: Record<string, unknown> = { resource_scope: "kubernetes" };
  const copyString = (targetKey: string, ...keys: string[]) => {
    const value = readString(context, ...keys);
    if (value) target[targetKey] = value;
  };

  copyString("enterprise_id", "enterprise_id", "enterpriseId");
  copyString("context_id", "context_id", "contextId");
  copyString("region_name", "region_name", "regionName", "cluster");
  const namespace = readString(context, "namespace") || readString(metadata, "namespace");
  const kind = readString(context, "kind") || readString(manifest, "kind");
  const name =
    readString(context, "name", "resource_name", "resourceName") ||
    readString(metadata, "name");
  if (namespace) target.namespace = namespace;
  if (kind) target.kind = kind;
  if (name) target.name = name;

  return Object.keys(target).length > 1
    ? (sanitizeOperationTracePayload(target) as Record<string, unknown>)
    : undefined;
}

function mergeTargetContexts(
  base: Record<string, unknown> | undefined,
  extra: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!base) return extra;
  if (!extra) return base;
  return { ...base, ...extra };
}

function statusFromRunStatus(status: string): OperationStatus | null {
  switch (status) {
    case "thinking":
    case "running":
      return "running";
    case "waiting_approval":
      return "waiting_approval";
    case "done":
    case "completed":
      return "completed";
    case "error":
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return null;
  }
}

function riskFromValue(value: unknown): OperationRisk {
  return value === "low" || value === "medium" || value === "high"
    ? value
    : "none";
}

function approvalModeFromEvent(data: Record<string, unknown>): OperationApprovalMode {
  const policyMode = readString(data, "approval_mode", "approvalMode");
  const autoEligible = data.auto_approval_eligible === true;
  return policyMode === "auto" && autoEligible ? "auto" : "manual";
}

function toolRisk(toolName: string): OperationRisk {
  const policy = getMutableToolPolicy(toolName);
  return riskFromValue(policy?.riskLevel);
}

function eventId(event: PublicCopilotEvent): string {
  return `evt_${event.runId}_${event.sequence}`;
}

function buildToolContent(toolName: string, failed: boolean): string {
  return `${failed ? "调用失败" : "调用完成"}：${toolName}`;
}

function operationIdFromApprovalId(approvalId: string): string {
  return `op_${approvalId}`;
}

function approvalIdFromOperationId(operationId: string): string | undefined {
  return operationId.startsWith("op_") ? operationId.slice(3) : undefined;
}

const APP_OPERATION_TOOLS = new Set([
  "rainbond_create_app",
  "rainbond_create_app_from_yaml",
  "rainbond_create_app_from_snapshot_version",
  "rainbond_delete_app",
  "rainbond_copy_app",
  "rainbond_install_app_by_market",
  "rainbond_install_app_model",
  "rainbond_upgrade_app",
]);

export function operationTypeFromScope(scope: string, toolName?: string): string {
  if (toolName && APP_OPERATION_TOOLS.has(toolName)) {
    return "应用级操作";
  }
  if (toolName && toolName.includes("_component")) {
    return "组件级操作";
  }
  switch (scope) {
    case "enterprise":
      return "平台级操作";
    case "team":
      return "团队级操作";
    case "app":
      return "应用级操作";
    case "component":
      return "组件级操作";
    default:
      return "平台级操作";
  }
}

function readAppId(context?: Record<string, unknown>): string {
  return readString(context, "app_id", "appId", "group_id", "groupId");
}

function readAppNameFromContext(context?: Record<string, unknown>): string {
  return readString(context, "app_name", "appName", "group_name", "groupName");
}

function mergeKnownAppName(
  targetContext: Record<string, unknown> | undefined,
  logs: OperationLogRecord[]
): Record<string, unknown> | undefined {
  if (!targetContext || readAppNameFromContext(targetContext)) {
    return targetContext;
  }
  const appId = readAppId(targetContext);
  if (!appId) return targetContext;
  const sourceLog = logs.find((item) => {
    const context = item.targetContext || {};
    return readAppId(context) === appId && !!readAppNameFromContext(context);
  });
  const appName = readAppNameFromContext(sourceLog?.targetContext);
  if (!appName) return targetContext;
  return {
    ...targetContext,
    app_name: appName,
    group_name: appName,
  };
}

type ProjectTraceInput = Omit<
  Parameters<typeof createOperationTraceRecord>[0],
  "tenantId" | "operationId" | "runId"
>;

export class OperationLogProjector {
  constructor(private readonly store: OperationRecordStore) {}

  async createForRun(input: {
    actor: RequestActor;
    run: RunRecord;
    context?: Record<string, unknown>;
  }): Promise<void> {
    void input;
  }

  async projectEvent(
    event: PublicCopilotEvent,
    context?: Record<string, unknown>
  ): Promise<void> {
    const data = asObject(event.data) || {};

    if (event.type === "approval.requested") {
      await this.createForApprovalRequested(event, data, context);
      return;
    }

    if (event.type === "run.status") {
      await this.projectRunStatus(event, data);
      return;
    }

    if (event.type === "chat.trace") {
      const toolCallId = readString(data, "tool_call_id", "toolCallId");
      if (!toolCallId) return;
      const log = await this.store.getLogByToolCallId(
        event.tenantId,
        event.runId,
        toolCallId
      );
      if (!log) return;
      await this.projectToolTrace(log, event, data);
      return;
    }

    if (event.type === "workflow.selected") {
      return;
    }

    if (event.type === "approval.resolved") {
      const approvalId = readString(data, "approval_id");
      if (!approvalId) return;
      const log = await this.store.getLogByApprovalId(event.tenantId, approvalId);
      if (!log) return;
      const status = readString(data, "status", "decision") === "rejected"
        ? "rejected"
        : "approved";
      await this.appendTraceAndUpdate(
        {
          ...log,
          status: status === "rejected" ? "rejected" : "running",
          finishedAt: status === "rejected" ? event.timestamp : log.finishedAt,
          operationContent: log.operationContent,
        },
        {
          sequence: event.sequence,
          eventType: "approval_resolved",
          risk: riskFromValue(data.risk),
          requiresApproval: true,
          approvalId: readString(data, "approval_id") || undefined,
          approvalStatus: status,
          approvalMode: data.auto_approved === true ? "auto" : "manual",
          decisionSource:
            (readString(data, "decision_source", "decisionSource") as OperationDecisionSource) ||
            undefined,
          approvalPolicyId:
            readString(data, "policy_id", "policyId") || undefined,
          resolvedBy:
            readString(data, "resolved_by", "resolvedBy") || undefined,
          outputSummary: readString(data, "comment", "description") || undefined,
          eventId: eventId(event),
          createdAt: event.timestamp,
        }
      );
      return;
    }
  }

  async recordSkillSelected(input: {
    tenantId: string;
    sessionId: string;
    runId: string;
    skillId: string;
    skillName?: string;
    occurredAt?: string;
    source?: string;
    context?: Record<string, unknown>;
  }): Promise<void> {
    void input;
  }

  private async createForApprovalRequested(
    event: PublicCopilotEvent,
    data: Record<string, unknown>,
    context?: Record<string, unknown>
  ): Promise<void> {
    const approvalId = readString(data, "approval_id");
    if (!approvalId) return;
    const description = readString(data, "description") || "智能体操作";
    const toolName = readString(data, "skill_id", "tool_name", "toolName");
    const inputJson = asObject(data.input) || asObject(data.arguments);
    const risk = riskFromValue(data.risk);
    const approvalMode = approvalModeFromEvent(data);
    let targetContext = buildTargetContext({
      ...(context || {}),
      ...(inputJson || {}),
      ...(asObject(data.target_ref) || {}),
    });
    if (isKubernetesTool(toolName)) {
      targetContext = mergeTargetContexts(
        targetContext,
        buildKubernetesTargetContext({
          ...(context || {}),
          ...(inputJson || {}),
          ...(asObject(data.target_ref) || {}),
        })
      );
    }
    const aiResourceType = toolName.includes("_ai_engine_instance")
      ? (toolName.endsWith("_state") ? "ai_engine_instance_runtime" : "ai_engine_instance")
      : toolName.includes("_ai_engine_") ? "ai_engine_model"
      : toolName === "rainbond_install_platform_plugin" ? "platform_plugin" : null;
    if (aiResourceType) {
      targetContext = {
        ...targetContext,
        tool_name: toolName,
        operation_descriptor: {
          schema: "rainskills.audit-operation.v1",
          resource_type: aiResourceType,
          scope: readString(data, "scope"),
          action: toolName.replace(/^rainbond_/, ""),
          effect: "write",
          target_mode: "none",
          targets: [],
        },
      };
    }
    const sourceActor: RequestActor = {
      tenantId: event.tenantId,
      userId: readString(data, "requested_by", "user_id") || "unknown",
      username: readString(data, "requested_username", "username"),
      sourceSystem: readString(data, "source_system", "sourceSystem") || "chat",
      roles: [],
      enterpriseId:
        readString(data, "enterprise_id", "enterpriseId") ||
        readString(context, "enterprise_id", "enterpriseId"),
    };
    const scope = readString(data, "scope");
    const log = createOperationLogRecord({
      operationId: operationIdFromApprovalId(approvalId),
      tenantId: event.tenantId,
      sessionId: event.sessionId,
      runId: event.runId,
      userId: sourceActor.userId,
      username: sourceActor.username,
      enterpriseId: sourceActor.enterpriseId,
      source: resolveSource(sourceActor, context),
      operationType: operationTypeFromScope(scope, toolName),
      operationContent:
        truncateOperationText(
          formatOperationContent({
            toolName,
            input: inputJson,
            description,
          }),
          2000
        ) ?? undefined,
      targetContext,
      status: "waiting_approval",
      risk,
      approvalCount: 1,
      createdAt: event.timestamp,
    });
    await this.store.createLog(log);
    await this.store.appendTrace(
      createOperationTraceRecord({
        tenantId: log.tenantId,
        operationId: log.operationId,
        runId: log.runId,
        sequence: event.sequence,
        eventType: "approval_requested",
        skillId: toolName || undefined,
        toolCallId: readString(data, "tool_call_id", "toolCallId") || undefined,
        risk,
        requiresApproval: true,
        approvalId,
        approvalStatus: "pending",
        approvalMode,
        inputJson: sanitizeOperationTracePayload(inputJson),
        outputSummary: formatToolLabel(toolName, inputJson),
        contextSnapshot: targetContext,
        eventId: eventId(event),
        createdAt: event.timestamp,
      })
    );
  }

  private async projectRunStatus(
    event: PublicCopilotEvent,
    data: Record<string, unknown>
  ): Promise<void> {
    const status = statusFromRunStatus(readString(data, "status"));
    if (!status) return;
    const logs = await this.store.listLogsByRunId(event.tenantId, event.runId);
    if (logs.length === 0) return;
    const terminal = ["completed", "failed", "cancelled"].includes(status);
    await Promise.all(
      logs.map((log) =>
        this.appendTraceAndUpdate(
          {
            ...log,
            status,
            finishedAt: terminal ? event.timestamp : log.finishedAt,
          },
          {
            sequence: event.sequence,
            eventType:
              status === "completed"
                ? "run_completed"
                : status === "failed"
                  ? "run_failed"
                  : status === "cancelled"
                    ? "run_cancelled"
                    : "run_status",
            outputSummary: readString(data, "status"),
            eventId: eventId(event),
            createdAt: event.timestamp,
          }
        )
      )
    );
  }

  private async projectToolTrace(
    log: OperationLogRecord,
    event: PublicCopilotEvent,
    data: Record<string, unknown>
  ): Promise<void> {
    const toolName = readString(data, "tool_name", "toolName");
    if (!toolName) return;
    const output = data.output;
    const hasOutput = Object.prototype.hasOwnProperty.call(data, "output");
    const outputObject = asObject(output);
    const outputStructured = asObject(outputObject?.structuredContent);
    const outputResultRef = asObject(outputStructured?.result_ref);
    let outputTargetContext = buildTargetContext({
      ...(asObject(data.context) || {}),
      ...(outputStructured || {}),
      ...(outputResultRef || {}),
    });
    if (isKubernetesTool(toolName)) {
      outputTargetContext = mergeTargetContexts(
        outputTargetContext,
        buildKubernetesTargetContext({
          ...(asObject(data.context) || {}),
          ...(asObject(data.input) || {}),
          ...(outputObject || {}),
          ...(outputStructured || {}),
          ...(outputResultRef || {}),
        })
      );
    }
    if (outputTargetContext && !readAppNameFromContext(outputTargetContext)) {
      const runLogs = await this.store.listLogsByRunId(event.tenantId, event.runId);
      outputTargetContext = mergeKnownAppName(outputTargetContext, runLogs);
    }
    const isError = !!outputObject?.isError;
    const summary = summarizeOperationTraceOutput(
      sanitizeOperationTracePayload(hasOutput ? output : undefined)
    );
    const risk = toolRisk(toolName);
    const nextLog: OperationLogRecord = {
      ...log,
      operationType: log.operationType,
      operationContent: log.operationContent || buildToolContent(toolName, isError),
      risk: maxRisk(log.risk, risk),
      toolCount: hasOutput ? log.toolCount + 1 : log.toolCount,
      status: hasOutput ? (isError ? "failed" : "completed") : "running",
      finishedAt: hasOutput ? event.timestamp : log.finishedAt,
      targetContext: outputTargetContext
        ? { ...(log.targetContext || {}), ...outputTargetContext }
        : log.targetContext,
    };
    await this.appendTraceAndUpdate(
      nextLog,
      {
        sequence: event.sequence,
        eventType: hasOutput
          ? isError
            ? "tool_call_failed"
            : "tool_call_finished"
          : "tool_call_started",
        toolName,
        toolCallId: readString(data, "tool_call_id", "toolCallId") || undefined,
        risk,
        requiresApproval: risk !== "none",
        approvalId: approvalIdFromOperationId(log.operationId),
        approvalStatus: risk !== "none" ? "approved" : "none",
        inputJson: sanitizeOperationTracePayload(data.input),
        outputSummary:
          summary.summary ??
          (hasOutput
            ? `${formatToolLabel(toolName, asObject(data.input))}${isError ? "失败" : "完成"}`
            : formatToolLabel(toolName, asObject(data.input))),
        outputTruncated: summary.truncated,
        errorMessage:
          isError && outputObject
            ? readString(outputObject, "error", "message")
            : undefined,
        contextSnapshot: buildTargetContext(asObject(data.context)),
        eventId: eventId(event),
        createdAt: event.timestamp,
      }
    );
  }

  private async appendTraceAndUpdate(
    log: OperationLogRecord,
    trace: ProjectTraceInput
  ): Promise<void> {
    await this.store.appendTrace(
      createOperationTraceRecord({
        ...trace,
        tenantId: log.tenantId,
        operationId: log.operationId,
        runId: log.runId,
      })
    );
    await this.store.updateLog(log);
  }
}
