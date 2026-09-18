import type {
  ApprovalListResult,
  ApprovalRecord,
  ApprovalStore,
  ListApprovalsOptions,
} from "./approval-store.js";
import type { EventRecord, EventStore } from "./event-store.js";
import {
  readJsonArray,
  resolveStoreFile,
  withFileLock,
  writeJsonArray,
} from "./file-store-utils.js";
import type { RunRecord, RunStore } from "./run-store.js";
import type {
  ListOperationLogsOptions,
  OperationLogRecord,
  OperationRecordDetail,
  OperationRecordListResult,
  OperationRecordStore,
  OperationTraceRecord,
  ExternalAuditImportBatch,
} from "./operation-record-store.js";
import { operationRecordStoreInternals } from "./operation-record-store.js";
import {
  normalizeSessionRecord,
  normalizeSessionScope,
  SessionUniqueConstraintViolation,
  type ListByUserOptions,
  type SessionRecord,
  type SessionScope,
  type SessionStore,
} from "./session-store.js";
import type { RunRecordStatus } from "./run-store.js";

// P0-3 step 2: soft-delete invariant lives at the store boundary so we
// don't have to comb every `getById`/`listByUser` call site for a
// `WHERE clearedAt IS NULL` check. Treat tombstoned sessions as not-found.
function isSessionCleared(session: SessionRecord): boolean {
  return session.clearedAt != null;
}

