import { z } from "zod";
import { sql, type Kysely } from "kysely";
import type { Database } from "../schema.js";
import type {
  ListOperationLogsOptions,
  OperationApprovalSummary,
  OperationLogRecord,
  OperationRecordDetail,
  OperationRecordListResult,
  OperationRecordStats,
  OperationRecordStore,
  OperationTraceRecord,
  ExternalAuditImportBatch,
} from "../../stores/operation-record-store.js";
import {
  createEmptyOperationApprovalSummary,
  createEmptyOperationRecordStats,
} from "../../stores/operation-record-store.js";

function encodeJson(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function decodeJson<T = unknown>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === "string") {
    if (value.length === 0) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

function encodeDate(value: string | null | undefined): Date | null {
  return value == null ? null : new Date(value);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date().toISOString();
}

function toIsoOrUndef(value: unknown): string | undefined {
  if (value == null) return undefined;
  return toIso(value);
}

const LogRowSchema = z.object({
  tenant_id: z.string(),
  operation_id: z.string(),
  session_id: z.string(),
  run_id: z.string(),
  task_id: z.string().nullable().optional(),
  task_run_id: z.string().nullable().optional(),
  user_id: z.string(),
  username: z.string().nullable().optional(),
  enterprise_id: z.string().nullable().optional(),
  source: z.enum(["chat", "scheduled_task", "scheduled_task_test", "feishu", "rainskills_cli"]),
  operation_type: z.string(),
  operation_content: z.string().nullable().optional(),
  question: z.string().nullable().optional(),
  target_context: z.unknown().nullable().optional(),
  status: z.enum([
    "pending",
    "running",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
    "rejected",
  ]),
  risk: z.enum(["none", "low", "medium", "high"]),
  tool_count: z.number(),
  approval_count: z.number(),
  sensitive_redacted: z.number(),
  created_at: z.unknown(),
  finished_at: z.unknown().nullable().optional(),
});

const TraceRowSchema = z.object({
  tenant_id: z.string(),
  trace_id: z.string(),
  operation_id: z.string(),
  run_id: z.string(),
  sequence: z.number(),
  event_type: z.string(),
  skill_id: z.string().nullable().optional(),
  root_skill_id: z.string().nullable().optional(),
  skill_version: z.string().nullable().optional(),
  skill_revision: z.string().nullable().optional(),
  skill_digest: z.string().nullable().optional(),
  skill_bundle_digest: z.string().nullable().optional(),
  skill_profile: z.string().nullable().optional(),
  skill_provenance: z.string().nullable().optional(),
  confirmation_type: z.string().nullable().optional(),
  external_event_id: z.string().nullable().optional(),
  tool_name: z.string().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  risk: z.enum(["none", "low", "medium", "high"]),
  requires_approval: z.number(),
  approval_id: z.string().nullable().optional(),
  approval_status: z.enum(["none", "pending", "approved", "rejected"]),
  approval_mode: z.enum(["manual", "auto", "unknown"]).nullable().optional(),
  decision_source: z
    .enum(["web_once", "feishu_once", "policy", "scheduled_policy", "system_recovery"])
    .nullable()
    .optional(),
  approval_policy_id: z.string().nullable().optional(),
  resolved_by: z.string().nullable().optional(),
  input_json: z.unknown().nullable().optional(),
  output_summary: z.string().nullable().optional(),
  output_truncated: z.number(),
  error_message: z.string().nullable().optional(),
  context_snapshot: z.unknown().nullable().optional(),
  event_id: z.string().nullable().optional(),
  created_at: z.unknown(),
});

function rowToLog(raw: unknown): OperationLogRecord {
  const row = LogRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    operationId: row.operation_id,
    sessionId: row.session_id,
    runId: row.run_id,
    taskId: row.task_id ?? undefined,
    taskRunId: row.task_run_id ?? undefined,
    userId: row.user_id,
    username: row.username ?? undefined,
    enterpriseId: row.enterprise_id ?? undefined,
    source: row.source,
    operationType: row.operation_type,
    operationContent: row.operation_content ?? undefined,
    question: row.question ?? undefined,
    targetContext:
      decodeJson<Record<string, unknown>>(row.target_context) ?? undefined,
    status: row.status,
    risk: row.risk,
    toolCount: Number(row.tool_count),
    approvalCount: Number(row.approval_count),
    sensitiveRedacted: Number(row.sensitive_redacted) === 1,
    createdAt: toIso(row.created_at),
    finishedAt: toIsoOrUndef(row.finished_at),
  };
}

