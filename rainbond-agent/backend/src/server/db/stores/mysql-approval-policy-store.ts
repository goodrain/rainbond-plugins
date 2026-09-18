import type { Kysely, Selectable } from "kysely";
import type { CopilotApprovalPolicyTable, Database } from "../schema.js";
import {
  approvalPolicyMatches,
  type ApprovalPolicyRecord,
  type ApprovalPolicyStore,
  type FindApprovalPolicyInput,
} from "../../stores/approval-policy-store.js";

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowToRecord(
  row: Selectable<CopilotApprovalPolicyTable>
): ApprovalPolicyRecord {
  return {
    policyId: row.policy_id,
    tenantId: row.tenant_id,
    enterpriseId: row.enterprise_id,
    userId: row.user_id,
    sessionId: row.session_id,
    kind: row.kind,
    ...(row.target_key ? { targetKey: row.target_key } : {}),
    ...(row.operation_key ? { operationKey: row.operation_key } : {}),
    maxRisk: row.max_risk,
    source: row.source,
    createdBy: row.created_by,
    expiresAt: toIso(row.expires_at),
    ...(row.revoked_at ? { revokedAt: toIso(row.revoked_at) } : {}),
    createdAt: toIso(row.created_at),
  };
}

export class MysqlApprovalPolicyStore implements ApprovalPolicyStore {
  constructor(private readonly db: Kysely<Database>) {}

  async create(record: ApprovalPolicyRecord): Promise<void> {
    const values = {
      tenant_id: record.tenantId,
      policy_id: record.policyId,
      enterprise_id: record.enterpriseId,
      user_id: record.userId,
      session_id: record.sessionId,
      kind: record.kind,
      target_key: record.targetKey ?? null,
      operation_key: record.operationKey ?? null,
      max_risk: record.maxRisk,
      source: record.source,
      created_by: record.createdBy,
      expires_at: new Date(record.expiresAt),
      revoked_at: record.revokedAt ? new Date(record.revokedAt) : null,
      created_at: new Date(record.createdAt),
    };
    await this.db
      .insertInto("copilot_approval_policy")
      .values(values)
      .onDuplicateKeyUpdate({
        max_risk: values.max_risk,
        source: values.source,
        created_by: values.created_by,
        expires_at: values.expires_at,
        revoked_at: values.revoked_at,
        created_at: values.created_at,
      })
      .execute();
  }

  async get(tenantId: string, policyId: string): Promise<ApprovalPolicyRecord | null> {
    const row = await this.db
      .selectFrom("copilot_approval_policy")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("policy_id", "=", policyId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async list(
    tenantId: string,
    options: { sessionId?: string; userId?: string; enterpriseId?: string }
  ): Promise<ApprovalPolicyRecord[]> {
    let query = this.db
      .selectFrom("copilot_approval_policy")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", new Date());
    if (options.sessionId) query = query.where("session_id", "=", options.sessionId);
    if (options.userId) query = query.where("user_id", "=", options.userId);
    if (options.enterpriseId) {
      query = query.where("enterprise_id", "=", options.enterpriseId);
    }
    const rows = await query.orderBy("created_at", "desc").execute();
    return rows.map(rowToRecord);
  }

  async findMatching(input: FindApprovalPolicyInput): Promise<ApprovalPolicyRecord | null> {
    const candidates = await this.list(input.tenantId, {
      sessionId: input.sessionId,
      userId: input.userId,
      enterpriseId: input.enterpriseId,
    });
    const priority = {
      session_target_operation: 4,
      session_operation: 3,
      session_target: 2,
      session_all: 1,
    } as const;
    return (
      candidates
        .filter((policy) => approvalPolicyMatches(policy, input))
        .sort((left, right) => priority[right.kind] - priority[left.kind])[0] ?? null
    );
  }

  async revoke(tenantId: string, policyId: string, revokedAt: string): Promise<boolean> {
    const result = await this.db
      .updateTable("copilot_approval_policy")
      .set({ revoked_at: new Date(revokedAt) })
      .where("tenant_id", "=", tenantId)
      .where("policy_id", "=", policyId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) === 1;
  }

  async revokeBySession(
    tenantId: string,
    sessionId: string,
    revokedAt: string
  ): Promise<number> {
    const result = await this.db
      .updateTable("copilot_approval_policy")
      .set({ revoked_at: new Date(revokedAt) })
      .where("tenant_id", "=", tenantId)
      .where("session_id", "=", sessionId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}
