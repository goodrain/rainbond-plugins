import { createServerId } from "../utils/id.js";

export type OperationSource =
  | "chat"
  | "scheduled_task"
  | "scheduled_task_test"
  | "feishu"
  | "rainskills_cli";
export type OperationStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected";
export type OperationRisk = "none" | "low" | "medium" | "high";
export type OperationApprovalStatus =
  | "none"
  | "pending"
  | "approved"
  | "rejected";
export type OperationApprovalMode = "manual" | "auto" | "unknown";
export type OperationApprovalFilterMode = OperationApprovalMode | "conversation";
export type OperationDecisionSource =
  | "web_once"
  | "feishu_once"
  | "policy"
  | "scheduled_policy"
  | "system_recovery";

export interface OperationLogRecord {
  tenantId: string;
  operationId: string;
  sessionId: string;
  runId: string;
  taskId?: string;
  taskRunId?: string;
  userId: string;
  username?: string;
  enterpriseId?: string;
  source: OperationSource;
  operationType: string;
  operationContent?: string;
  question?: string;
  targetContext?: Record<string, unknown>;
  status: OperationStatus;
  risk: OperationRisk;
  toolCount: number;
  approvalCount: number;
  sensitiveRedacted: boolean;
  createdAt: string;
  finishedAt?: string;
}

export interface OperationTraceRecord {
  tenantId: string;
  traceId: string;
  operationId: string;
  runId: string;
  sequence: number;
  eventType: string;
  skillId?: string;
  toolName?: string;
  toolCallId?: string;
  risk: OperationRisk;
  requiresApproval: boolean;
  approvalId?: string;
  approvalStatus: OperationApprovalStatus;
  approvalMode?: OperationApprovalMode;
  decisionSource?: OperationDecisionSource;
  approvalPolicyId?: string;
  resolvedBy?: string;
  inputJson?: unknown;
  outputSummary?: string;
  outputTruncated: boolean;
  errorMessage?: string;
  contextSnapshot?: Record<string, unknown>;
  eventId?: string;
  rootSkillId?: string;
  skillVersion?: string;
  skillRevision?: string;
  skillDigest?: string;
  skillBundleDigest?: string;
  skillProfile?: string;
  skillProvenance?: string;
  confirmationType?: string;
  externalEventId?: string;
  createdAt: string;
}

export interface ListOperationLogsOptions {
  userId?: string;
  source?: OperationSource;
  approvalMode?: OperationApprovalFilterMode;
  status?: OperationStatus;
  risk?: OperationRisk;
  operationType?: string;
  query?: string;
  startTime?: string;
  endTime?: string;
  externalEnterpriseId?: string;
  page?: number;
  pageSize?: number;
}

export interface OperationRecordListResult {
  items: OperationLogRecord[];
  total: number;
  page: number;
  pageSize: number;
  stats: OperationRecordStats;
  approvalSummaries: Record<string, OperationApprovalSummary>;
}

export interface OperationApprovalSummary {
  total: number;
  manual: number;
  auto: number;
}

export interface OperationRecordStats {
  approvals: {
    total: number;
    manual: number;
    auto: number;
  };
  sources: Record<OperationSource, number>;
}

export interface OperationRecordDetail {
  log: OperationLogRecord;
  traces: OperationTraceRecord[];
}

export interface OperationRecordStore {
  createLog(log: OperationLogRecord): Promise<void>;
  getLogByRunId(tenantId: string, runId: string): Promise<OperationLogRecord | null>;
  listLogsByRunId(tenantId: string, runId: string): Promise<OperationLogRecord[]>;
  getLogByApprovalId(
    tenantId: string,
    approvalId: string
  ): Promise<OperationLogRecord | null>;
  getLogByToolCallId(
    tenantId: string,
    runId: string,
    toolCallId: string
  ): Promise<OperationLogRecord | null>;
  updateLog(log: OperationLogRecord): Promise<void>;
  appendTrace(trace: OperationTraceRecord): Promise<void>;
  getExternalAuditCursor(tenantId: string, enterpriseId: string): Promise<number>;
  importExternalAuditBatch(batch: ExternalAuditImportBatch): Promise<void>;
  listLogs(
    tenantId: string,
    options?: ListOperationLogsOptions
  ): Promise<OperationRecordListResult>;
  getDetail(
    tenantId: string,
    operationId: string
  ): Promise<OperationRecordDetail | null>;
  deleteBySession(sessionId: string, tenantId: string): Promise<number>;
}

