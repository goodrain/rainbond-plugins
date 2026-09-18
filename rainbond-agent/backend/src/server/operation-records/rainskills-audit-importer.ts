import { createHash } from "node:crypto";
import type { OperationLogRecord, OperationRecordStore, OperationStatus, OperationTraceRecord } from "../stores/operation-record-store.js";
import type { RainSkillsAuditClient, RainSkillsAuditEvent } from "./rainskills-audit-client.js";
import { formatOperationContent } from "./agent-tool-labels.js";
import { operationTypeFromScope } from "./operation-log-projector.js";
import { sanitizeOperationTracePayload } from "./sanitize-operation-trace.js";

const MAX_DIAGNOSTIC_TEXT_LENGTH = 2_048;
const EXPLICIT_TIMEZONE_SUFFIX = /(?:[zZ]|[+-]\d{2}:\d{2})$/;

export function normalizeRainSkillsTimestamp(value: string): string {
  const timestamp = value.trim();
  const zonedTimestamp = EXPLICIT_TIMEZONE_SUFFIX.test(timestamp)
    ? timestamp
    : `${timestamp}+08:00`;
  const parsed = new Date(zonedTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid RainSkills audit timestamp: ${value}`);
  }
  return parsed.toISOString();
}

function id(prefix: string, value: string): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, 48)}`;
}

function text(value: unknown, max = MAX_DIAGNOSTIC_TEXT_LENGTH): string | undefined {
  return typeof value === "string" && value ? value.slice(0, max) : undefined;
}

function sanitizeTargetContext(
  value: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  return sanitizeOperationTracePayload(value) as Record<string, unknown>;
}

function status(value: RainSkillsAuditEvent["operation"]["status"]): OperationStatus {
  if (value === "executing") return "running";
  if (value === "succeeded") return "completed";
  return "failed";
}

type OperationDescriptor = NonNullable<
  RainSkillsAuditEvent["operation"]["operation_descriptor"]
>;

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function descriptorTargetContext(
  descriptor: OperationDescriptor | null | undefined
): Record<string, unknown> {
  if (!descriptor) return {};
  const context: Record<string, unknown> = { operation_descriptor: descriptor };
  if (descriptor.target_mode !== "single" || descriptor.targets.length !== 1) {
    return context;
  }
  const target = descriptor.targets[0];
  context.service_id = target.id;
  if (target.navigation_id) context.service_alias = target.navigation_id;
  if (target.name) context.service_cname = target.name;
  return context;
}

function actionText(action: string): string {
  const normalized = action.trim().toLowerCase();
  const exact = {
    start: "启动",
    stop: "关闭",
    restart: "重启",
    deploy: "部署",
    upgrade: "升级",
  }[normalized];
  if (exact) return exact;

  const tokens = normalized.split("_").filter(Boolean);
  if (tokens.some((token) => ["delete", "remove", "destroy"].includes(token))) return "删除";
  if (tokens.some((token) => ["create", "add", "insert"].includes(token))) return "新增";
  if (tokens.some((token) => ["enable", "open", "on"].includes(token))) return "启用";
  if (tokens.some((token) => ["disable", "close", "off"].includes(token))) return "禁用";
  if (tokens.some((token) => [
    "update", "edit", "patch", "modify", "upsert", "set", "replace", "change", "rename",
  ].includes(token))) return "修改";
  if (tokens.some((token) => [
    "summary", "list", "view", "get", "read", "records", "history", "logs", "detail",
  ].includes(token))) return "查看";
  return action || "执行";
}

const COMPONENT_RESOURCE_LABELS: Record<string, string> = {
  component_env: "环境变量",
  component_connection_env: "连接信息",
  component_port: "端口配置",
  component_storage: "存储配置",
  component_autoscaler: "伸缩策略",
  component_probe: "探针配置",
  component_dependency: "依赖关系",
};

function formatRainSkillsOperationContent(
  toolName: string,
  input: Record<string, unknown>,
  descriptor: OperationDescriptor | null | undefined
): string {
  if (descriptor?.resource_type === "component_runtime") {
    const verb = actionText(descriptor.action);
    if (descriptor.target_mode === "single" && descriptor.targets.length === 1) {
      const target = descriptor.targets[0];
      const name = firstText(target.name, target.navigation_id, target.id) || "目标组件";
      return `${verb} ${name} 组件`;
    }
    if (descriptor.target_mode === "multiple") {
      return `对 ${descriptor.targets.length} 个组件执行${verb}操作`;
    }
    if (descriptor.target_mode === "all") {
      const appName = firstText(
        input.app_name, input.group_name, input.app_alias, input.group_alias, input.app_id
      ) || "目标";
      return `${verb} ${appName} 应用的全部组件`;
    }
  }
  const componentResourceLabel = descriptor
    ? COMPONENT_RESOURCE_LABELS[descriptor.resource_type]
    : undefined;
  if (componentResourceLabel && descriptor?.target_mode === "single" &&
      descriptor.targets.length === 1) {
    const target = descriptor.targets[0];
    const name = firstText(
      target.name, target.navigation_id, input.service_cname, input.component_name, target.id
    ) || "目标组件";
    return `${actionText(descriptor.action)} ${name} 的${componentResourceLabel}`;
  }
  return formatOperationContent({ toolName, input });
}

export function projectRainSkillsAuditEvent(
  tenantId: string, enterpriseId: string, _cursor: number, event: RainSkillsAuditEvent
): { log: OperationLogRecord; traces: OperationTraceRecord[] } {
  const key = `${enterpriseId}:${event.operation.operation_id}`;
  const operationId = id("rs", key);
  const runId = id("rsrun", key);
  const sessionId = id("rssession", key);
  const occurredAt = normalizeRainSkillsTimestamp(event.occurred_at);
  const skill = event.skill;
  const descriptor = event.operation.operation_descriptor;
  const targetContext = sanitizeTargetContext({
    ...(event.operation.target_context || {}),
    ...descriptorTargetContext(descriptor),
  });
  const operationInput = sanitizeTargetContext(event.operation.input_json);
  const semanticInput = {
    ...operationInput,
    ...targetContext,
  };
  if (descriptor?.action) {
    if (!semanticInput.operation) semanticInput.operation = descriptor.action;
    if (!semanticInput.action) semanticInput.action = descriptor.action;
  }
  const log: OperationLogRecord = {
    tenantId, operationId, sessionId, runId,
    userId: event.operation.user_id || "unknown",
    username: text(event.operation.username, 128),
    enterpriseId,
    source: "rainskills_cli",
    operationType: operationTypeFromScope(
      descriptor?.scope || event.operation.scope, event.operation.tool_name
    ),
    operationContent: formatRainSkillsOperationContent(
      event.operation.tool_name, semanticInput, descriptor
    ),
    targetContext,
    status: status(event.operation.status),
    risk: event.operation.risk,
    toolCount: 1,
    approvalCount: 0,
    sensitiveRedacted: true,
    createdAt: normalizeRainSkillsTimestamp(event.operation.started_at),
    finishedAt: event.operation.finished_at
      ? normalizeRainSkillsTimestamp(event.operation.finished_at)
      : undefined,
  };
  const common = {
    tenantId, operationId, runId, risk: event.operation.risk,
    requiresApproval: false, approvalStatus: "none" as const, outputTruncated: false,
    toolName: event.operation.tool_name,
    rootSkillId: skill?.root_skill_id || undefined,
    skillVersion: skill?.package_version,
    skillRevision: skill?.source_revision || undefined,
    skillDigest: skill?.content_sha256,
    skillBundleDigest: skill?.bundle_sha256 || undefined,
    skillProfile: skill?.profile,
    skillProvenance: skill?.provenance,
    confirmationType: event.operation.confirmation_type,
    externalEventId: event.event_id,
    createdAt: occurredAt,
  };
  const traces: OperationTraceRecord[] = [];
  if (skill && event.event_type === "operation_started") {
    traces.push({
      ...common, traceId: id("rstrace", `${event.event_id}:skill`), sequence: 1,
      eventType: "skill_selected", skillId: skill.id, outputSummary: skill.id,
      // This is a local projection companion, not a second external event.
      externalEventId: undefined,
    });
  }
  traces.push({
    ...common, traceId: id("rstrace", event.event_id),
    sequence: event.event_type === "operation_started" ? 2 : 3,
    eventType: event.event_type, skillId: skill?.id,
    inputJson: event.event_type === "operation_started"
      ? sanitizeOperationTracePayload(event.operation.input_json)
      : undefined,
    outputSummary: text(event.operation.output_summary),
    errorMessage: text(event.operation.error_message),
  });
  return { log, traces };
}

export class RainSkillsAuditImporter {
  private readonly running = new Set<string>();
  private readonly continuationTimers = new Set<ReturnType<typeof setTimeout>>();
  private stopped = false;
  constructor(private readonly store: OperationRecordStore, private readonly client: RainSkillsAuditClient) {}

  async syncEnterprise(tenantId: string, enterpriseId: string, budgetMs = 300): Promise<void> {
    const runningKey = `${tenantId}:${enterpriseId}`;
    if (this.stopped || !enterpriseId || this.running.has(runningKey)) return;
    this.running.add(runningKey);
    const deadline = Date.now() + Math.max(10, budgetMs);
    let continueInBackground = false;
    try {
      let cursor = await this.store.getExternalAuditCursor(tenantId, enterpriseId);
      do {
        const previousCursor = cursor;
        const page = await this.client.listEvents(
          enterpriseId,
          cursor,
          100,
          Math.max(10, deadline - Date.now())
        );
        validateCursorPage(cursor, page);
        const projected = page.data.map((item) =>
          projectRainSkillsAuditEvent(tenantId, enterpriseId, item.cursor, item.event));
        await this.store.importExternalAuditBatch({
          tenantId, enterpriseId, source: "rainskills_cli",
          logs: projected.map((item) => item.log),
          traces: projected.flatMap((item) => item.traces),
          nextCursor: page.nextCursor,
        });
        cursor = page.nextCursor;
        if (!page.hasMore) break;
        if (cursor <= previousCursor) {
          throw new Error("Console RainSkills audit cursor did not advance");
        }
        if (Date.now() >= deadline) {
          continueInBackground = true;
          break;
        }
      } while (true);
    } catch (error) {
      console.warn("[rainskills-audit] sync unavailable", {
        enterpriseId, error: error instanceof Error ? error.message : "unknown_error",
      });
    } finally {
      this.running.delete(runningKey);
      if (continueInBackground && !this.stopped) {
        const timer = setTimeout(() => {
          this.continuationTimers.delete(timer);
          void this.syncEnterprise(tenantId, enterpriseId, budgetMs);
        }, 0);
        timer.unref?.();
        this.continuationTimers.add(timer);
      }
    }
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.continuationTimers) clearTimeout(timer);
    this.continuationTimers.clear();
  }
}

function validateCursorPage(
  currentCursor: number,
  page: Awaited<ReturnType<RainSkillsAuditClient["listEvents"]>>
): void {
  let expectedCursor = currentCursor;
  for (const item of page.data) {
    if (item.cursor <= expectedCursor) {
      throw new Error("Console RainSkills audit event cursor did not advance");
    }
    expectedCursor = item.cursor;
  }
  if (page.nextCursor !== expectedCursor) {
    throw new Error("Console RainSkills audit page cursor is inconsistent");
  }
  if (page.hasMore && page.nextCursor <= currentCursor) {
    throw new Error("Console RainSkills audit cursor did not advance");
  }
}
