import type {
  ApprovalScope,
  ApprovalStatus,
  RiskLevel,
} from "../../shared/types.js";

export type ApprovalSource =
  | "chat"
  | "scheduled_task"
  | "scheduled_task_test"
  | "feishu";
export type ApprovalDecisionSource =
  | "web_once"
  | "feishu_once"
  | "policy"
  | "scheduled_policy"
  | "system_recovery";
export type ApprovalResumeState = "ready" | "leased" | "completed" | "failed";

export interface ApprovalRecord {
  approvalId: string;
  tenantId: string;
  sessionId: string;
  runId: string;
  skillId: string;
  description: string;
  risk: RiskLevel;
  scope?: ApprovalScope;
  status: ApprovalStatus;
  requestedBy: string;
  requestedAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  comment?: string;
  source: ApprovalSource;
  taskId?: string;
  taskRunId?: string;
  approverPolicy?: Record<string, unknown>;
  decisionSource?: ApprovalDecisionSource;
  policyId?: string;
  resumeState?: ApprovalResumeState;
  resumeOwner?: string;
  resumeLeaseUntil?: string;
  resumeAttempts?: number;
  resumeError?: string;
}

export interface CreateApprovalRecordInput {
  approvalId: string;
  tenantId: string;
  sessionId: string;
  runId: string;
  skillId: string;
  description: string;
  risk: RiskLevel;
  scope?: ApprovalScope;
  requestedBy: string;
  status?: ApprovalStatus;
  requestedAt?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  comment?: string;
  source?: ApprovalSource;
  taskId?: string;
  taskRunId?: string;
  approverPolicy?: Record<string, unknown>;
  decisionSource?: ApprovalDecisionSource;
  policyId?: string;
  resumeState?: ApprovalResumeState;
  resumeOwner?: string;
  resumeLeaseUntil?: string;
  resumeAttempts?: number;
  resumeError?: string;
}

export interface ApprovalResumeClaimOptions {
  owner: string;
  now: string;
  leaseUntil: string;
  maxAttempts: number;
}

export interface ListApprovalsOptions {
  source?: ApprovalSource;
  sources?: ApprovalSource[];
  status?: ApprovalStatus;
  risk?: RiskLevel;
  taskId?: string;
  taskRunId?: string;
  page?: number;
  pageSize?: number;
}

export interface ApprovalListResult {
  items: ApprovalRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ApprovalStore {
  create(approval: ApprovalRecord): Promise<void>;
  getById(approvalId: string, tenantId: string): Promise<ApprovalRecord | null>;
  update(approval: ApprovalRecord): Promise<void>;
  /** Resolve only while the stored record is pending. */
  resolvePending(approval: ApprovalRecord): Promise<boolean>;
  listResumable(now: string, limit: number, maxAttempts: number): Promise<ApprovalRecord[]>;
  claimResume(
    tenantId: string,
    approvalId: string,
    options: ApprovalResumeClaimOptions
  ): Promise<ApprovalRecord | null>;
  renewResumeLease(
    tenantId: string,
    approvalId: string,
    owner: string,
    leaseUntil: string
  ): Promise<boolean>;
  completeResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    completedAt: string
  ): Promise<boolean>;
  failResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    error: string,
    maxAttempts: number
  ): Promise<{ updated: boolean; terminal: boolean }>;
  list(
    tenantId: string,
    options?: ListApprovalsOptions
  ): Promise<ApprovalListResult>;
  listPendingBySession(
    sessionId: string,
    tenantId: string
  ): Promise<ApprovalRecord[]>;
  /**
   * P0-3 step 2: bulk-delete every approval (any status) that belongs to
   * a session. Called by the async hard-delete worker. Idempotent.
   */
  deleteBySession(sessionId: string, tenantId: string): Promise<number>;
}

