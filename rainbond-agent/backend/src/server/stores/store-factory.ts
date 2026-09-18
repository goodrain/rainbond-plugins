/**
 * Store factory + double-write wrapper (design §7 step 3).
 *
 * Modes:
 *   memory      - in-memory only (default for tests)
 *   file        - file-backed only (today's production)
 *   file+mysql  - WRITES to both, READS from file (the migration window)
 *   mysql       - mysql only (target after step 4 read-cutover)
 *
 * Double-write semantics:
 *   - Mutations execute on the primary first; the shadow write fires
 *     asynchronously and any failure is logged and swallowed so the
 *     migration glitch surface stays invisible to the live request path.
 *   - Reads ALWAYS go to primary. Step 4 will flip the read source.
 *
 * TODO(P0-2 step 4): add divergence-detection sweeper here. The brief
 * marked it speculative for this step; the wrapper exposes both
 * primary and shadow stores via accessors so a monitor can poll a
 * sample and compare.
 */

import { createInMemoryApprovalStore, type ApprovalStore } from "./approval-store.js";
import {
  createInMemoryApprovalPolicyStore,
  type ApprovalPolicyStore,
} from "./approval-policy-store.js";
import { createInMemoryEventStore, type EventStore, type EventRecord } from "./event-store.js";
import { createInMemoryRunStore, type RunStore, type RunRecord, type RunRecordStatus } from "./run-store.js";
import { createInMemorySessionStore, type SessionStore, type SessionRecord, type ListByUserOptions, type SessionScope } from "./session-store.js";
import {
  createInMemoryOperationRecordStore,
  type OperationRecordStore,
} from "./operation-record-store.js";
import {
  createInMemoryKubeCredentialStore,
  type KubeCredentialStore,
} from "./kube-credential-store.js";
import {
  createInMemoryScheduledTaskStore,
  type ScheduledTaskStore,
} from "./scheduled-task-store.js";
import {
  createInMemoryFeishuStore,
  type FeishuStore,
} from "./feishu-store.js";
import {
  createInMemoryFeishuRuntimeConfigStore,
  type FeishuRuntimeConfigStore,
} from "./feishu-runtime-config-store.js";
import {
  FileApprovalStore,
  FileEventStore,
  FileOperationRecordStore,
  FileRunStore,
  FileSessionStore,
} from "./file-stores.js";
import { getMysqlClient, type MysqlClient } from "../db/mysql-client.js";
import { MysqlSessionStore } from "../db/stores/mysql-session-store.js";
import { MysqlRunStore } from "../db/stores/mysql-run-store.js";
import { MysqlApprovalStore } from "../db/stores/mysql-approval-store.js";
import { MysqlApprovalPolicyStore } from "../db/stores/mysql-approval-policy-store.js";
import { MysqlEventStore } from "../db/stores/mysql-event-store.js";
import { MysqlOperationRecordStore } from "../db/stores/mysql-operation-record-store.js";
import { MysqlKubeCredentialStore } from "../db/stores/mysql-kube-credential-store.js";
import { MysqlScheduledTaskStore } from "../db/stores/mysql-scheduled-task-store.js";
import { MysqlFeishuStore } from "../db/stores/mysql-feishu-store.js";
import { MysqlFeishuRuntimeConfigStore } from "../db/stores/mysql-feishu-runtime-config-store.js";
import {
  MysqlTransactionRunner,
  NoopTransactionRunner,
  type TransactionRunner,
} from "../db/transaction-runner.js";

export type StoreMode = "memory" | "file" | "file+mysql" | "mysql";