export interface ExternalAuditImportBatch {
  tenantId: string;
  enterpriseId: string;
  source: "rainskills_cli";
  logs: OperationLogRecord[];
  traces: OperationTraceRecord[];
  nextCursor: number;
}

export function createOperationLogRecord(
  input: Omit<
    Partial<OperationLogRecord> &
      Pick<
        OperationLogRecord,
        | "tenantId"
        | "sessionId"
        | "runId"
        | "userId"
        | "source"
        | "operationType"
        | "status"
      >,
    "toolCount" | "approvalCount" | "risk" | "sensitiveRedacted"
  > & {
    operationId?: string;
    risk?: OperationRisk;
    toolCount?: number;
    approvalCount?: number;
    sensitiveRedacted?: boolean;
  }
): OperationLogRecord {
  return {
    operationId: input.operationId ?? createServerId("op"),
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    runId: input.runId,
    taskId: input.taskId,
    taskRunId: input.taskRunId,
    userId: input.userId,
    username: input.username,
    enterpriseId: input.enterpriseId,
    source: input.source,
    operationType: input.operationType,
    operationContent: input.operationContent,
    question: input.question,
    targetContext: input.targetContext,
    status: input.status,
    risk: input.risk ?? "none",
    toolCount: input.toolCount ?? 0,
    approvalCount: input.approvalCount ?? 0,
    sensitiveRedacted: input.sensitiveRedacted ?? true,
    createdAt: input.createdAt ?? new Date().toISOString(),
    finishedAt: input.finishedAt,
  };
}