export function createApprovalRecord(
  input: CreateApprovalRecordInput
): ApprovalRecord {
  return {
    approvalId: input.approvalId,
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    runId: input.runId,
    skillId: input.skillId,
    description: input.description,
    risk: input.risk,
    scope: input.scope,
    status: input.status ?? "pending",
    requestedBy: input.requestedBy,
    requestedAt: input.requestedAt ?? new Date().toISOString(),
    resolvedBy: input.resolvedBy,
    resolvedAt: input.resolvedAt,
    comment: input.comment,
    source: input.source ?? "chat",
    taskId: input.taskId,
    taskRunId: input.taskRunId,
    approverPolicy: input.approverPolicy,
    decisionSource: input.decisionSource,
    policyId: input.policyId,
    resumeState: input.resumeState,
    resumeOwner: input.resumeOwner,
    resumeLeaseUntil: input.resumeLeaseUntil,
    resumeAttempts: input.resumeAttempts,
    resumeError: input.resumeError,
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

export class InMemoryApprovalStore implements ApprovalStore {
  private approvals = new Map<string, ApprovalRecord>();

  async create(approval: ApprovalRecord): Promise<void> {
    this.approvals.set(this.key(approval.approvalId, approval.tenantId), approval);
  }

  async getById(
    approvalId: string,
    tenantId: string
  ): Promise<ApprovalRecord | null> {
    return this.approvals.get(this.key(approvalId, tenantId)) ?? null;
  }

  async update(approval: ApprovalRecord): Promise<void> {
    this.approvals.set(this.key(approval.approvalId, approval.tenantId), approval);
  }

  async resolvePending(approval: ApprovalRecord): Promise<boolean> {
    const key = this.key(approval.approvalId, approval.tenantId);
    const current = this.approvals.get(key);
    if (!current || current.status !== "pending") return false;
    this.approvals.set(key, approval);
    return true;
  }

  async listResumable(
    now: string,
    limit: number,
    maxAttempts: number
  ): Promise<ApprovalRecord[]> {
    return [...this.approvals.values()]
      .filter(
        (approval) =>
          approval.status === "approved" &&
          (approval.resumeAttempts ?? 0) < maxAttempts &&
          (approval.resumeState === "ready" ||
            (approval.resumeState === "leased" &&
              Boolean(approval.resumeLeaseUntil && approval.resumeLeaseUntil <= now)))
      )
      .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt))
      .slice(0, Math.max(0, limit));
  }

  async claimResume(
    tenantId: string,
    approvalId: string,
    options: ApprovalResumeClaimOptions
  ): Promise<ApprovalRecord | null> {
    const key = this.key(approvalId, tenantId);
    const current = this.approvals.get(key);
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
    this.approvals.set(key, claimed);
    return claimed;
  }

  async completeResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    _completedAt: string
  ): Promise<boolean> {
    const key = this.key(approvalId, tenantId);
    const current = this.approvals.get(key);
    if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
      return false;
    }
    this.approvals.set(key, {
      ...current,
      resumeState: "completed",
      resumeOwner: undefined,
      resumeLeaseUntil: undefined,
      resumeError: undefined,
    });
    return true;
  }

  async renewResumeLease(
    tenantId: string,
    approvalId: string,
    owner: string,
    leaseUntil: string
  ): Promise<boolean> {
    const key = this.key(approvalId, tenantId);
    const current = this.approvals.get(key);
    if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
      return false;
    }
    this.approvals.set(key, { ...current, resumeLeaseUntil: leaseUntil });
    return true;
  }

  async failResume(
    tenantId: string,
    approvalId: string,
    owner: string,
    error: string,
    maxAttempts: number
  ): Promise<{ updated: boolean; terminal: boolean }> {
    const key = this.key(approvalId, tenantId);
    const current = this.approvals.get(key);
    if (current?.resumeState !== "leased" || current.resumeOwner !== owner) {
      return { updated: false, terminal: false };
    }
    const terminal = (current.resumeAttempts ?? 0) >= maxAttempts;
    this.approvals.set(key, {
      ...current,
      resumeState: terminal ? "failed" : "ready",
      resumeOwner: undefined,
      resumeLeaseUntil: undefined,
      resumeError: error,
    });
    return { updated: true, terminal };
  }

  async list(
    tenantId: string,
    options?: ListApprovalsOptions
  ): Promise<ApprovalListResult> {
    const { page, pageSize } = normalizePage(options);
    const sources = options?.sources?.length
      ? new Set(options.sources)
      : options?.source
        ? new Set([options.source])
        : null;
    const filtered = Array.from(this.approvals.values())
      .filter((approval) => {
        if (approval.tenantId !== tenantId) return false;
        if (sources && !sources.has(approval.source)) return false;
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
  }

  async listPendingBySession(
    sessionId: string,
    tenantId: string
  ): Promise<ApprovalRecord[]> {
    return Array.from(this.approvals.values()).filter(
      (approval) =>
        approval.sessionId === sessionId &&
        approval.tenantId === tenantId &&
        approval.status === "pending"
    );
  }

  async deleteBySession(
    sessionId: string,
    tenantId: string
  ): Promise<number> {
    let removed = 0;
    for (const [key, approval] of this.approvals.entries()) {
      if (
        approval.sessionId === sessionId &&
        approval.tenantId === tenantId
      ) {
        this.approvals.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  private key(approvalId: string, tenantId: string): string {
    return `${tenantId}:${approvalId}`;
  }
}

export function createInMemoryApprovalStore(): ApprovalStore {
  return new InMemoryApprovalStore();
}