export interface CreateStoresOptions {
  mode: StoreMode;
  dataDir?: string;
  /** Optional explicit MysqlClient (mostly for tests). */
  mysqlClient?: MysqlClient;
  /** Optional logger used by the double-write wrapper for shadow errors. */
  logger?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface CreatedStores {
  sessionStore: SessionStore;
  runStore: RunStore;
  approvalStore: ApprovalStore;
  approvalPolicyStore: ApprovalPolicyStore;
  eventStore: EventStore;
  operationRecordStore: OperationRecordStore;
  kubeCredentialStore: KubeCredentialStore;
  scheduledTaskStore: ScheduledTaskStore;
  feishuStore: FeishuStore;
  feishuRuntimeConfigStore: FeishuRuntimeConfigStore;
  txRunner: TransactionRunner;
  /** Cleanup hooks (e.g. close mysql pool) for graceful shutdown. */
  cleanup: Array<() => Promise<void> | void>;
}

function defaultLogger(message: string, meta?: Record<string, unknown>): void {
  if (meta) {
    console.error(message, meta);
  } else {
    console.error(message);
  }
}

// ---------- Double-write wrappers ----------

/**
 * Generic shadow-write helper: kicks off the shadow op and logs on failure.
 * Runs inline (microtask) to avoid the surprising "shadow lags request
 * lifecycle" trap when tests await the primary call.
 */
function runShadow(
  op: string,
  shadowFn: () => Promise<unknown>,
  log: (message: string, meta?: Record<string, unknown>) => void
): Promise<void> {
  return shadowFn().then(
    () => undefined,
    (err) => {
      log(`[double-write] shadow op '${op}' failed`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  );
}

export class DoubleWriteSessionStore implements SessionStore {
  constructor(
    private readonly primary: SessionStore,
    private readonly shadow: SessionStore,
    private readonly log: (message: string, meta?: Record<string, unknown>) => void
  ) {}

  async create(session: SessionRecord): Promise<void> {
    await this.primary.create(session);
    await runShadow("session.create", () => this.shadow.create(session), this.log);
  }

  async getById(sessionId: string, tenantId: string): Promise<SessionRecord | null> {
    return this.primary.getById(sessionId, tenantId);
  }

  async getByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord | null> {
    return this.primary.getByUserScope(tenantId, userId, scope);
  }

  async update(session: SessionRecord): Promise<void> {
    await this.primary.update(session);
    await runShadow("session.update", () => this.shadow.update(session), this.log);
  }

  async updateWithVersion(
    sessionId: string,
    tenantId: string,
    expectedUpdatedAt: string,
    patch: Partial<SessionRecord>
  ): Promise<boolean> {
    const result = await this.primary.updateWithVersion(
      sessionId,
      tenantId,
      expectedUpdatedAt,
      patch
    );
    // Mirror the call regardless of result; if primary lost the version
    // race the shadow likely will too (or already did) — both no-op.
    await runShadow(
      "session.updateWithVersion",
      () =>
        this.shadow.updateWithVersion(sessionId, tenantId, expectedUpdatedAt, patch),
      this.log
    );
    return result;
  }

  async listByUser(
    tenantId: string,
    userId: string,
    options?: ListByUserOptions
  ): Promise<SessionRecord[]> {
    return this.primary.listByUser(tenantId, userId, options);
  }

  async delete(sessionId: string, tenantId: string, userId: string): Promise<boolean> {
    const result = await this.primary.delete(sessionId, tenantId, userId);
    await runShadow(
      "session.delete",
      () => this.shadow.delete(sessionId, tenantId, userId),
      this.log
    );
    return result;
  }

  async markCleared(sessionId: string, tenantId: string): Promise<boolean> {
    const result = await this.primary.markCleared(sessionId, tenantId);
    await runShadow(
      "session.markCleared",
      () => this.shadow.markCleared(sessionId, tenantId),
      this.log
    );
    return result;
  }

  async hardDelete(sessionId: string, tenantId: string): Promise<boolean> {
    const result = await this.primary.hardDelete(sessionId, tenantId);
    await runShadow(
      "session.hardDelete",
      () => this.shadow.hardDelete(sessionId, tenantId),
      this.log
    );
    return result;
  }

  async findStaleCleared(options: { olderThanMs: number }): Promise<SessionRecord[]> {
    return this.primary.findStaleCleared(options);
  }

  async findClearedByUser(
    tenantId: string,
    userId: string
  ): Promise<SessionRecord[]> {
    return this.primary.findClearedByUser(tenantId, userId);
  }

  async findClearedByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord[]> {
    return this.primary.findClearedByUserScope(tenantId, userId, scope);
  }

  async findIdle(options: {
    olderThanMs: number;
    limit?: number;
  }): Promise<SessionRecord[]> {
    return this.primary.findIdle(options);
  }
}

class DoubleWriteRunStore implements RunStore {
  constructor(
    private readonly primary: RunStore,
    private readonly shadow: RunStore,
    private readonly log: (message: string, meta?: Record<string, unknown>) => void
  ) {}

  async create(run: RunRecord): Promise<void> {
    await this.primary.create(run);
    await runShadow("run.create", () => this.shadow.create(run), this.log);
  }

  async createIfAbsent(run: RunRecord): Promise<boolean> {
    const created = await this.primary.createIfAbsent(run);
    if (created) {
      await runShadow(
        "run.createIfAbsent",
        () => this.shadow.createIfAbsent(run),
        this.log
      );
    }
    return created;
  }

  async getById(runId: string, tenantId: string): Promise<RunRecord | null> {
    return this.primary.getById(runId, tenantId);
  }

  async update(run: RunRecord): Promise<void> {
    await this.primary.update(run);
    await runShadow("run.update", () => this.shadow.update(run), this.log);
  }

  async listBySession(sessionId: string, tenantId: string): Promise<RunRecord[]> {
    return this.primary.listBySession(sessionId, tenantId);
  }

  async setCancelRequested(
    runId: string,
    tenantId: string,
    value: boolean
  ): Promise<boolean> {
    const result = await this.primary.setCancelRequested(runId, tenantId, value);
    await runShadow(
      "run.setCancelRequested",
      () => this.shadow.setCancelRequested(runId, tenantId, value),
      this.log
    );
    return result;
  }

  async getCancelRequested(runId: string, tenantId: string): Promise<boolean> {
    return this.primary.getCancelRequested(runId, tenantId);
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const result = await this.primary.deleteBySession(sessionId, tenantId);
    await runShadow(
      "run.deleteBySession",
      () => this.shadow.deleteBySession(sessionId, tenantId),
      this.log
    );
    return result;
  }

  async findStaleAbortRequested(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    return this.primary.findStaleAbortRequested(options);
  }

  async findByStatusOlderThan(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    return this.primary.findByStatusOlderThan(options);
  }
}

class DoubleWriteApprovalStore implements ApprovalStore {
  constructor(
    private readonly primary: ApprovalStore,
    private readonly shadow: ApprovalStore,
    private readonly log: (message: string, meta?: Record<string, unknown>) => void
  ) {}

  async create(approval: Parameters<ApprovalStore["create"]>[0]): Promise<void> {
    await this.primary.create(approval);
    await runShadow("approval.create", () => this.shadow.create(approval), this.log);
  }

  async getById(approvalId: string, tenantId: string) {
    return this.primary.getById(approvalId, tenantId);
  }

  async update(approval: Parameters<ApprovalStore["update"]>[0]): Promise<void> {
    await this.primary.update(approval);
    await runShadow("approval.update", () => this.shadow.update(approval), this.log);
  }

  async resolvePending(
    approval: Parameters<ApprovalStore["resolvePending"]>[0]
  ): Promise<boolean> {
    const resolved = await this.primary.resolvePending(approval);
    if (resolved) {
      await runShadow(
        "approval.resolvePending",
        () => this.shadow.resolvePending(approval),
        this.log
      );
    }
    return resolved;
  }

  async listResumable(now: string, limit: number, maxAttempts: number) {
    return this.primary.listResumable(now, limit, maxAttempts);
  }

  async claimResume(
    tenantId: string,
    approvalId: string,
    options: Parameters<ApprovalStore["claimResume"]>[2]
  ) {
    const claimed = await this.primary.claimResume(
      tenantId,
      approvalId,
      options
    );
    if (claimed) {
      await runShadow(
        "approval.claimResume",
        () => this.shadow.update(claimed),
        this.log
      );
    }
    return claimed;
  }

  async completeResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    completedAt: string
  ): Promise<boolean> {
    const completed = await this.primary.completeResume(
      tenantId,
      approvalId,
      owner,
      completedAt
    );
    if (completed) {
      const current = await this.primary.getById(approvalId, tenantId);
      if (current) {
        await runShadow(
          "approval.completeResume",
          () => this.shadow.update(current),
          this.log
        );
      }
    }
    return completed;
  }

  async renewResumeLease(
    tenantId: string,
    approvalId: string,
    owner: string,
    leaseUntil: string
  ): Promise<boolean> {
    const renewed = await this.primary.renewResumeLease(
      tenantId,
      approvalId,
      owner,
      leaseUntil
    );
    if (renewed) {
      const current = await this.primary.getById(approvalId, tenantId);
      if (current) {
        await runShadow(
          "approval.renewResumeLease",
          () => this.shadow.update(current),
          this.log
        );
      }
    }
    return renewed;
  }

  async failResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    error: string,
    maxAttempts: number
  ) {
    const result = await this.primary.failResume(
      tenantId,
      approvalId,
      owner,
      error,
      maxAttempts
    );
    if (result.updated) {
      const current = await this.primary.getById(approvalId, tenantId);
      if (current) {
        await runShadow(
          "approval.failResume",
          () => this.shadow.update(current),
          this.log
        );
      }
    }
    return result;
  }

  async list(
    tenantId: string,
    options?: Parameters<ApprovalStore["list"]>[1]
  ) {
    return this.primary.list(tenantId, options);
  }

  async listPendingBySession(sessionId: string, tenantId: string) {
    return this.primary.listPendingBySession(sessionId, tenantId);
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const result = await this.primary.deleteBySession(sessionId, tenantId);
    await runShadow(
      "approval.deleteBySession",
      () => this.shadow.deleteBySession(sessionId, tenantId),
      this.log
    );
    return result;
  }
}

class DoubleWriteEventStore implements EventStore {
  constructor(
    private readonly primary: EventStore,
    private readonly shadow: EventStore,
    private readonly log: (message: string, meta?: Record<string, unknown>) => void
  ) {}

