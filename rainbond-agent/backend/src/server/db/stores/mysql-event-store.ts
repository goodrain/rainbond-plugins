/**
 * MySQL implementation of EventStore (design §4.4, §4.5, §5.2).
 *
 * `nextSequence` is the marquee feature here: design §3 decision 3 fixes the
 * events.json quadratic-scan bug by replacing the file-store's "count + 1"
 * with a single-statement INSERT...ON DUPLICATE KEY UPDATE using the
 * `LAST_INSERT_ID(expr)` idiom. The expression assigns the *connection-local*
 * last insert id to `last_seq + 1`, so we can read the new sequence directly
 * from `result.insertId` without a follow-up SELECT race.
 *
 * Why we use `sql` template + `executeQuery`: Kysely doesn't model
 * `LAST_INSERT_ID(expr)` natively (it's an idiomatic MySQL trick, not standard
 * SQL). We bypass the builder for this one statement and read the raw mysql2
 * OkPacket-style result that Kysely surfaces under `rows[0].insertId`.
 */

import { z } from "zod";
import { sql, type Kysely } from "kysely";
import type { Database } from "../schema.js";
import type { EventRecord, EventStore } from "../../stores/event-store.js";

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

const EventRowSchema = z.object({
  tenant_id: z.string(),
  run_id: z.string(),
  sequence: z.number(),
  session_id: z.string(),
  event_type: z.string(),
  payload: z.unknown().nullable().optional(),
  created_at: z.unknown(),
});

function rowToRecord(raw: unknown): EventRecord {
  const row = EventRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    runId: row.run_id,
    sequence: row.sequence,
    sessionId: row.session_id,
    eventType: row.event_type,
    payload: decodeJson<Record<string, unknown>>(row.payload) ?? {},
    createdAt: toIso(row.created_at),
  };
}

export class MysqlEventStore implements EventStore {
  constructor(private readonly db: Kysely<Database>) {}

  async append(event: EventRecord): Promise<void> {
    await this.db
      .insertInto("copilot_event")
      .values({
        tenant_id: event.tenantId,
        run_id: event.runId,
        sequence: event.sequence,
        session_id: event.sessionId,
        event_type: event.eventType,
        payload: encodeJson(event.payload) as never,
        created_at: encodeDate(event.createdAt) as Date,
      })
      .execute();
  }

  async listByRun(
    runId: string,
    tenantId: string,
    options?: { afterSequence?: number; limit?: number; order?: "asc" | "desc" }
  ): Promise<EventRecord[]> {
    let q = this.db
      .selectFrom("copilot_event")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId);

    if (options?.afterSequence !== undefined) {
      q = q.where("sequence", ">", options.afterSequence);
    }

    q = q.orderBy("sequence", options?.order === "desc" ? "desc" : "asc");

    if (typeof options?.limit === "number" && options.limit >= 0) {
      q = q.limit(options.limit);
    }

    const rows = await q.execute();
    return rows.map(rowToRecord);
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    const result = await this.db
      .deleteFrom("copilot_event")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }

  /**
   * Single-statement sequence allocator (design §3 decision 3).
   *
   * The `LAST_INSERT_ID(last_seq + 1)` expression in the ON DUPLICATE branch
   * sets the connection-local last-insert-id to the new sequence value, which
   * mysql2 surfaces back via `result.insertId`. On first INSERT (no conflict)
   * the inserted `last_seq=1` becomes the auto-tracked id too.
   *
   * We execute via `sql` template + `db.executeQuery` to access the raw
   * result. Kysely's typed result for raw queries lives on the rows array;
   * for INSERT statements mysql2 returns an OkPacket whose `insertId`
   * Kysely exposes through `numAffectedRows` + a manual fetch. To avoid
   * any ambiguity we use `executeQuery` directly and read insertId from
   * the underlying packet.
   */
  async nextSequence(runId: string, tenantId: string): Promise<number> {
    const reserved = await this.reserveSequences(runId, tenantId, 1);
    return reserved.start;
  }

  async reserveSequences(
    runId: string,
    tenantId: string,
    count: number
  ): Promise<{ start: number; end: number }> {
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`reserveSequences: count must be positive, got ${count}`);
    }
    // Wrap the VALUES seed with LAST_INSERT_ID(1) so the first-insert path
    // ALSO sets connection-local last_insert_id to count. Without this, the
    // (tenant_id, run_id) PK has no AUTO_INCREMENT column and OkPacket
    // returns insertId=0 on first call, only working from the 2nd call on.
    const compiled = sql<{ insertId: number }>`
      INSERT INTO copilot_run_event_seq (tenant_id, run_id, last_seq)
      VALUES (${tenantId}, ${runId}, LAST_INSERT_ID(${count}))
      ON DUPLICATE KEY UPDATE last_seq = LAST_INSERT_ID(last_seq + ${count})
    `.compile(this.db);
    const result = (await this.db.executeQuery(compiled)) as unknown as {
      insertId?: number | bigint;
      rows?: unknown[];
    };
    const raw = result.insertId ?? 0;
    const n = typeof raw === "bigint" ? Number(raw) : Number(raw);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(
        `reserveSequences: unexpected insertId from MySQL: ${String(raw)}`
      );
    }
    return { start: n - count + 1, end: n };
  }
}