export class FileSessionStore implements SessionStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = resolveStoreFile(dataDir, "sessions");
  }

  async create(session: SessionRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const normalized = normalizeSessionRecord(session);
      const occupied = sessions
        .map(normalizeSessionRecord)
        .some(
          (current) =>
            current.tenantId === normalized.tenantId &&
            current.userId === normalized.userId &&
            current.channel === normalized.channel &&
            current.conversationKey === normalized.conversationKey
        );
      if (occupied) {
        throw new SessionUniqueConstraintViolation(
          normalized.tenantId,
          normalized.userId,
          normalized
        );
      }
      sessions.push(normalized);
      await writeJsonArray(this.filePath, sessions);
    });
  }

  async getById(sessionId: string, tenantId: string): Promise<SessionRecord | null> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const session =
        sessions.find(
          (session) =>
            session.sessionId === sessionId && session.tenantId === tenantId
        ) ?? null;

      if (!session || isSessionCleared(session)) {
        return null;
      }
      return normalizeSessionRecord(session);
    });
  }

  async getByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord | null> {
    const normalizedScope = normalizeSessionScope(scope);
    return withFileLock(this.filePath, async () => {
      const sessions = (await readJsonArray<SessionRecord>(this.filePath)).map(
        normalizeSessionRecord
      );
      return (
        sessions.find(
          (session) =>
            session.tenantId === tenantId &&
            session.userId === userId &&
            session.channel === normalizedScope.channel &&
            session.conversationKey === normalizedScope.conversationKey &&
            !isSessionCleared(session)
        ) ?? null
      );
    });
  }

  async update(session: SessionRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const normalizedSession = normalizeSessionRecord(session);
      const next = sessions.map((current) =>
        current.sessionId === session.sessionId &&
        current.tenantId === session.tenantId
          ? normalizedSession
          : current
      );
      await writeJsonArray(this.filePath, next);
    });
  }

  async updateWithVersion(
    sessionId: string,
    tenantId: string,
    expectedUpdatedAt: string,
    patch: Partial<SessionRecord>
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const target = sessions.find(
        (s) => s.sessionId === sessionId && s.tenantId === tenantId
      );
      if (!target || isSessionCleared(target)) return false;
      if (target.updatedAt !== expectedUpdatedAt) return false;
      const merged = normalizeSessionRecord({
        ...target,
        ...patch,
        sessionId,
        tenantId,
        updatedAt: new Date().toISOString(),
      });
      const next = sessions.map((s) =>
        s.sessionId === sessionId && s.tenantId === tenantId ? merged : s
      );
      await writeJsonArray(this.filePath, next);
      return true;
    });
  }

  async listByUser(
    tenantId: string,
    userId: string,
    options?: ListByUserOptions
  ): Promise<SessionRecord[]> {
    const limit = Math.min(Math.max(options?.limit ?? 20, 0), 100);
    const offset = options?.offset ?? 0;
    return withFileLock(this.filePath, async () => {
      const sessions = (await readJsonArray<SessionRecord>(this.filePath)).map(
        normalizeSessionRecord
      );
      const matched = sessions
        .filter(
          (session) =>
            session.tenantId === tenantId &&
            session.userId === userId &&
            (options?.channel === undefined ||
              session.channel === options.channel) &&
            (options?.conversationKey === undefined ||
              session.conversationKey === options.conversationKey) &&
            !isSessionCleared(session)
        )
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
      return matched.slice(offset, offset + limit).map(normalizeSessionRecord);
    });
  }

  async delete(
    sessionId: string,
    tenantId: string,
    userId: string
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const target = sessions.find(
        (session) =>
          session.sessionId === sessionId && session.tenantId === tenantId
      );
      if (!target || target.userId !== userId) {
        return false;
      }
      const next = sessions.filter(
        (session) =>
          !(session.sessionId === sessionId && session.tenantId === tenantId)
      );
      await writeJsonArray(this.filePath, next);
      return true;
    });
  }

  async markCleared(sessionId: string, tenantId: string): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const target = sessions.find(
        (session) =>
          session.sessionId === sessionId && session.tenantId === tenantId
      );
      if (!target || isSessionCleared(target)) {
        return false;
      }
      const now = new Date().toISOString();
      const next = sessions.map((session) =>
        session.sessionId === sessionId && session.tenantId === tenantId
          ? { ...session, clearedAt: now, updatedAt: now }
          : session
      );
      await writeJsonArray(this.filePath, next);
      return true;
    });
  }

  async hardDelete(sessionId: string, tenantId: string): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const next = sessions.filter(
        (session) =>
          !(session.sessionId === sessionId && session.tenantId === tenantId)
      );
      if (next.length === sessions.length) return false;
      await writeJsonArray(this.filePath, next);
      return true;
    });
  }

  async findStaleCleared(options: {
    olderThanMs: number;
  }): Promise<SessionRecord[]> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const cutoff = Date.now() - options.olderThanMs;
      return sessions.filter((session) => {
        if (!session.clearedAt) return false;
        const at = new Date(session.clearedAt).getTime();
        return Number.isFinite(at) && at <= cutoff;
      });
    });
  }

  async findClearedByUser(
    tenantId: string,
    userId: string
  ): Promise<SessionRecord[]> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      return sessions
        .filter(
          (session) =>
            session.tenantId === tenantId &&
            session.userId === userId &&
            isSessionCleared(session)
        )
        .map(normalizeSessionRecord);
    });
  }

  async findClearedByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord[]> {
    const normalizedScope = normalizeSessionScope(scope);
    return withFileLock(this.filePath, async () => {
      const sessions = (await readJsonArray<SessionRecord>(this.filePath)).map(
        normalizeSessionRecord
      );
      return sessions.filter(
        (session) =>
          session.tenantId === tenantId &&
          session.userId === userId &&
          session.channel === normalizedScope.channel &&
          session.conversationKey === normalizedScope.conversationKey &&
          isSessionCleared(session)
      );
    });
  }

  async findIdle(options: {
    olderThanMs: number;
    limit?: number;
  }): Promise<SessionRecord[]> {
    return withFileLock(this.filePath, async () => {
      const sessions = await readJsonArray<SessionRecord>(this.filePath);
      const cutoff = Date.now() - options.olderThanMs;
      const matched = sessions
        .filter((session) => {
          if (isSessionCleared(session)) return false;
          const at = new Date(session.updatedAt).getTime();
          return Number.isFinite(at) && at <= cutoff;
        })
        .sort((a, b) =>
          a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0
        );
      if (typeof options.limit === "number" && options.limit >= 0) {
        return matched.slice(0, options.limit).map(normalizeSessionRecord);
      }
      return matched.map(normalizeSessionRecord);
    });
  }
}

