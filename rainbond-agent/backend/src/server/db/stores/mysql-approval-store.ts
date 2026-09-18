/**
 * MySQL implementation of ApprovalStore (design §4.3, §5).
 */

import { z } from "zod";
import { sql, type Kysely } from "kysely";
import type { Database } from "../schema.js";
import type {
  ApprovalRecord,
  ApprovalStore,
  ApprovalSource,
  ApprovalListResult,
  ListApprovalsOptions,
} from "../../stores/approval-store.js";
import type {
  ApprovalScope,
  ApprovalStatus,
  RiskLevel,
} from "../../../shared/types.js";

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

function toIsoOrUndef(value: unknown): string | undefined {
  if (value == null) return undefined;
  return toIso(value);
}

const ApprovalRowSchema = z.object({
  tenant_id: z.string(),
  approval_id: z.string(),
  session_id: z.string(),
  run_id: z.string(),
  skill_id: z.string(),
  description: z.string().nullable().optional(),
  risk: z.enum(["low", "medium", "high"]),
  scope: z.unknown().nullable().optional(),
  status: z.enum(["pending", "approved", "rejected"]),
  requested_by: z.string(),
  requested_at: z.unknown(),
  resolved_by: z.string().nullable().optional(),
  resolved_at: z.unknown().nullable().optional(),
  comment: z.string().nullable().optional(),
  source: z.enum(["chat", "scheduled_task", "scheduled_task_test", "feishu"]).optional(),
  task_id: z.string().nullable().optional(),
  task_run_id: z.string().nullable().optional(),
  approver_policy: z.unknown().nullable().optional(),
  decision_source: z
    .enum(["web_once", "feishu_once", "policy", "scheduled_policy", "system_recovery"])
    .nullable()
    .optional(),
  policy_id: z.string().nullable().optional(),
  resume_state: z.enum(["ready", "leased", "completed", "failed"]).nullable().optional(),
  resume_owner: z.string().nullable().optional(),
  resume_lease_until: z.unknown().nullable().optional(),
  resume_attempts: z.number().int().nonnegative().optional(),
  resume_error: z.string().nullable().optional(),
});

function rowToRecord(raw: unknown): ApprovalRecord {
  const row = ApprovalRowSchema.parse(raw);
  return {
    approvalId: row.approval_id,
    tenantId: row.tenant_id,
    sessionId: row.session_id,
    runId: row.run_id,
    skillId: row.skill_id,
    description: row.description ?? "",
    risk: row.risk as RiskLevel,
    scope: decodeJson<ApprovalScope>(row.scope) ?? undefined,
    status: row.status as ApprovalStatus,
    requestedBy: row.requested_by,
    requestedAt: toIso(row.requested_at),
    resolvedBy: row.resolved_by ?? undefined,
    resolvedAt: toIsoOrUndef(row.resolved_at),
    comment: row.comment ?? undefined,
    source: (row.source ?? "chat") as ApprovalSource,
    taskId: row.task_id ?? undefined,
    taskRunId: row.task_run_id ?? undefined,
    approverPolicy:
      decodeJson<Record<string, unknown>>(row.approver_policy) ?? undefined,
    decisionSource: row.decision_source ?? undefined,
    policyId: row.policy_id ?? undefined,
    resumeState: row.resume_state ?? undefined,
    resumeOwner: row.resume_owner ?? undefined,
    resumeLeaseUntil: toIsoOrUndef(row.resume_lease_until),
    resumeAttempts: row.resume_attempts ?? 0,
    resumeError: row.resume_error ?? undefined,
  };
}

function recordToInsertValues(approval: ApprovalRecord) {
  return {
    tenant_id: approval.tenantId,
    approval_id: approval.approvalId,
    session_id: approval.sessionId,
    run_id: approval.runId,
    skill_id: approval.skillId,
    description: approval.description ?? null,
    risk: approval.risk,
    scope: encodeJson(approval.scope) as never,
    status: approval.status,
    requested_by: approval.requestedBy,
    requested_at: encodeDate(approval.requestedAt) as Date,
    resolved_by: approval.resolvedBy ?? null,
    resolved_at: encodeDate(approval.resolvedAt),
    comment: approval.comment ?? null,
    source: approval.source ?? "chat",
    task_id: approval.taskId ?? null,
    task_run_id: approval.taskRunId ?? null,
    approver_policy: encodeJson(approval.approverPolicy) as never,
    decision_source: approval.decisionSource ?? null,
    policy_id: approval.policyId ?? null,
    resume_state: approval.resumeState ?? null,
    resume_owner: approval.resumeOwner ?? null,
    resume_lease_until: encodeDate(approval.resumeLeaseUntil),
    resume_attempts: approval.resumeAttempts ?? 0,
    resume_error: approval.resumeError ?? null,
  };
}