  async append(event: EventRecord): Promise<void> {
    await this.primary.append(event);
    await runShadow("event.append", () => this.shadow.append(event), this.log);
  }

  async listByRun(
    runId: string,
    tenantId: string,
    options?: { afterSequence?: number; limit?: number; order?: "asc" | "desc" }
  ): Promise<EventRecord[]> {
    return this.primary.listByRun(runId, tenantId, options);
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const result = await this.primary.deleteBySession(sessionId, tenantId);
    await runShadow(
      "event.deleteBySession",
      () => this.shadow.deleteBySession(sessionId, tenantId),
      this.log
    );
    return result;
  }

  async reserveSequences(
    runId: string,
    tenantId: string,
    count: number
  ): Promise<{ start: number; end: number }> {
    const result = await this.primary.reserveSequences(runId, tenantId, count);
    await runShadow(
      "event.reserveSequences",
      () => this.shadow.reserveSequences(runId, tenantId, count),
      this.log
    );
    return result;
  }
}

class DoubleWriteOperationRecordStore implements OperationRecordStore {
  constructor(
    private readonly primary: OperationRecordStore,
    private readonly shadow: OperationRecordStore,
    private readonly log: (message: string, meta?: Record<string, unknown>) => void
  ) {}

  async createLog(log: Parameters<OperationRecordStore["createLog"]>[0]): Promise<void> {
    await this.primary.createLog(log);
    await runShadow("operationRecord.createLog", () => this.shadow.createLog(log), this.log);
  }