function rowToTrace(raw: unknown): OperationTraceRecord {
  const row = TraceRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    traceId: row.trace_id,
    operationId: row.operation_id,
    runId: row.run_id,
    sequence: row.sequence,
    eventType: row.event_type,
    skillId: row.skill_id ?? undefined,
    rootSkillId: row.root_skill_id ?? undefined,
    skillVersion: row.skill_version ?? undefined,
    skillRevision: row.skill_revision ?? undefined,
    skillDigest: row.skill_digest ?? undefined,
    skillBundleDigest: row.skill_bundle_digest ?? undefined,
    skillProfile: row.skill_profile ?? undefined,
    skillProvenance: row.skill_provenance ?? undefined,
    confirmationType: row.confirmation_type ?? undefined,
    externalEventId: row.external_event_id ?? undefined,
    toolName: row.tool_name ?? undefined,
    toolCallId: row.tool_call_id ?? undefined,
    risk: row.risk,
    requiresApproval: Number(row.requires_approval) === 1,
    approvalId: row.approval_id ?? undefined,
    approvalStatus: row.approval_status,
    approvalMode: row.approval_mode ?? undefined,
    decisionSource: row.decision_source ?? undefined,
    approvalPolicyId: row.approval_policy_id ?? undefined,
    resolvedBy: row.resolved_by ?? undefined,
    inputJson: decodeJson(row.input_json) ?? undefined,
    outputSummary: row.output_summary ?? undefined,
    outputTruncated: Number(row.output_truncated) === 1,
    errorMessage: row.error_message ?? undefined,
    contextSnapshot:
      decodeJson<Record<string, unknown>>(row.context_snapshot) ?? undefined,
    eventId: row.event_id ?? undefined,
    createdAt: toIso(row.created_at),
  };
}

function logToValues(log: OperationLogRecord) {
  return {
    tenant_id: log.tenantId,
    operation_id: log.operationId,
    session_id: log.sessionId,
    run_id: log.runId,
    task_id: log.taskId ?? null,
    task_run_id: log.taskRunId ?? null,
    user_id: log.userId,
    username: log.username ?? null,
    enterprise_id: log.enterpriseId ?? null,
    source: log.source,
    operation_type: log.operationType,
    operation_content: log.operationContent ?? null,
    question: log.question ?? null,
    target_context: encodeJson(log.targetContext) as never,
    status: log.status,
    risk: log.risk,
    tool_count: log.toolCount,
    approval_count: log.approvalCount,
    sensitive_redacted: log.sensitiveRedacted ? 1 : 0,
    created_at: encodeDate(log.createdAt) as Date,
    finished_at: encodeDate(log.finishedAt),
  };
}

function traceToValues(trace: OperationTraceRecord) {
  return {
    tenant_id: trace.tenantId,
    trace_id: trace.traceId,
    operation_id: trace.operationId,
    run_id: trace.runId,
    sequence: trace.sequence,
    event_type: trace.eventType,
    skill_id: trace.skillId ?? null,
    root_skill_id: trace.rootSkillId ?? null,
    skill_version: trace.skillVersion ?? null,
    skill_revision: trace.skillRevision ?? null,
    skill_digest: trace.skillDigest ?? null,
    skill_bundle_digest: trace.skillBundleDigest ?? null,
    skill_profile: trace.skillProfile ?? null,
    skill_provenance: trace.skillProvenance ?? null,
    confirmation_type: trace.confirmationType ?? null,
    external_event_id: trace.externalEventId ?? null,
    tool_name: trace.toolName ?? null,
    tool_call_id: trace.toolCallId ?? null,
    risk: trace.risk,
    requires_approval: trace.requiresApproval ? 1 : 0,
    approval_id: trace.approvalId ?? null,
    approval_status: trace.approvalStatus,
    approval_mode: trace.approvalMode ?? null,
    decision_source: trace.decisionSource ?? null,
    approval_policy_id: trace.approvalPolicyId ?? null,
    resolved_by: trace.resolvedBy ?? null,
    input_json: encodeJson(trace.inputJson) as never,
    output_summary: trace.outputSummary ?? null,
    output_truncated: trace.outputTruncated ? 1 : 0,
    error_message: trace.errorMessage ?? null,
    context_snapshot: encodeJson(trace.contextSnapshot) as never,
    event_id: trace.eventId ?? null,
    created_at: encodeDate(trace.createdAt) as Date,
  };
}