export class FileRunStore implements RunStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = resolveStoreFile(dataDir, "runs");
  }

  async create(run: RunRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      runs.push(run);
      await writeJsonArray(this.filePath, runs);
    });
  }

  async createIfAbsent(run: RunRecord): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      if (
        runs.some(
          (current) =>
            current.runId === run.runId && current.tenantId === run.tenantId
        )
      ) {
        return false;
      }
      runs.push(run);
      await writeJsonArray(this.filePath, runs);
      return true;
    });
  }

  async getById(runId: string, tenantId: string): Promise<RunRecord | null> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      return (
        runs.find((run) => run.runId === runId && run.tenantId === tenantId) ??
        null
      );
    });
  }

  async update(run: RunRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      const next = runs.map((current) =>
        current.runId === run.runId && current.tenantId === run.tenantId
          ? run
          : current
      );
      await writeJsonArray(this.filePath, next);
    });
  }

  async listBySession(sessionId: string, tenantId: string): Promise<RunRecord[]> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      return runs.filter(
        (run) => run.sessionId === sessionId && run.tenantId === tenantId
      );
    });
  }

  async setCancelRequested(
    runId: string,
    tenantId: string,
    value: boolean
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      let found = false;
      const next = runs.map((current) => {
        if (current.runId === runId && current.tenantId === tenantId) {
          found = true;
          return { ...current, cancelRequested: value };
        }
        return current;
      });
      if (found) {
        await writeJsonArray(this.filePath, next);
      }
      return found;
    });
  }

  async getCancelRequested(
    runId: string,
    tenantId: string
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      const run = runs.find(
        (r) => r.runId === runId && r.tenantId === tenantId
      );
      return run?.cancelRequested === true;
    });
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      const next = runs.filter(
        (run) => !(run.sessionId === sessionId && run.tenantId === tenantId)
      );
      const removed = runs.length - next.length;
      if (removed > 0) {
        await writeJsonArray(this.filePath, next);
      }
      return removed;
    });
  }

  async findStaleAbortRequested(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      const cutoff = Date.now() - options.olderThanMs;
      const statusSet = new Set<RunRecordStatus>(options.statusIn);
      return runs.filter((run) => {
        if (!run.cancelRequested) return false;
        if (!statusSet.has(run.status)) return false;
        const startedAtMs = new Date(run.startedAt).getTime();
        return Number.isFinite(startedAtMs) && startedAtMs <= cutoff;
      });
    });
  }

  async findByStatusOlderThan(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    if (options.statusIn.length === 0) return [];
    return withFileLock(this.filePath, async () => {
      const runs = await readJsonArray<RunRecord>(this.filePath);
      const cutoff = Date.now() - options.olderThanMs;
      const statusSet = new Set<RunRecordStatus>(options.statusIn);
      return runs.filter((run) => {
        if (!statusSet.has(run.status)) return false;
        const startedAtMs = new Date(run.startedAt).getTime();
        return Number.isFinite(startedAtMs) && startedAtMs <= cutoff;
      });
    });
  }
}

export class FileEventStore implements EventStore {
  private readonly filePath: string;
  private readonly sequenceFilePath: string;

  constructor(dataDir: string) {
    this.filePath = resolveStoreFile(dataDir, "events");
    this.sequenceFilePath = resolveStoreFile(dataDir, "event-sequences");
  }

  async append(event: EventRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const events = await readJsonArray<EventRecord>(this.filePath);
      events.push(event);
      await writeJsonArray(this.filePath, events);
    });
  }

  async listByRun(
    runId: string,
    tenantId: string,
    options?: { afterSequence?: number; limit?: number; order?: "asc" | "desc" }
  ): Promise<EventRecord[]> {
    return withFileLock(this.filePath, async () => {
      const events = await readJsonArray<EventRecord>(this.filePath);
      const matched = events.filter((event) => {
        if (event.runId !== runId || event.tenantId !== tenantId) {
          return false;
        }

        if (
          options?.afterSequence !== undefined &&
          event.sequence <= options.afterSequence
        ) {
          return false;
        }

        return true;
      });

      const ordered =
        options?.order === "desc"
          ? matched.slice().sort((a, b) => b.sequence - a.sequence)
          : matched.slice().sort((a, b) => a.sequence - b.sequence);

      if (typeof options?.limit === "number" && options.limit >= 0) {
        return ordered.slice(0, options.limit);
      }
      return ordered;
    });
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const events = await readJsonArray<EventRecord>(this.filePath);
      const next = events.filter(
        (event) =>
          !(event.sessionId === sessionId && event.tenantId === tenantId)
      );
      const removed = events.length - next.length;
      if (removed > 0) {
        await writeJsonArray(this.filePath, next);
      }
      return removed;
    });
  }

  async reserveSequences(
    runId: string,
    tenantId: string,
    count: number
  ): Promise<{ start: number; end: number }> {
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`reserveSequences: count must be positive, got ${count}`);
    }
    return withFileLock(this.sequenceFilePath, async () => {
      const rows = await readJsonArray<{
        tenantId: string;
        runId: string;
        lastSeq: number;
      }>(this.sequenceFilePath);
      const index = rows.findIndex(
        (row) => row.tenantId === tenantId && row.runId === runId
      );
      const previous = index >= 0 ? rows[index].lastSeq : 0;
      const end = previous + count;
      const next = { tenantId, runId, lastSeq: end };
      if (index >= 0) {
        rows[index] = next;
      } else {
        rows.push(next);
      }
      await writeJsonArray(this.sequenceFilePath, rows);
      return { start: previous + 1, end };
    });
  }
}

