/**
 * MySQL implementation of SessionStore (design §3 decision 1, §4.1, §5.1).
 *
 * Hard rules enforced here:
 *  - Every read filters `cleared_at IS NULL` (P0-3 v3 invariant).
 *  - JSON columns: mysql2 returns parsed objects (not strings) when the column
 *    type is JSON. We defensively support both — if a row payload comes back
 *    as string we JSON.parse it. See `decodeJson` below.
 *  - Row shape is validated with zod at the SELECT boundary (decision 1).
 *  - UNIQUE(tenant_id, user_id) violations on `create()` surface as a
 *    `unique_constraint_violation` domain error so the controller layer can
 *    translate to its existing 409 path. We do NOT translate to "return
 *    existing" here — design decision 14 says clear-then-create is the
 *    contract.
 */

import { z } from "zod";
import type { Kysely } from "kysely";
import type { Database } from "../schema.js";
import {
  SessionUniqueConstraintViolation,
  normalizeSessionRecord,
  normalizeSessionScope,
  type ListByUserOptions,
  type SessionRecord,
  type SessionScope,
  type SessionStore,
} from "../../stores/session-store.js";

// Re-exported so existing imports from this module (mysql-session-store
// tests, etc.) keep working. The canonical home is session-store.ts so
// service code can catch the violation without importing a backend.
export { SessionUniqueConstraintViolation };

function isMysqlDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: string }).code;
  const errno = (err as { errno?: number }).errno;
  return code === "ER_DUP_ENTRY" || errno === 1062;
}

// ---------- helpers ----------

/**
 * mysql2's `JSON` column behavior: when the connection has the default
 * `typeCast` it returns JSON columns as parsed objects. Some configurations
 * (older drivers, certain proxies) hand back the raw string. We accept both.
 */
