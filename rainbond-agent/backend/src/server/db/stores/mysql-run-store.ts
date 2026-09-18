/**
 * MySQL implementation of RunStore (design §4.2, §5).
 *
 * `cancel_requested` is stored as TINYINT(1); we coerce to/from boolean at
 * the boundary. JSON columns: `execution_state` is a fully-typed serialized
 * RunExecutionState; we use the same defensive `decodeJson` shim as the
 * session store in case mysql2 returns a string under some configurations.
 */

import { z } from "zod";
import type { Kysely } from "kysely";
import type { Database } from "../schema.js";
import type {
  RunRecord,
  RunRecordStatus,
  RunStore,
} from "../../stores/run-store.js";
import type { SerializedRunExecutionState } from "../../runtime/run-execution-state.js";

function encodeJson(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function encodeDate(value: string | null | undefined): Date | null {
  return value == null ? null : new Date(value);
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

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
    return value;
  }
  return new Date().toISOString();
}

// Concurrent abort + executor truncate-on-abort can both target the same
// copilot_run row. When MySQL picks our statement as the deadlock victim
// (errno 1213 / ER_LOCK_DEADLOCK) the retry succeeds almost immediately.
// Keep this narrow: only retry on the two transient lock errors, cap to
// 2 retries, no backoff — these unwind in milliseconds.
function isTransientLockError(err: unknown): boolean {
  const code = (err as { code?: string; errno?: number } | null)?.code;
  const errno = (err as { code?: string; errno?: number } | null)?.errno;
  return (
    code === "ER_LOCK_DEADLOCK" ||
    code === "ER_LOCK_WAIT_TIMEOUT" ||
    errno === 1213 ||
    errno === 1205
  );
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    (err as { code?: string; errno?: number } | null)?.code ===
      "ER_DUP_ENTRY" ||
    (err as { code?: string; errno?: number } | null)?.errno === 1062
  );
}

async function withDeadlockRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientLockError(err)) throw err;
    }
  }
  throw lastErr;
}

function toIsoOrUndef(value: unknown): string | undefined {
  if (value == null) return undefined;
  return toIso(value);
}

const RunRowSchema = z.object({
  tenant_id: z.string(),
  run_id: z.string(),
  session_id: z.string(),
  message_text: z.string().nullable().optional(),
  execution_state: z.unknown().nullable().optional(),
  status: z.enum([
    "pending",
    "running",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
  ]),
  cancel_requested: z.number(),
  error_message: z.string().nullable().optional(),
  started_at: z.unknown(),
  finished_at: z.unknown().nullable().optional(),
});

type RunRow = z.infer<typeof RunRowSchema>;

function rowToRecord(raw: unknown): RunRecord {
  const row = RunRowSchema.parse(raw) as RunRow;
  return {
    runId: row.run_id,
    tenantId: row.tenant_id,
    sessionId: row.session_id,
    messageText: row.message_text ?? "",
    executionState:
      decodeJson<SerializedRunExecutionState>(row.execution_state) ?? undefined,
    status: row.status as RunRecordStatus,
    cancelRequested: Number(row.cancel_requested) === 1,
    errorMessage: row.error_message ?? undefined,
    startedAt: toIso(row.started_at),
    finishedAt: toIsoOrUndef(row.finished_at),
  };
}

function recordToInsertValues(run: RunRecord) {
  return {
    tenant_id: run.tenantId,
    run_id: run.runId,
    session_id: run.sessionId,
    message_text: run.messageText ?? null,
    execution_state: encodeJson(run.executionState) as never,
    status: run.status,
    cancel_requested: run.cancelRequested ? 1 : 0,
    error_message: run.errorMessage ?? null,
    started_at: encodeDate(run.startedAt) as Date,
    finished_at: encodeDate(run.finishedAt),
  };
}

export class MysqlRunStore implements RunStore {
  constructor(private readonly db: Kysely<Database>) {}

  async create(run: RunRecord): Promise<void> {
    await this.db
      .insertInto("copilot_run")
      .values(recordToInsertValues(run))
      .execute();
  }

  async createIfAbsent(run: RunRecord): Promise<boolean> {
    try {
      await this.db
        .insertInto("copilot_run")
        .values(recordToInsertValues(run))
        .execute();
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }

  async getById(runId: string, tenantId: string): Promise<RunRecord | null> {
    const row = await this.db
      .selectFrom("copilot_run")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async update(run: RunRecord): Promise<void> {
    const v = recordToInsertValues(run);
    await this.db
      .updateTable("copilot_run")
      .set({
        session_id: v.session_id,
        message_text: v.message_text,
        execution_state: v.execution_state,
        status: v.status,
        cancel_requested: v.cancel_requested,
        error_message: v.error_message,
        started_at: v.started_at,
        finished_at: v.finished_at,
      })
      .where("tenant_id", "=", run.tenantId)
      .where("run_id", "=", run.runId)
      .execute();
  }

  async listBySession(
    sessionId: string,
    tenantId: string
  ): Promise<RunRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_run")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .orderBy("started_at", "asc")
      .execute();
    return rows.map(rowToRecord);
  }

  async setCancelRequested(
    runId: string,
    tenantId: string,
    value: boolean
  ): Promise<boolean> {
    return withDeadlockRetry(async () => {
      const result = await this.db
        .updateTable("copilot_run")
        .set({ cancel_requested: value ? 1 : 0 })
        .where("tenant_id", "=", tenantId)
        .where("run_id", "=", runId)
        .executeTakeFirst();
      return Number(result.numUpdatedRows ?? 0) > 0;
    });
  }

  async getCancelRequested(
    runId: string,
    tenantId: string
  ): Promise<boolean> {
    const row = await this.db
      .selectFrom("copilot_run")
      .select("cancel_requested")
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId)
      .executeTakeFirst();
    if (!row) return false;
    return Number(row.cancel_requested) === 1;
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    const result = await this.db
      .deleteFrom("copilot_run")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }

  async findStaleAbortRequested(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    if (options.statusIn.length === 0) return [];
    const cutoff = new Date(Date.now() - options.olderThanMs);
    const rows = await this.db
      .selectFrom("copilot_run")
      .selectAll()
      .where("cancel_requested", "=", 1)
      .where("status", "in", options.statusIn)
      .where("started_at", "<=", cutoff)
      .execute();
    return rows.map(rowToRecord);
  }

  async findByStatusOlderThan(options: {
    olderThanMs: number;
    statusIn: RunRecordStatus[];
  }): Promise<RunRecord[]> {
    if (options.statusIn.length === 0) return [];
    const cutoff = new Date(Date.now() - options.olderThanMs);
    const rows = await this.db
      .selectFrom("copilot_run")
      .selectAll()
      .where("status", "in", options.statusIn)
      .where("started_at", "<=", cutoff)
      .execute();
    return rows.map(rowToRecord);
  }
}