export class FileApprovalStore implements ApprovalStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = resolveStoreFile(dataDir, "approvals");
  }

  async create(approval: ApprovalRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      approvals.push(approval);
      await writeJsonArray(this.filePath, approvals);
    });
  }

  async getById(
    approvalId: string,
    tenantId: string
  ): Promise<ApprovalRecord | null> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      return (
        approvals.find(
          (approval) =>
            approval.approvalId === approvalId && approval.tenantId === tenantId
        ) ?? null
      );
    });
  }

  async update(approval: ApprovalRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const next = approvals.map((current) =>
        current.approvalId === approval.approvalId &&
        current.tenantId === approval.tenantId
          ? approval
          : current
      );
      await writeJsonArray(this.filePath, next);
    });
  }

  async resolvePending(approval: ApprovalRecord): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const index = approvals.findIndex(
        (current) =>
          current.approvalId === approval.approvalId &&
          current.tenantId === approval.tenantId
      );
      if (index < 0 || approvals[index].status !== "pending") return false;
      approvals[index] = approval;
      await writeJsonArray(this.filePath, approvals);
      return true;
    });
  }

  async listResumable(
    now: string,
    limit: number,
    maxAttempts: number
  ): Promise<ApprovalRecord[]> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      return approvals
        .filter(
          (approval) =>
            approval.status === "approved" &&
            (approval.resumeAttempts ?? 0) < maxAttempts &&
            (approval.resumeState === "ready" ||
              (approval.resumeState === "leased" &&
                Boolean(
                  approval.resumeLeaseUntil && approval.resumeLeaseUntil <= now
                )))
        )
        .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt))
        .slice(0, Math.max(0, limit));
    });
  }

  async claimResume(
    tenantId: string,
    approvalId: string,
    options: import("./approval-store.js").ApprovalResumeClaimOptions
  ): Promise<ApprovalRecord | null> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const index = approvals.findIndex(
        (approval) =>
          approval.tenantId === tenantId && approval.approvalId === approvalId
      );
      const current = approvals[index];
      if (
        !current ||
        current.status !== "approved" ||
        (current.resumeAttempts ?? 0) >= options.maxAttempts ||
        !(
          current.resumeState === "ready" ||
          (current.resumeState === "leased" &&
            Boolean(
              current.resumeLeaseUntil && current.resumeLeaseUntil <= options.now
            ))
        )
      ) {
        return null;
      }
      const claimed: ApprovalRecord = {
        ...current,
        resumeState: "leased",
        resumeOwner: options.owner,
        resumeLeaseUntil: options.leaseUntil,
        resumeAttempts: (current.resumeAttempts ?? 0) + 1,
        resumeError: undefined,
      };
      approvals[index] = claimed;
      await writeJsonArray(this.filePath, approvals);
      return claimed;
    });
  }

  async completeResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    _completedAt: string
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const index = approvals.findIndex(
        (approval) =>
          approval.tenantId === tenantId && approval.approvalId === approvalId
      );
      const current = approvals[index];
      if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
        return false;
      }
      approvals[index] = {
        ...current,
        resumeState: "completed",
        resumeOwner: undefined,
        resumeLeaseUntil: undefined,
        resumeError: undefined,
      };
      await writeJsonArray(this.filePath, approvals);
      return true;
    });
  }

  async renewResumeLease(
    tenantId: string,
    approvalId: string,
    owner: string,
    leaseUntil: string
  ): Promise<boolean> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const index = approvals.findIndex(
        (approval) =>
          approval.tenantId === tenantId && approval.approvalId === approvalId
      );
      const current = approvals[index];
      if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
        return false;
      }
      approvals[index] = { ...current, resumeLeaseUntil: leaseUntil };
      await writeJsonArray(this.filePath, approvals);
      return true;
    });
  }

  async failResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    error: string,
    maxAttempts: number
  ): Promise<{ updated: boolean; terminal: boolean }> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const index = approvals.findIndex(
        (approval) =>
          approval.tenantId === tenantId && approval.approvalId === approvalId
      );
      const current = approvals[index];
      if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
        return { updated: false, terminal: false };
      }
      const terminal = (current.resumeAttempts ?? 0) >= maxAttempts;
      approvals[index] = {
        ...current,
        resumeState: terminal ? "failed" : "ready",
        resumeOwner: undefined,
        resumeLeaseUntil: undefined,
        resumeError: error,
      };
      await writeJsonArray(this.filePath, approvals);
      return { updated: true, terminal };
    });
  }

  async list(
    tenantId: string,
    options?: ListApprovalsOptions
  ): Promise<ApprovalListResult> {
    const page = Math.max(1, Number(options?.page) || 1);
    const pageSize = Math.min(Math.max(1, Number(options?.pageSize) || 10), 100);
    const sources = options?.sources?.length
      ? new Set(options.sources)
      : options?.source
        ? new Set([options.source])
        : null;
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const filtered = approvals
        .filter((approval) => {
          if (approval.tenantId !== tenantId) return false;
          if (sources && !sources.has(approval.source || "chat")) return false;
          if (options?.status && approval.status !== options.status) return false;
          if (options?.risk && approval.risk !== options.risk) return false;
          if (options?.taskId && approval.taskId !== options.taskId) return false;
          if (options?.taskRunId && approval.taskRunId !== options.taskRunId) {
            return false;
          }
          return true;
        })
        .sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : -1));
      const start = (page - 1) * pageSize;
      return {
        items: filtered.slice(start, start + pageSize),
        total: filtered.length,
        page,
        pageSize,
      };
    });
  }

  async listPendingBySession(
    sessionId: string,
    tenantId: string
  ): Promise<ApprovalRecord[]> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      return approvals.filter(
        (approval) =>
          approval.sessionId === sessionId &&
          approval.tenantId === tenantId &&
          approval.status === "pending"
      );
    });
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const approvals = await readJsonArray<ApprovalRecord>(this.filePath);
      const next = approvals.filter(
        (approval) =>
          !(approval.sessionId === sessionId && approval.tenantId === tenantId)
      );
      const removed = approvals.length - next.length;
      if (removed > 0) {
        await writeJsonArray(this.filePath, next);
      }
      return removed;
    });
  }
}