function normalizePage(options?: ListApprovalsOptions): {
  page: number;
  pageSize: number;
} {
  return {
    page: Math.max(1, Number(options?.page) || 1),
    pageSize: Math.min(Math.max(1, Number(options?.pageSize) || 10), 100),
  };
}

export class MysqlApprovalStore implements ApprovalStore {
  constructor(private readonly db: Kysely<Database>) {}

  async create(approval: ApprovalRecord): Promise<void> {
    await this.db
      .insertInto("copilot_approval")
      .values(recordToInsertValues(approval))
      .execute();
  }

  async getById(
    approvalId: string,
    tenantId: string
  ): Promise<ApprovalRecord | null> {
    const row = await this.db
      .selectFrom("copilot_approval")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("approval_id", "=", approvalId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async update(approval: ApprovalRecord): Promise<void> {
    const v = recordToInsertValues(approval);
    await this.db
      .updateTable("copilot_approval")
      .set({
        session_id: v.session_id,
        run_id: v.run_id,
        skill_id: v.skill_id,
        description: v.description,
        risk: v.risk,
        scope: v.scope,
        status: v.status,
        requested_by: v.requested_by,
        requested_at: v.requested_at,
        resolved_by: v.resolved_by,
        resolved_at: v.resolved_at,
        comment: v.comment,
        source: v.source,
        task_id: v.task_id,
        task_run_id: v.task_run_id,
        approver_policy: v.approver_policy,
        decision_source: v.decision_source,
        policy_id: v.policy_id,
        resume_state: v.resume_state,
        resume_owner: v.resume_owner,
        resume_lease_until: v.resume_lease_until,
        resume_attempts: v.resume_attempts,
        resume_error: v.resume_error,
      })
      .where("tenant_id", "=", approval.tenantId)
      .where("approval_id", "=", approval.approvalId)
      .execute();
  }

  async resolvePending(approval: ApprovalRecord): Promise<boolean> {
    const v = recordToInsertValues(approval);
    const result = await this.db
      .updateTable("copilot_approval")
      .set({
        status: v.status,
        resolved_by: v.resolved_by,
        resolved_at: v.resolved_at,
        comment: v.comment,
        decision_source: v.decision_source,
        policy_id: v.policy_id,
        resume_state: v.resume_state,
        resume_owner: v.resume_owner,
        resume_lease_until: v.resume_lease_until,
        resume_attempts: v.resume_attempts,
        resume_error: v.resume_error,
      })
      .where("tenant_id", "=", approval.tenantId)
      .where("approval_id", "=", approval.approvalId)
      .where("status", "=", "pending")
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }

  async listResumable(
    now: string,
    limit: number,
    maxAttempts: number
  ): Promise<ApprovalRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_approval")
      .selectAll()
      .where("status", "=", "approved")
      .where("resume_attempts", "<", maxAttempts)
      .where((eb) =>
        eb.or([
          eb("resume_state", "=", "ready"),
          eb.and([
            eb("resume_state", "=", "leased"),
            eb("resume_lease_until", "<=", new Date(now)),
          ]),
        ])
      )
      .orderBy("requested_at", "asc")
      .limit(Math.max(0, limit))
      .execute();
    return rows.map(rowToRecord);
  }

  async claimResume(
    tenantId: string,
    approvalId: string,
    options: import("../../stores/approval-store.js").ApprovalResumeClaimOptions
  ): Promise<ApprovalRecord | null> {
    const result = await this.db
      .updateTable("copilot_approval")
      .set({
        resume_state: "leased",
        resume_owner: options.owner,
        resume_lease_until: new Date(options.leaseUntil),
        resume_attempts: sql<number>`resume_attempts + 1`,
        resume_error: null,
      })
      .where("tenant_id", "=", tenantId)
      .where("approval_id", "=", approvalId)
      .where("status", "=", "approved")
      .where("resume_attempts", "<", options.maxAttempts)
      .where((eb) =>
        eb.or([
          eb("resume_state", "=", "ready"),
          eb.and([
            eb("resume_state", "=", "leased"),
            eb("resume_lease_until", "<=", new Date(options.now)),
          ]),
        ])
      )
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) !== 1) return null;
    return this.getById(approvalId, tenantId);
  }

  async completeResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    _completedAt: string
  ): Promise<boolean> {
    const result = await this.db
      .updateTable("copilot_approval")
      .set({
        resume_state: "completed",
        resume_owner: null,
        resume_lease_until: null,
        resume_error: null,
      })
      .where("tenant_id", "=", tenantId)
      .where("approval_id", "=", approvalId)
      .where("resume_state", "=", "leased")
      .where("resume_owner", "=", owner)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }

  async renewResumeLease(
    tenantId: string,
    approvalId: string,
    owner: string,
    leaseUntil: string
  ): Promise<boolean> {
    const result = await this.db
      .updateTable("copilot_approval")
      .set({ resume_lease_until: new Date(leaseUntil) })
      .where("tenant_id", "=", tenantId)
      .where("approval_id", "=", approvalId)
      .where("resume_state", "=", "leased")
      .where("resume_owner", "=", owner)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }

  async failResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    error: string,
    maxAttempts: number
  ): Promise<{ updated: boolean; terminal: boolean }> {
    const current = await this.getById(approvalId, tenantId);
    if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
      return { updated: false, terminal: false };
    }
    const terminal = (current.resumeAttempts ?? 0) >= maxAttempts;
    const result = await this.db
      .updateTable("copilot_approval")
      .set({
        resume_state: terminal ? "failed" : "ready",
        resume_owner: null,
        resume_lease_until: null,
        resume_error: error.slice(0, 2048),
      })
      .where("tenant_id", "=", tenantId)
      .where("approval_id", "=", approvalId)
      .where("resume_state", "=", "leased")
      .where("resume_owner", "=", owner)
      .executeTakeFirst();
    return { updated: Number(result.numUpdatedRows) === 1, terminal };
  }

  async list(
    tenantId: string,
    options?: ListApprovalsOptions
  ): Promise<ApprovalListResult> {
    const { page, pageSize } = normalizePage(options);
    let query = this.db
      .selectFrom("copilot_approval")
      .selectAll()
      .where("tenant_id", "=", tenantId);
    let countQuery = this.db
      .selectFrom("copilot_approval")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("tenant_id", "=", tenantId);

    if (options?.sources?.length) {
      query = query.where("source", "in", options.sources);
      countQuery = countQuery.where("source", "in", options.sources);
    } else if (options?.source) {
      query = query.where("source", "=", options.source);
      countQuery = countQuery.where("source", "=", options.source);
    }
    if (options?.status) {
      query = query.where("status", "=", options.status);
      countQuery = countQuery.where("status", "=", options.status);
    }
    if (options?.risk) {
      query = query.where("risk", "=", options.risk);
      countQuery = countQuery.where("risk", "=", options.risk);
    }
    if (options?.taskId) {
      query = query.where("task_id", "=", options.taskId);
      countQuery = countQuery.where("task_id", "=", options.taskId);
    }
    if (options?.taskRunId) {
      query = query.where("task_run_id", "=", options.taskRunId);
      countQuery = countQuery.where("task_run_id", "=", options.taskRunId);
    }

    const rows = await query
      .orderBy("requested_at", "desc")
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();
    const count = await countQuery.executeTakeFirst();
    return {
      items: rows.map(rowToRecord),
      total: Number(count?.count ?? rows.length),
      page,
      pageSize,
    };
  }

  async listPendingBySession(
    sessionId: string,
    tenantId: string
  ): Promise<ApprovalRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_approval")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("status", "=", "pending")
      .execute();
    return rows.map(rowToRecord);
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    const result = await this.db
      .deleteFrom("copilot_approval")
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }
}