function applyLogFilters(
  query: any,
  options?: ListOperationLogsOptions,
  tableAlias?: string
) {
  const column = (name: string) => (tableAlias ? `${tableAlias}.${name}` : name);
  let nextQuery = query;
  if (options?.userId) nextQuery = nextQuery.where(column("user_id"), "=", options.userId);
  if (options?.source) nextQuery = nextQuery.where(column("source"), "=", options.source);
  if (options?.approvalMode === "conversation") {
    nextQuery = nextQuery.where(column("source"), "=", "rainskills_cli");
  }
  if (options?.status) nextQuery = nextQuery.where(column("status"), "=", options.status);
  if (options?.risk) nextQuery = nextQuery.where(column("risk"), "=", options.risk);
  if (options?.operationType) {
    nextQuery = nextQuery.where(column("operation_type"), "=", options.operationType);
  }
  if (options?.startTime) {
    nextQuery = nextQuery.where(column("created_at"), ">=", new Date(options.startTime));
  }
  if (options?.endTime) {
    nextQuery = nextQuery.where(column("created_at"), "<=", new Date(options.endTime));
  }
  if (options?.query) {
    const pattern = `%${options.query}%`;
    nextQuery = nextQuery.where((eb: any) =>
      eb.or([
        eb(column("username"), "like", pattern),
        eb(column("user_id"), "like", pattern),
        eb(column("operation_type"), "like", pattern),
        eb(column("operation_content"), "like", pattern),
        eb(column("question"), "like", pattern),
      ])
    );
  }
  if (options?.externalEnterpriseId !== undefined) {
    nextQuery = nextQuery.where((eb: any) => eb.or([
      eb(column("source"), "!=", "rainskills_cli"),
      eb(column("enterprise_id"), "=", options.externalEnterpriseId),
    ]));
  }
  return nextQuery;
}

function applyOperationIdFilter(query: any, operationIds: string[] | null, tableAlias?: string) {
  if (operationIds === null) return query;
  const column = tableAlias ? `${tableAlias}.operation_id` : "operation_id";
  if (operationIds.length === 0) {
    return query.where(column, "=", "__no_matching_operation_id__");
  }
  return query.where(column, "in", operationIds);
}

function normalizePage(options?: ListOperationLogsOptions): {
  page: number;
  pageSize: number;
} {
  return {
    page: Math.max(1, Number(options?.page) || 1),
    pageSize: Math.min(Math.max(1, Number(options?.pageSize) || 10), 100),
  };
}

export class MysqlOperationRecordStore implements OperationRecordStore {
  constructor(private readonly db: Kysely<Database>) {}

  async createLog(log: OperationLogRecord): Promise<void> {
    await this.db
      .insertInto("copilot_operation_log")
      .values(logToValues(log))
      .onDuplicateKeyUpdate(logToValues(log))
      .execute();
  }