interface FileOperationRecordData {
  logs: OperationLogRecord[];
  traces: OperationTraceRecord[];
  externalCursors: Record<string, number>;
}

export class FileOperationRecordStore implements OperationRecordStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = resolveStoreFile(dataDir, "operation-records");
  }

  private async readData(): Promise<FileOperationRecordData> {
    const rows = await readJsonArray<FileOperationRecordData>(this.filePath);
    const data = rows[0];
    return {
      logs: Array.isArray(data?.logs) ? data.logs : [],
      traces: Array.isArray(data?.traces) ? data.traces : [],
      externalCursors: data?.externalCursors && typeof data.externalCursors === "object"
        ? data.externalCursors : {},
    };
  }

  private async writeData(data: FileOperationRecordData): Promise<void> {
    await writeJsonArray(this.filePath, [data]);
  }

  async createLog(log: OperationLogRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const index = data.logs.findIndex(
        (current) =>
          current.tenantId === log.tenantId && current.operationId === log.operationId
      );
      if (index >= 0) {
        data.logs[index] = log;
      } else {
        data.logs.push(log);
      }
      await this.writeData(data);
    });
  }

  async getLogByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord | null> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      return (
        data.logs.find((log) => log.tenantId === tenantId && log.runId === runId) ??
        null
      );
    });
  }

  async listLogsByRunId(
    tenantId: string,
    runId: string
  ): Promise<OperationLogRecord[]> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      return data.logs.filter(
        (log) => log.tenantId === tenantId && log.runId === runId
      );
    });
  }

  async getLogByApprovalId(
    tenantId: string,
    approvalId: string
  ): Promise<OperationLogRecord | null> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const trace = data.traces.find(
        (current) =>
          current.tenantId === tenantId && current.approvalId === approvalId
      );
      if (!trace) return null;
      return (
        data.logs.find(
          (log) =>
            log.tenantId === tenantId && log.operationId === trace.operationId
        ) ?? null
      );
    });
  }

  async getLogByToolCallId(
    tenantId: string,
    runId: string,
    toolCallId: string
  ): Promise<OperationLogRecord | null> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const trace = data.traces.find(
        (current) =>
          current.tenantId === tenantId &&
          current.runId === runId &&
          current.toolCallId === toolCallId
      );
      if (!trace) return null;
      return (
        data.logs.find(
          (log) =>
            log.tenantId === tenantId && log.operationId === trace.operationId
        ) ?? null
      );
    });
  }

  async updateLog(log: OperationLogRecord): Promise<void> {
    await this.createLog(log);
  }

  async appendTrace(trace: OperationTraceRecord): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const index = data.traces.findIndex(
        (current) =>
          current.tenantId === trace.tenantId && current.traceId === trace.traceId
      );
      if (index >= 0) {
        data.traces[index] = trace;
      } else {
        data.traces.push(trace);
      }
      await this.writeData(data);
    });
  }

  async getExternalAuditCursor(tenantId: string, enterpriseId: string): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      return Number(data.externalCursors[`${tenantId}:${enterpriseId}:rainskills_cli`] || 0);
    });
  }

  async importExternalAuditBatch(batch: ExternalAuditImportBatch): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const data = await this.readData();
      for (const log of batch.logs) {
        const index = data.logs.findIndex((item) =>
          item.tenantId === log.tenantId && item.operationId === log.operationId);
        if (index >= 0) data.logs[index] = log;
        else data.logs.push(log);
      }
      for (const trace of batch.traces) {
        const index = data.traces.findIndex((item) =>
          item.tenantId === trace.tenantId && item.traceId === trace.traceId);
        if (index >= 0) data.traces[index] = trace;
        else data.traces.push(trace);
      }
      const cursorKey = `${batch.tenantId}:${batch.enterpriseId}:${batch.source}`;
      data.externalCursors[cursorKey] = Math.max(
        Number(data.externalCursors[cursorKey] || 0),
        batch.nextCursor
      );
      await this.writeData(data);
    });
  }

  async listLogs(
    tenantId: string,
    options?: ListOperationLogsOptions
  ): Promise<OperationRecordListResult> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const { page, pageSize } = operationRecordStoreInternals.normalizePage(options);
      const tenantTraces = data.traces.filter((trace) => trace.tenantId === tenantId);
      const prefiltered = data.logs
        .filter(
          (log) =>
            log.tenantId === tenantId &&
            operationRecordStoreInternals.logMatches(log, options)
        );
      const allApprovalSummaries =
        operationRecordStoreInternals.computeOperationApprovalSummaries(
          prefiltered,
          tenantTraces
        );
      const matched = prefiltered
        .filter((log) =>
          operationRecordStoreInternals.logMatchesApprovalMode(
            log,
            allApprovalSummaries,
            options?.approvalMode
          )
        )
        .sort((a, b) =>
          a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
        );
      const start = (page - 1) * pageSize;
      const items = matched.slice(start, start + pageSize);
      return {
        items,
        total: matched.length,
        page,
        pageSize,
        stats: operationRecordStoreInternals.computeOperationRecordStats(
          matched,
          tenantTraces
        ),
        approvalSummaries:
          operationRecordStoreInternals.computeOperationApprovalSummaries(
            items,
            tenantTraces
          ),
      };
    });
  }

  async getDetail(
    tenantId: string,
    operationId: string
  ): Promise<OperationRecordDetail | null> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const log = data.logs.find(
        (item) => item.tenantId === tenantId && item.operationId === operationId
      );
      if (!log) return null;
      return {
        log,
        traces: data.traces
          .filter(
            (trace) =>
              trace.tenantId === tenantId && trace.operationId === operationId
          )
          .sort(operationRecordStoreInternals.traceSort),
      };
    });
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const data = await this.readData();
      const operationIds = new Set(
        data.logs
          .filter((log) => log.sessionId === sessionId && log.tenantId === tenantId)
          .map((log) => log.operationId)
      );
      const nextLogs = data.logs.filter(
        (log) => !(log.sessionId === sessionId && log.tenantId === tenantId)
      );
      const nextTraces = data.traces.filter(
        (trace) => !(trace.tenantId === tenantId && operationIds.has(trace.operationId))
      );
      const removed =
        data.logs.length - nextLogs.length + data.traces.length - nextTraces.length;
      if (removed > 0) {
        await this.writeData({ logs: nextLogs, traces: nextTraces, externalCursors: data.externalCursors });
      }
      return removed;
    });
  }
}
