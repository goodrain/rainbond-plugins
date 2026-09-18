import type { RiskLevel } from "../../shared/types.js";

export type ApprovalPolicyKind =
  | "session_all"
  | "session_target"
  | "session_operation"
  | "session_target_operation";
export type ApprovalPolicySource = "web" | "feishu";

export interface ApprovalPolicyRecord {
  policyId: string;
  tenantId: string;
  enterpriseId: string;
  userId: string;
  sessionId: string;
  kind: ApprovalPolicyKind;
  targetKey?: string;
  operationKey?: string;
  maxRisk: RiskLevel;
  source: ApprovalPolicySource;
  createdBy: string;
  expiresAt: string;
  revokedAt?: string;
  createdAt: string;
}

export interface FindApprovalPolicyInput {
  tenantId: string;
  enterpriseId: string;
  userId: string;
  sessionId: string;
  targetKey?: string;
  operationKey: string;
  risk: RiskLevel;
  now?: string;
}

export interface ApprovalPolicyStore {
  create(record: ApprovalPolicyRecord): Promise<void>;
  get(tenantId: string, policyId: string): Promise<ApprovalPolicyRecord | null>;
  list(
    tenantId: string,
    options: { sessionId?: string; userId?: string; enterpriseId?: string }
  ): Promise<ApprovalPolicyRecord[]>;
  findMatching(input: FindApprovalPolicyInput): Promise<ApprovalPolicyRecord | null>;
  revoke(tenantId: string, policyId: string, revokedAt: string): Promise<boolean>;
  revokeBySession(tenantId: string, sessionId: string, revokedAt: string): Promise<number>;
}

const kindPriority: Record<ApprovalPolicyKind, number> = {
  session_target_operation: 4,
  session_operation: 3,
  session_target: 2,
  session_all: 1,
};
function clone(record: ApprovalPolicyRecord): ApprovalPolicyRecord {
  return { ...record };
}

export function approvalPolicyMatches(
  policy: ApprovalPolicyRecord,
  input: FindApprovalPolicyInput
): boolean {
  if (
    policy.source !== "web" ||
    policy.tenantId !== input.tenantId ||
    policy.enterpriseId !== input.enterpriseId ||
    policy.userId !== input.userId ||
    policy.sessionId !== input.sessionId ||
    policy.revokedAt ||
    Date.parse(policy.expiresAt) <= Date.parse(input.now ?? new Date().toISOString()) ||
    input.risk === "high"
  ) {
    return false;
  }
  if (
    (policy.kind === "session_target" ||
      policy.kind === "session_target_operation") &&
    (!input.targetKey || policy.targetKey !== input.targetKey)
  ) {
    return false;
  }
  if (
    (policy.kind === "session_operation" ||
      policy.kind === "session_target_operation") &&
    policy.operationKey !== input.operationKey
  ) {
    return false;
  }
  return true;
}

export class InMemoryApprovalPolicyStore implements ApprovalPolicyStore {
  private readonly records = new Map<string, ApprovalPolicyRecord>();

  async create(record: ApprovalPolicyRecord): Promise<void> {
    this.records.set(`${record.tenantId}:${record.policyId}`, clone(record));
  }

  async get(
    tenantId: string,
    policyId: string
  ): Promise<ApprovalPolicyRecord | null> {
    const record = this.records.get(`${tenantId}:${policyId}`);
    return record ? clone(record) : null;
  }

  async list(
    tenantId: string,
    options: { sessionId?: string; userId?: string; enterpriseId?: string }
  ): Promise<ApprovalPolicyRecord[]> {
    const now = Date.now();
    return [...this.records.values()]
      .filter((record) => record.tenantId === tenantId)
      .filter((record) => !record.revokedAt && Date.parse(record.expiresAt) > now)
      .filter((record) => !options.sessionId || record.sessionId === options.sessionId)
      .filter((record) => !options.userId || record.userId === options.userId)
      .filter(
        (record) => !options.enterpriseId || record.enterpriseId === options.enterpriseId
      )
      .sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))
      .map(clone);
  }

  async findMatching(
    input: FindApprovalPolicyInput
  ): Promise<ApprovalPolicyRecord | null> {
    const record = [...this.records.values()]
      .filter((policy) => approvalPolicyMatches(policy, input))
      .sort((left, right) => kindPriority[right.kind] - kindPriority[left.kind])[0];
    return record ? clone(record) : null;
  }

  async revoke(
    tenantId: string,
    policyId: string,
    revokedAt: string
  ): Promise<boolean> {
    const key = `${tenantId}:${policyId}`;
    const existing = this.records.get(key);
    if (!existing || existing.revokedAt) return false;
    this.records.set(key, { ...existing, revokedAt });
    return true;
  }

  async revokeBySession(
    tenantId: string,
    sessionId: string,
    revokedAt: string
  ): Promise<number> {
    let count = 0;
    for (const [key, record] of this.records) {
      if (record.tenantId !== tenantId || record.sessionId !== sessionId || record.revokedAt) {
        continue;
      }
      this.records.set(key, { ...record, revokedAt });
      count += 1;
    }
    return count;
  }
}

export function createInMemoryApprovalPolicyStore(): ApprovalPolicyStore {
  return new InMemoryApprovalPolicyStore();
}