  async getLogByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord | null> {
    const row = await this.db
      .selectFrom("copilot_operation_log")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId)
      .executeTakeFirst();
    return row ? rowToLog(row) : null;
  }

  async listLogsByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_operation_log")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId)
      .execute();
    return rows.map(rowToLog);
  }

  async getLogByApprovalId(
    tenantId: string,
    approvalId: string
  ): Promise<OperationLogRecord | null> {
    const row = await this.db
      .selectFrom("copilot_operation_trace as trace")
      .innerJoin("copilot_operation_log as log", (join) =>
        join
          .onRef("log.tenant_id", "=", "trace.tenant_id")
          .onRef("log.operation_id", "=", "trace.operation_id")
      )
      .selectAll("log")
      .where("trace.tenant_id", "=", tenantId)
      .where("trace.approval_id", "=", approvalId)
      .executeTakeFirst();
    return row ? rowToLog(row) : null;
  }

  async getLogByToolCallId(
    tenantId: string,
    runId: string,
    toolCallId: string
  ): Promise<OperationLogRecord | null> {
    const row = await this.db
      .selectFrom("copilot_operation_trace as trace")
      .innerJoin("copilot_operation_log as log", (join) =>
        join
          .onRef("log.tenant_id", "=", "trace.tenant_id")
          .onRef("log.operation_id", "=", "trace.operation_id")
      )
      .selectAll("log")
      .where("trace.tenant_id", "=", tenantId)
      .where("trace.run_id", "=", runId)
      .where("trace.tool_call_id", "=", toolCallId)
      .executeTakeFirst();
    return row ? rowToLog(row) : null;
  }

  async updateLog(log: OperationLogRecord): Promise<void> {
    const values = logToValues(log);
    await this.db
      .updateTable("copilot_operation_log")
      .set(values)
      .where("tenant_id", "=", log.tenantId)
      .where("operation_id", "=", log.operationId)
      .execute();
  }

  async appendTrace(trace: OperationTraceRecord): Promise<void> {
    const values = traceToValues(trace);
    await this.db
      .insertInto("copilot_operation_trace")
      .values(values)
      .onDuplicateKeyUpdate(values)
      .execute();
  }

  async getExternalAuditCursor(tenantId: string, enterpriseId: string): Promise<number> {
    const row = await this.db.selectFrom("copilot_external_audit_cursor")
      .select("last_cursor")
      .where("tenant_id", "=", tenantId)
      .where("enterprise_id", "=", enterpriseId)
      .where("source", "=", "rainskills_cli")
      .executeTakeFirst();
    return Number(row?.last_cursor ?? 0);
  }

  async importExternalAuditBatch(batch: ExternalAuditImportBatch): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      for (const log of batch.logs) {
        const values = logToValues(log);
        await trx.insertInto("copilot_operation_log").values(values)
          .onDuplicateKeyUpdate(values).execute();
      }
      for (const trace of batch.traces) {
        const values = traceToValues(trace);
        await trx.insertInto("copilot_operation_trace").values(values)
          .onDuplicateKeyUpdate(values).execute();
      }
      const cursor = {
        tenant_id: batch.tenantId,
        enterprise_id: batch.enterpriseId,
        source: batch.source,
        last_cursor: batch.nextCursor,
        updated_at: new Date(),
      };
      await trx.insertInto("copilot_external_audit_cursor").values(cursor)
        .onDuplicateKeyUpdate({
          last_cursor: sql<number>`GREATEST(last_cursor, ${batch.nextCursor})`,
          updated_at: new Date(),
        })
        .execute();
    });
  }

  async listLogs(
    tenantId: string,
    options?: ListOperationLogsOptions
  ): Promise<OperationRecordListResult> {
    const { page, pageSize } = normalizePage(options);
    const approvalOperationIds = await this.getApprovalModeOperationIds(
      tenantId,
      options?.approvalMode
    );
    let query = this.db
      .selectFrom("copilot_operation_log")
      .selectAll()
      .where("tenant_id", "=", tenantId);
    query = applyLogFilters(query, options);
    query = applyOperationIdFilter(query, approvalOperationIds);

    const rows = await query
      .orderBy("created_at", "desc")
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();

    let countQuery = this.db
      .selectFrom("copilot_operation_log")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("tenant_id", "=", tenantId);
    countQuery = applyLogFilters(countQuery, options);
    countQuery = applyOperationIdFilter(countQuery, approvalOperationIds);
    const totalRow = await countQuery.executeTakeFirst();
    const stats = await this.getListStats(tenantId, options, approvalOperationIds);
    const approvalSummaries = await this.getApprovalSummaries(
      tenantId,
      rows.map((row) => row.operation_id)
    );
    return {
      items: rows.map(rowToLog),
      total: Number(totalRow?.count ?? 0),
      page,
      pageSize,
      stats,
      approvalSummaries,
    };
  }

  private async getApprovalModeOperationIds(
    tenantId: string,
    approvalMode?: string
  ): Promise<string[] | null> {
    if (!approvalMode || approvalMode === "unknown" || approvalMode === "conversation") {
      return null;
    }
    let query = this.db
      .selectFrom("copilot_operation_trace")
      .select("operation_id")
      .where("tenant_id", "=", tenantId)
      .where("event_type", "=", "approval_requested")
      .where("approval_id", "is not", null);
    if (approvalMode === "auto") {
      query = query.where("approval_mode", "=", "auto");
    } else {
      query = query.where((eb) =>
        eb.or([
          eb("approval_mode", "=", "manual"),
          eb("approval_mode", "is", null),
        ])
      );
    }
    const rows = await query.groupBy("operation_id").execute();
    return rows.map((row) => row.operation_id);
  }

  private async getApprovalSummaries(
    tenantId: string,
    operationIds: string[]
  ): Promise<Record<string, OperationApprovalSummary>> {
    const summaries: Record<string, OperationApprovalSummary> = {};
    for (const operationId of operationIds) {
      summaries[operationId] = createEmptyOperationApprovalSummary();
    }
    if (operationIds.length === 0) return summaries;
    const rows = await this.db
      .selectFrom("copilot_operation_trace")
      .select(["operation_id", "approval_id", "approval_mode"])
      .where("tenant_id", "=", tenantId)
      .where("operation_id", "in", operationIds)
      .where("event_type", "=", "approval_requested")
      .where("approval_id", "is not", null)
      .execute();
    const seenApprovals = new Set<string>();
    for (const row of rows) {
      const approvalId = row.approval_id;
      if (!approvalId) continue;
      const key = `${tenantId}:${approvalId}`;
      if (seenApprovals.has(key)) continue;
      seenApprovals.add(key);
      const summary =
        summaries[row.operation_id] ?? createEmptyOperationApprovalSummary();
      summary.total += 1;
      if (row.approval_mode === "auto") {
        summary.auto += 1;
      } else {
        summary.manual += 1;
      }
      summaries[row.operation_id] = summary;
    }
    return summaries;
  }

  private async getListStats(
    tenantId: string,
    options?: ListOperationLogsOptions,
    approvalOperationIds: string[] | null = null
  ): Promise<OperationRecordStats> {
    const stats = createEmptyOperationRecordStats();
    let sourceQuery = this.db
      .selectFrom("copilot_operation_log")
      .select(["source"])
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("tenant_id", "=", tenantId);
    sourceQuery = applyLogFilters(sourceQuery, options);
    sourceQuery = applyOperationIdFilter(sourceQuery, approvalOperationIds);
    const sourceRows = await sourceQuery.groupBy("source").execute();
    for (const row of sourceRows) {
      stats.sources[row.source] = Number(row.count ?? 0);
    }

    let approvalQuery = this.db
      .selectFrom("copilot_operation_log as log")
      .innerJoin("copilot_operation_trace as trace", (join) =>
        join
          .onRef("log.tenant_id", "=", "trace.tenant_id")
          .onRef("log.operation_id", "=", "trace.operation_id")
      )
      .select(["trace.approval_id as approval_id", "trace.approval_mode as approval_mode"])
      .where("log.tenant_id", "=", tenantId)
      .where("trace.event_type", "=", "approval_requested")
      .where("trace.approval_id", "is not", null);
    approvalQuery = applyLogFilters(approvalQuery, options, "log");
    approvalQuery = applyOperationIdFilter(
      approvalQuery,
      approvalOperationIds,
      "log"
    );
    const approvalRows = await approvalQuery.execute();
    const seenApprovals = new Set<string>();
    for (const row of approvalRows) {
      const approvalId = row.approval_id;
      if (!approvalId || seenApprovals.has(approvalId)) continue;
      seenApprovals.add(approvalId);
      stats.approvals.total += 1;
      if (row.approval_mode === "auto") {
        stats.approvals.auto += 1;
      } else {
        stats.approvals.manual += 1;
      }
    }
    return stats;
  }

  async getDetail(
    tenantId: string,
    operationId: string
  ): Promise<OperationRecordDetail | null> {
    const logRow = await this.db
      .selectFrom("copilot_operation_log")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("operation_id", "=", operationId)
      .executeTakeFirst();
    if (!logRow) return null;
    const traces = await this.db
      .selectFrom("copilot_operation_trace")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("operation_id", "=", operationId)
      .orderBy("sequence", "asc")
      .orderBy("created_at", "asc")
      .execute();
    return {
      log: rowToLog(logRow),
      traces: traces.map(rowToTrace),
    };
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const logs = await this.db
      .selectFrom("copilot_operation_log")
      .select("operation_id")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .execute();
    const operationIds = logs.map((row) => row.operation_id);
    if (operationIds.length === 0) return 0;
    const traceResult = await this.db
      .deleteFrom("copilot_operation_trace")
      .where("tenant_id", "=", tenantId)
      .where("operation_id", "in", operationIds)
      .executeTakeFirst();
    const logResult = await this.db
      .deleteFrom("copilot_operation_log")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return Number(traceResult.numDeletedRows ?? 0) + Number(logResult.numDeletedRows ?? 0);
  }
}

export const mysqlOperationRecordStoreInternals = {
  applyLogFilters,
};