  async getLogByRunId(tenantId: string, runId: string) {
    return this.primary.getLogByRunId(tenantId, runId);
  }

  async listLogsByRunId(tenantId: string, runId: string) {
    return this.primary.listLogsByRunId(tenantId, runId);
  }

  async getLogByApprovalId(tenantId: string, approvalId: string) {
    return this.primary.getLogByApprovalId(tenantId, approvalId);
  }

  async getLogByToolCallId(
    tenantId: string,
    runId: string,
    toolCallId: string
  ) {
    return this.primary.getLogByToolCallId(tenantId, runId, toolCallId);
  }

  async updateLog(log: Parameters<OperationRecordStore["updateLog"]>[0]): Promise<void> {
    await this.primary.updateLog(log);
    await runShadow("operationRecord.updateLog", () => this.shadow.updateLog(log), this.log);
  }

  async appendTrace(trace: Parameters<OperationRecordStore["appendTrace"]>[0]): Promise<void> {
    await this.primary.appendTrace(trace);
    await runShadow("operationRecord.appendTrace", () => this.shadow.appendTrace(trace), this.log);
  }

  async getExternalAuditCursor(tenantId: string, enterpriseId: string): Promise<number> {
    return this.primary.getExternalAuditCursor(tenantId, enterpriseId);
  }