// mysql2 does NOT auto-stringify objects when binding parameters; passing a
// raw JS object to a JSON column results in MySQL rejecting "[object Object]"
// with "Invalid JSON text". Always stringify before bind.
function encodeJson(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

// MySQL DATETIME(3) rejects ISO 8601 with 'T'/'Z' suffix (e.g.
// "2026-05-08T06:35:45.472Z"). Convert to Date so mysql2 can format it.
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

function toIsoOrNull(value: unknown): string | null {
  if (value == null) return null;
  return toIso(value);
}

// Lenient row schema — MySQL types are validated by Kysely already; this
// catches NULL where we expect non-null and obvious shape regressions.
const SessionRowSchema = z.object({
  tenant_id: z.string(),
  session_id: z.string(),
  user_id: z.string(),
  channel: z.enum(["web", "feishu"]),
  conversation_key: z.string().min(1).max(191),
  username: z.string().nullable().optional(),
  source_system: z.string().nullable().optional(),
  auth_mode: z.string().nullable().optional(),
  team_name: z.string().nullable().optional(),
  context: z.unknown().nullable().optional(),
  context_signature: z.string().nullable().optional(),
  last_verified_scope_signature: z.string().nullable().optional(),
  verified_scope: z.unknown().nullable().optional(),
  prior_turn_messages: z.unknown().nullable().optional(),
  prior_turn_messages_raw: z.unknown().nullable().optional(),
  prior_turn_chars: z.number(),
  prior_turn_token_estimate: z.number().nullable().optional(),
  compaction_state: z.enum(["none", "compacted"]),
  compaction_count: z.number(),
  pending_llm_continuation: z.unknown().nullable().optional(),
  pending_workflow_action: z.unknown().nullable().optional(),
  pending_workflow_continuation: z.unknown().nullable().optional(),
  latest_run_id: z.string().nullable().optional(),
  cleared_at: z.unknown().nullable().optional(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
});

type SessionRow = z.infer<typeof SessionRowSchema>;

function rowToRecord(raw: unknown): SessionRecord {
  const row = SessionRowSchema.parse(raw) as SessionRow;
  const record: SessionRecord = {
    sessionId: row.session_id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    channel: row.channel,
    conversationKey: row.conversation_key,
    username: row.username ?? undefined,
    sourceSystem: row.source_system ?? "",
    authMode: (row.auth_mode as SessionRecord["authMode"]) ?? undefined,
    teamName: row.team_name ?? undefined,
    context: decodeJson<Record<string, unknown>>(row.context) ?? undefined,
    contextSignature: row.context_signature ?? undefined,
    lastVerifiedScopeSignature: row.last_verified_scope_signature ?? undefined,
    verifiedScope:
      decodeJson<SessionRecord["verifiedScope"]>(row.verified_scope) ?? undefined,
    priorTurnMessages:
      decodeJson<SessionRecord["priorTurnMessages"]>(row.prior_turn_messages) ??
      undefined,
    priorTurnMessagesRaw:
      decodeJson<SessionRecord["priorTurnMessagesRaw"]>(
        row.prior_turn_messages_raw
      ) ?? null,
    priorTurnChars: row.prior_turn_chars,
    priorTurnTokenEstimate: row.prior_turn_token_estimate ?? null,
    compactionState: row.compaction_state,
    compactionCount: row.compaction_count,
    pendingLlmContinuation:
      decodeJson<SessionRecord["pendingLlmContinuation"]>(
        row.pending_llm_continuation
      ) ?? undefined,
    pendingWorkflowAction:
      decodeJson<SessionRecord["pendingWorkflowAction"]>(
        row.pending_workflow_action
      ) ?? undefined,
    pendingWorkflowContinuation:
      decodeJson<SessionRecord["pendingWorkflowContinuation"]>(
        row.pending_workflow_continuation
      ) ?? undefined,
    latestRunId: row.latest_run_id ?? undefined,
    status: "active",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    clearedAt: toIsoOrNull(row.cleared_at),
  };
  return normalizeSessionRecord(record);
}

function recordToInsertValues(session: SessionRecord) {
  // Kysely's column types accept Date | string for DATETIME(3) columns; we
  // pass through the ISO strings the in-memory record carries.
  const scope = normalizeSessionScope(session);
  return {
    tenant_id: session.tenantId,
    session_id: session.sessionId,
    user_id: session.userId,
    channel: scope.channel,
    conversation_key: scope.conversationKey,
    username: session.username ?? null,
    source_system: session.sourceSystem ?? null,
    auth_mode: session.authMode ?? null,
    team_name: session.teamName ?? null,
    context: encodeJson(session.context) as never,
    context_signature: session.contextSignature ?? null,
    last_verified_scope_signature: session.lastVerifiedScopeSignature ?? null,
    verified_scope: encodeJson(session.verifiedScope) as never,
    prior_turn_messages: encodeJson(session.priorTurnMessages) as never,
    prior_turn_messages_raw: encodeJson(session.priorTurnMessagesRaw) as never,
    prior_turn_chars: session.priorTurnChars,
    prior_turn_token_estimate: session.priorTurnTokenEstimate ?? null,
    compaction_state: session.compactionState,
    compaction_count: session.compactionCount,
    pending_llm_continuation: encodeJson(session.pendingLlmContinuation) as never,
    pending_workflow_action: encodeJson(session.pendingWorkflowAction) as never,
    pending_workflow_continuation: encodeJson(
      session.pendingWorkflowContinuation
    ) as never,
    latest_run_id: session.latestRunId ?? null,
    cleared_at: encodeDate(session.clearedAt),
    created_at: encodeDate(session.createdAt) as Date,
    updated_at: encodeDate(session.updatedAt) as Date,
  };
}

// ---------- store ----------

export class MysqlSessionStore implements SessionStore {
  constructor(private readonly db: Kysely<Database>) {}

  async create(session: SessionRecord): Promise<void> {
    try {
      await this.db
        .insertInto("copilot_session")
        .values(recordToInsertValues(session))
        .execute();
    } catch (err) {
      if (isMysqlDuplicateKeyError(err)) {
        throw new SessionUniqueConstraintViolation(
          session.tenantId,
          session.userId,
          normalizeSessionScope(session)
        );
      }
      throw err;
    }
  }

  async getById(
    sessionId: string,
    tenantId: string
  ): Promise<SessionRecord | null> {
    const row = await this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("cleared_at", "is", null)
      .executeTakeFirst();
    if (!row) return null;
    return rowToRecord(row);
  }

  async getByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord | null> {
    const normalizedScope = normalizeSessionScope(scope);
    const row = await this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("channel", "=", normalizedScope.channel)
      .where("conversation_key", "=", normalizedScope.conversationKey)
      .where("cleared_at", "is", null)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async update(session: SessionRecord): Promise<void> {
    const v = recordToInsertValues(session);
    await this.db
      .updateTable("copilot_session")
      .set({
        username: v.username,
        source_system: v.source_system,
        auth_mode: v.auth_mode,
        team_name: v.team_name,
        context: v.context,
        context_signature: v.context_signature,
        last_verified_scope_signature: v.last_verified_scope_signature,
        verified_scope: v.verified_scope,
        prior_turn_messages: v.prior_turn_messages,
        prior_turn_messages_raw: v.prior_turn_messages_raw,
        prior_turn_chars: v.prior_turn_chars,
        prior_turn_token_estimate: v.prior_turn_token_estimate,
        compaction_state: v.compaction_state,
        compaction_count: v.compaction_count,
        pending_llm_continuation: v.pending_llm_continuation,
        pending_workflow_action: v.pending_workflow_action,
        pending_workflow_continuation: v.pending_workflow_continuation,
        latest_run_id: v.latest_run_id,
        cleared_at: v.cleared_at,
        updated_at: v.updated_at,
      })
      .where("tenant_id", "=", session.tenantId)
      .where("session_id", "=", session.sessionId)
      .execute();
  }

  async updateWithVersion(
    sessionId: string,
    tenantId: string,
    expectedUpdatedAt: string,
    patch: Partial<SessionRecord>
  ): Promise<boolean> {
    // Optimistic-lock: compare by exact `updated_at` value. A successful
    // write bumps `updated_at` to "now", which becomes the next baseline.
    const existing = await this.getById(sessionId, tenantId);
    if (!existing) return false;
    if (existing.updatedAt !== expectedUpdatedAt) return false;

    const merged = normalizeSessionRecord({
      ...existing,
      ...patch,
      sessionId,
      tenantId,
      updatedAt: new Date().toISOString(),
    });
    const v = recordToInsertValues(merged);
    const result = await this.db
      .updateTable("copilot_session")
      .set({
        username: v.username,
        source_system: v.source_system,
        auth_mode: v.auth_mode,
        team_name: v.team_name,
        context: v.context,
        context_signature: v.context_signature,
        last_verified_scope_signature: v.last_verified_scope_signature,
        verified_scope: v.verified_scope,
        prior_turn_messages: v.prior_turn_messages,
        prior_turn_messages_raw: v.prior_turn_messages_raw,
        prior_turn_chars: v.prior_turn_chars,
        prior_turn_token_estimate: v.prior_turn_token_estimate,
        compaction_state: v.compaction_state,
        compaction_count: v.compaction_count,
        pending_llm_continuation: v.pending_llm_continuation,
        pending_workflow_action: v.pending_workflow_action,
        pending_workflow_continuation: v.pending_workflow_continuation,
        latest_run_id: v.latest_run_id,
        cleared_at: v.cleared_at,
        updated_at: v.updated_at,
      })
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("cleared_at", "is", null)
      // Optimistic lock: only succeed if updated_at still matches the
      // value we read above. Convert ISO string to Date so MySQL accepts it.
      .where("updated_at", "=", new Date(expectedUpdatedAt))
      .executeTakeFirst();

    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async listByUser(
    tenantId: string,
    userId: string,
    options?: ListByUserOptions
  ): Promise<SessionRecord[]> {
    const limit = Math.min(Math.max(options?.limit ?? 20, 0), 100);
    const offset = options?.offset ?? 0;
    let query = this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("cleared_at", "is", null);
    if (options?.channel !== undefined) {
      query = query.where("channel", "=", options.channel);
    }
    if (options?.conversationKey !== undefined) {
      query = query.where("conversation_key", "=", options.conversationKey);
    }
    const rows = await query
      .orderBy("updated_at", "desc")
      .limit(limit)
      .offset(offset)
      .execute();
    return rows.map(rowToRecord);
  }

  async delete(
    sessionId: string,
    tenantId: string,
    userId: string
  ): Promise<boolean> {
    const result = await this.db
      .deleteFrom("copilot_session")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("user_id", "=", userId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0) > 0;
  }

  async markCleared(sessionId: string, tenantId: string): Promise<boolean> {
    const now = new Date();
    const result = await this.db
      .updateTable("copilot_session")
      .set({ cleared_at: now, updated_at: now })
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("cleared_at", "is", null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async hardDelete(sessionId: string, tenantId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("copilot_session")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0) > 0;
  }

  async findStaleCleared(options: {
    olderThanMs: number;
  }): Promise<SessionRecord[]> {
    const cutoff = new Date(Date.now() - options.olderThanMs);
    const rows = await this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("cleared_at", "is not", null)
      .where("cleared_at", "<=", cutoff)
      .execute();
    return rows.map(rowToRecord);
  }

  async findClearedByUser(
    tenantId: string,
    userId: string
  ): Promise<SessionRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("cleared_at", "is not", null)
      .execute();
    return rows.map(rowToRecord);
  }

  async findClearedByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord[]> {
    const normalizedScope = normalizeSessionScope(scope);
    const rows = await this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("channel", "=", normalizedScope.channel)
      .where("conversation_key", "=", normalizedScope.conversationKey)
      .where("cleared_at", "is not", null)
      .execute();
    return rows.map(rowToRecord);
  }

  async findIdle(options: {
    olderThanMs: number;
    limit?: number;
  }): Promise<SessionRecord[]> {
    // Idle-session sweeper feeder: ascending updated_at so the oldest
    // are processed first when the caller batches with `limit`. The
    // `cleared_at IS NULL` predicate keeps soft-deleted rows out — those
    // are owned by `findStaleCleared` instead.
    const cutoff = new Date(Date.now() - options.olderThanMs);
    let query = this.db
      .selectFrom("copilot_session")
      .selectAll()
      .where("cleared_at", "is", null)
      .where("updated_at", "<=", cutoff)
      .orderBy("updated_at", "asc");
    if (typeof options.limit === "number" && options.limit >= 0) {
      query = query.limit(options.limit);
    }
    const rows = await query.execute();
    return rows.map(rowToRecord);
  }
}