export function createOperationTraceRecord(
  input: Omit<
    Partial<OperationTraceRecord> &
      Pick<
        OperationTraceRecord,
        "tenantId" | "operationId" | "runId" | "sequence" | "eventType"
      >,
    "risk" | "requiresApproval" | "approvalStatus" | "outputTruncated"
  > & {
    traceId?: string;
    risk?: OperationRisk;
    requiresApproval?: boolean;
    approvalStatus?: OperationApprovalStatus;
    outputTruncated?: boolean;
  }
): OperationTraceRecord {
  return {
    traceId: input.traceId ?? createServerId("trace"),
    tenantId: input.tenantId,
    operationId: input.operationId,
    runId: input.runId,
    sequence: input.sequence,
    eventType: input.eventType,
    skillId: input.skillId,
    toolName: input.toolName,
    toolCallId: input.toolCallId,
    risk: input.risk ?? "none",
    requiresApproval: input.requiresApproval ?? false,
    approvalId: input.approvalId,
    approvalStatus: input.approvalStatus ?? "none",
    approvalMode: input.approvalMode,
    decisionSource: input.decisionSource,
    approvalPolicyId: input.approvalPolicyId,
    resolvedBy: input.resolvedBy,
    inputJson: input.inputJson,
    outputSummary: input.outputSummary,
    outputTruncated: input.outputTruncated ?? false,
    errorMessage: input.errorMessage,
    contextSnapshot: input.contextSnapshot,
    eventId: input.eventId,
    rootSkillId: input.rootSkillId,
    skillVersion: input.skillVersion,
    skillRevision: input.skillRevision,
    skillDigest: input.skillDigest,
    skillBundleDigest: input.skillBundleDigest,
    skillProfile: input.skillProfile,
    skillProvenance: input.skillProvenance,
    confirmationType: input.confirmationType,
    externalEventId: input.externalEventId,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export function createEmptyOperationRecordStats(): OperationRecordStats {
  return {
    approvals: {
      total: 0,
      manual: 0,
      auto: 0,
    },
    sources: {
      chat: 0,
      scheduled_task: 0,
      scheduled_task_test: 0,
      feishu: 0,
      rainskills_cli: 0,
    },
  };
}

export function createEmptyOperationApprovalSummary(): OperationApprovalSummary {
  return {
    total: 0,
    manual: 0,
    auto: 0,
  };
}

export function computeOperationApprovalSummaries(
  logs: OperationLogRecord[],
  traces: OperationTraceRecord[]
): Record<string, OperationApprovalSummary> {
  const operationIds = new Set(logs.map((log) => log.operationId));
  const summaries: Record<string, OperationApprovalSummary> = {};
  const seenApprovals = new Set<string>();
  for (const log of logs) {
    summaries[log.operationId] = createEmptyOperationApprovalSummary();
  }
  for (const trace of traces) {
    if (!operationIds.has(trace.operationId)) continue;
    if (trace.eventType !== "approval_requested") continue;
    if (!trace.approvalId) continue;
    const key = `${trace.tenantId}:${trace.approvalId}`;
    if (seenApprovals.has(key)) continue;
    seenApprovals.add(key);
    const summary =
      summaries[trace.operationId] ?? createEmptyOperationApprovalSummary();
    summary.total += 1;
    if (trace.approvalMode === "auto") {
      summary.auto += 1;
    } else {
      summary.manual += 1;
    }
    summaries[trace.operationId] = summary;
  }
  return summaries;
}

function logMatchesApprovalMode(
  log: OperationLogRecord,
  summaries: Record<string, OperationApprovalSummary>,
  approvalMode?: OperationApprovalFilterMode
): boolean {
  if (!approvalMode || approvalMode === "unknown") return true;
  if (approvalMode === "conversation") {
    return log.source === "rainskills_cli";
  }
  const summary = summaries[log.operationId] ?? createEmptyOperationApprovalSummary();
  return approvalMode === "auto" ? summary.auto > 0 : summary.manual > 0;
}

export function computeOperationRecordStats(
  logs: OperationLogRecord[],
  traces: OperationTraceRecord[]
): OperationRecordStats {
  const stats = createEmptyOperationRecordStats();
  const operationIds = new Set<string>();
  for (const log of logs) {
    operationIds.add(log.operationId);
    stats.sources[log.source] = (stats.sources[log.source] ?? 0) + 1;
  }

  const seenApprovals = new Set<string>();
  for (const trace of traces) {
    if (!operationIds.has(trace.operationId)) continue;
    if (trace.eventType !== "approval_requested") continue;
    if (!trace.approvalId) continue;
    const key = `${trace.tenantId}:${trace.approvalId}`;
    if (seenApprovals.has(key)) continue;
    seenApprovals.add(key);
    stats.approvals.total += 1;
    if (trace.approvalMode === "auto") {
      stats.approvals.auto += 1;
    } else {
      stats.approvals.manual += 1;
    }
  }
  return stats;
}

function normalizePage(options?: ListOperationLogsOptions): {
  page: number;
  pageSize: number;
} {
  const page = Math.max(1, Number(options?.page) || 1);
  const pageSize = Math.min(Math.max(1, Number(options?.pageSize) || 10), 100);
  return { page, pageSize };
}

function traceSort(a: OperationTraceRecord, b: OperationTraceRecord): number {
  if (a.sequence !== b.sequence) return a.sequence - b.sequence;
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

function logMatches(log: OperationLogRecord, options?: ListOperationLogsOptions): boolean {
  if (!options) return true;
  if (options.userId && log.userId !== options.userId) return false;
  if (options.source && log.source !== options.source) return false;
  if (options.status && log.status !== options.status) return false;
  if (options.risk && log.risk !== options.risk) return false;
  if (options.operationType && log.operationType !== options.operationType) return false;
  if (options.startTime && log.createdAt < options.startTime) return false;
  if (options.endTime && log.createdAt > options.endTime) return false;
  if (options.externalEnterpriseId !== undefined && log.source === "rainskills_cli" &&
    log.enterpriseId !== options.externalEnterpriseId) return false;
  if (options.query) {
    const needle = options.query.toLowerCase();
    const haystack = [
      log.username,
      log.userId,
      log.operationType,
      log.operationContent,
      log.question,
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

export class InMemoryOperationRecordStore implements OperationRecordStore {
  private readonly logs = new Map<string, OperationLogRecord>();
  private readonly traces: OperationTraceRecord[] = [];
  private readonly externalCursors = new Map<string, number>();

  private key(tenantId: string, operationId: string): string {
    return `${tenantId}:${operationId}`;
  }

  async createLog(log: OperationLogRecord): Promise<void> {
    this.logs.set(this.key(log.tenantId, log.operationId), { ...log });
  }

  async getLogByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord | null> {
    return (
      Array.from(this.logs.values()).find(
        (log) => log.tenantId === tenantId && log.runId === runId
      ) ?? null
    );
  }

  async listLogsByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord[]> {
    return Array.from(this.logs.values()).filter(
      (log) => log.tenantId === tenantId && log.runId === runId
    );
  }

  async getLogByApprovalId(
    tenantId: string,
    approvalId: string
  ): Promise<OperationLogRecord | null> {
    const trace = this.traces.find(
      (current) =>
        current.tenantId === tenantId && current.approvalId === approvalId
    );
    if (!trace) return null;
    return this.logs.get(this.key(tenantId, trace.operationId)) ?? null;
  }

  async getLogByToolCallId(
    tenantId: string,
    runId: string,
    toolCallId: string
  ): Promise<OperationLogRecord | null> {
    const trace = this.traces.find(
      (current) =>
        current.tenantId === tenantId &&
        current.runId === runId &&
        current.toolCallId === toolCallId
    );
    if (!trace) return null;
    return this.logs.get(this.key(tenantId, trace.operationId)) ?? null;
  }

  async updateLog(log: OperationLogRecord): Promise<void> {
    this.logs.set(this.key(log.tenantId, log.operationId), { ...log });
  }

  async appendTrace(trace: OperationTraceRecord): Promise<void> {
    const index = this.traces.findIndex(
      (current) =>
        current.tenantId === trace.tenantId && current.traceId === trace.traceId
    );
    if (index >= 0) {
      this.traces[index] = { ...trace };
    } else {
      this.traces.push({ ...trace });
    }
  }

  async getExternalAuditCursor(tenantId: string, enterpriseId: string): Promise<number> {
    return this.externalCursors.get(`${tenantId}:${enterpriseId}:rainskills_cli`) ?? 0;
  }

  async importExternalAuditBatch(batch: ExternalAuditImportBatch): Promise<void> {
    const nextLogs = new Map(this.logs);
    const nextTraces = [...this.traces];
    for (const log of batch.logs) nextLogs.set(this.key(log.tenantId, log.operationId), { ...log });
    for (const trace of batch.traces) {
      const index = nextTraces.findIndex((current) =>
        current.tenantId === trace.tenantId && current.traceId === trace.traceId);
      if (index >= 0) nextTraces[index] = { ...trace };
      else nextTraces.push({ ...trace });
    }
    this.logs.clear();
    for (const [key, log] of nextLogs) this.logs.set(key, log);
    this.traces.splice(0, this.traces.length, ...nextTraces);
    const cursorKey = `${batch.tenantId}:${batch.enterpriseId}:${batch.source}`;
    const currentCursor = this.externalCursors.get(cursorKey) ?? 0;
    this.externalCursors.set(cursorKey, Math.max(currentCursor, batch.nextCursor));
  }

  async listLogs(
    tenantId: string,
    options?: ListOperationLogsOptions
  ): Promise<OperationRecordListResult> {
    const { page, pageSize } = normalizePage(options);
    const tenantTraces = this.traces.filter((trace) => trace.tenantId === tenantId);
    const prefiltered = Array.from(this.logs.values())
      .filter((log) => log.tenantId === tenantId && logMatches(log, options));
    const allApprovalSummaries = computeOperationApprovalSummaries(
      prefiltered,
      tenantTraces
    );
    const matched = prefiltered
      .filter((log) =>
        logMatchesApprovalMode(log, allApprovalSummaries, options?.approvalMode)
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    const start = (page - 1) * pageSize;
    const items = matched.slice(start, start + pageSize);
    return {
      items,
      total: matched.length,
      page,
      pageSize,
      stats: computeOperationRecordStats(
        matched,
        tenantTraces
      ),
      approvalSummaries: computeOperationApprovalSummaries(items, tenantTraces),
    };
  }

  async getDetail(
    tenantId: string,
    operationId: string
  ): Promise<OperationRecordDetail | null> {
    const log = this.logs.get(this.key(tenantId, operationId));
    if (!log) return null;
    return {
      log,
      traces: this.traces
        .filter(
          (trace) =>
            trace.tenantId === tenantId && trace.operationId === operationId
        )
        .sort(traceSort),
    };
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const operationIds = new Set<string>();
    for (const log of this.logs.values()) {
      if (log.sessionId === sessionId && log.tenantId === tenantId) {
        operationIds.add(log.operationId);
      }
    }
    for (const operationId of operationIds) {
      this.logs.delete(this.key(tenantId, operationId));
    }
    let removedTraces = 0;
    for (let index = this.traces.length - 1; index >= 0; index -= 1) {
      const trace = this.traces[index];
      if (trace.tenantId === tenantId && operationIds.has(trace.operationId)) {
        this.traces.splice(index, 1);
        removedTraces += 1;
      }
    }
    return operationIds.size + removedTraces;
  }
}

export function createInMemoryOperationRecordStore(): OperationRecordStore {
  return new InMemoryOperationRecordStore();
}

export const operationRecordStoreInternals = {
  computeOperationRecordStats,
  computeOperationApprovalSummaries,
  createEmptyOperationRecordStats,
  createEmptyOperationApprovalSummary,
  logMatches,
  logMatchesApprovalMode,
  normalizePage,
  traceSort,
};