  async importExternalAuditBatch(
    batch: Parameters<OperationRecordStore["importExternalAuditBatch"]>[0]
  ): Promise<void> {
    await this.primary.importExternalAuditBatch(batch);
    await runShadow(
      "operationRecord.importExternalAuditBatch",
      () => this.shadow.importExternalAuditBatch(batch),
      this.log
    );
  }

  async listLogs(
    tenantId: string,
    options?: Parameters<OperationRecordStore["listLogs"]>[1]
  ) {
    return this.primary.listLogs(tenantId, options);
  }

  async getDetail(tenantId: string, operationId: string) {
    return this.primary.getDetail(tenantId, operationId);
  }

  async deleteBySession(sessionId: string, tenantId: string): Promise<number> {
    const result = await this.primary.deleteBySession(sessionId, tenantId);
    await runShadow(
      "operationRecord.deleteBySession",
      () => this.shadow.deleteBySession(sessionId, tenantId),
      this.log
    );
    return result;
  }
}

// ---------- factory ----------

function createMemoryStores(): Omit<CreatedStores, "txRunner" | "cleanup"> {
  return {
    sessionStore: createInMemorySessionStore(),
    runStore: createInMemoryRunStore(),
    approvalStore: createInMemoryApprovalStore(),
    approvalPolicyStore: createInMemoryApprovalPolicyStore(),
    eventStore: createInMemoryEventStore(),
    operationRecordStore: createInMemoryOperationRecordStore(),
    kubeCredentialStore: createInMemoryKubeCredentialStore(),
    scheduledTaskStore: createInMemoryScheduledTaskStore(),
    feishuStore: createInMemoryFeishuStore(),
    feishuRuntimeConfigStore: createInMemoryFeishuRuntimeConfigStore(),
  };
}

function createFileStores(
  dataDir: string
): Omit<CreatedStores, "txRunner" | "cleanup"> {
  return {
    sessionStore: new FileSessionStore(dataDir),
    runStore: new FileRunStore(dataDir),
    approvalStore: new FileApprovalStore(dataDir),
    approvalPolicyStore: createInMemoryApprovalPolicyStore(),
    eventStore: new FileEventStore(dataDir),
    operationRecordStore: new FileOperationRecordStore(dataDir),
    kubeCredentialStore: createInMemoryKubeCredentialStore(),
    scheduledTaskStore: createInMemoryScheduledTaskStore(),
    feishuStore: createInMemoryFeishuStore(),
    feishuRuntimeConfigStore: createInMemoryFeishuRuntimeConfigStore(),
  };
}

function createMysqlStores(
  client: MysqlClient
): Omit<CreatedStores, "txRunner" | "cleanup"> {
  return {
    sessionStore: new MysqlSessionStore(client.db),
    runStore: new MysqlRunStore(client.db),
    approvalStore: new MysqlApprovalStore(client.db),
    approvalPolicyStore: new MysqlApprovalPolicyStore(client.db),
    eventStore: new MysqlEventStore(client.db),
    operationRecordStore: new MysqlOperationRecordStore(client.db),
    kubeCredentialStore: new MysqlKubeCredentialStore(client.db),
    scheduledTaskStore: new MysqlScheduledTaskStore(client.db),
    feishuStore: new MysqlFeishuStore(client.db),
    feishuRuntimeConfigStore: new MysqlFeishuRuntimeConfigStore(client.db),
  };
}

export function createStores(options: CreateStoresOptions): CreatedStores {
  const log = options.logger ?? defaultLogger;
  const cleanup: Array<() => Promise<void> | void> = [];

  if (options.mode === "memory") {
    const stores = createMemoryStores();
    return {
      ...stores,
      txRunner: new NoopTransactionRunner(toTxStores(stores)),
      cleanup,
    };
  }

  if (options.mode === "file") {
    if (!options.dataDir) {
      throw new Error("createStores: dataDir is required for mode=file");
    }
    const stores = createFileStores(options.dataDir);
    return {
      ...stores,
      txRunner: new NoopTransactionRunner(toTxStores(stores)),
      cleanup,
    };
  }

  if (options.mode === "mysql") {
    const client = options.mysqlClient ?? getMysqlClient();
    if (!options.mysqlClient) {
      cleanup.push(() => client.destroy());
    }
    const stores = createMysqlStores(client);
    return {
      ...stores,
      txRunner: new MysqlTransactionRunner(client.db),
      cleanup,
    };
  }

  if (options.mode === "file+mysql") {
    if (!options.dataDir) {
      throw new Error("createStores: dataDir is required for mode=file+mysql");
    }
    const file = createFileStores(options.dataDir);
    const client = options.mysqlClient ?? getMysqlClient();
    if (!options.mysqlClient) {
      cleanup.push(() => client.destroy());
    }
    const mysql = createMysqlStores(client);
    const wrapped: Omit<CreatedStores, "txRunner" | "cleanup"> = {
      sessionStore: new DoubleWriteSessionStore(file.sessionStore, mysql.sessionStore, log),
      runStore: new DoubleWriteRunStore(file.runStore, mysql.runStore, log),
      approvalStore: new DoubleWriteApprovalStore(
        file.approvalStore,
        mysql.approvalStore,
        log
      ),
      approvalPolicyStore: mysql.approvalPolicyStore,
      eventStore: new DoubleWriteEventStore(file.eventStore, mysql.eventStore, log),
      operationRecordStore: new DoubleWriteOperationRecordStore(
        file.operationRecordStore,
        mysql.operationRecordStore,
        log
      ),
      kubeCredentialStore: mysql.kubeCredentialStore,
      scheduledTaskStore: mysql.scheduledTaskStore,
      // Feishu Inbox/Outbox need leases and uniqueness guarantees, so the
      // migration mode uses MySQL directly rather than a non-durable file shim.
      feishuStore: mysql.feishuStore,
      feishuRuntimeConfigStore: mysql.feishuRuntimeConfigStore,
    };
    return {
      ...wrapped,
      // File remains the read source in migration mode. A mysql-only
      // transaction would resolve approvals in the shadow while the file
      // primary stayed pending, so use the wrapped stores for consistency.
      // Cross-store atomicity is intentionally unavailable in this mode.
      txRunner: new NoopTransactionRunner(toTxStores(wrapped)),
      cleanup,
    };
  }

  // Exhaustive guard.
  const _exhaustive: never = options.mode;
  throw new Error(`createStores: unknown mode ${String(_exhaustive)}`);
}

function toTxStores(stores: Omit<CreatedStores, "txRunner" | "cleanup">) {
  return {
    session: stores.sessionStore,
    run: stores.runStore,
    approval: stores.approvalStore,
    approvalPolicy: stores.approvalPolicyStore,
    event: stores.eventStore,
  };
}
