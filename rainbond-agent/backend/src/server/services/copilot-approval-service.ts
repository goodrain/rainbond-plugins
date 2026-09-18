import type {
  ApprovalScope,
  RequestActor,
  ApprovalStatus,
  RiskLevel,
} from "../../shared/types.js";
import {
  getApprovalRiskLabel,
  getApprovalScopeLabel,
} from "../integrations/rainbond-mcp/mutable-tool-policy.js";
import { createServerId } from "../utils/id.js";
import { extractTargetRef } from "./mutation-navigation-ref.js";
import { PersistedEventPublisher } from "../events/persisted-event-publisher.js";
import type { SseBroker } from "../events/sse-broker.js";
import {
  createApprovalLedger,
  type ApprovalLedgerAction,
} from "../runtime/approval-ledger.js";
import {
  createApprovalRecord,
  type ApprovalSource,
  type ApprovalRecord,
  type ApprovalStore,
} from "../stores/approval-store.js";
import type { RunStore } from "../stores/run-store.js";
import type { SessionStore } from "../stores/session-store.js";
import type { RunResumer } from "../runtime/run-resumer.js";
import { truncateOnAbort } from "../runtime/truncate-on-abort.js";
import { applyMessageUpdate } from "../stores/session-store.js";
import type {
  ApprovalPolicyKind,
  ApprovalPolicyRecord,
  ApprovalPolicyStore,
} from "../stores/approval-policy-store.js";
import type { TransactionRunner } from "../db/transaction-runner.js";
import { createHash } from "node:crypto";

export interface CopilotApprovalServiceDeps {
  approvalStore: ApprovalStore;
  runStore: RunStore;
  sessionStore: SessionStore;
  eventPublisher: PersistedEventPublisher;
  broker: SseBroker;
  runResumer: RunResumer;
  approvalPolicyStore?: ApprovalPolicyStore;
  txRunner?: TransactionRunner;
  resumeOwner?: string;
  resumeLeaseMs?: number;
  resumeHeartbeatMs?: number;
  resumeMaxAttempts?: number;
}

export interface CreatePendingApprovalInput {
  actor: RequestActor;
  sessionId: string;
  runId: string;
  skillId: string;
  description: string;
  risk: RiskLevel;
  scope?: ApprovalScope;
  source?: ApprovalSource;
  taskId?: string;
  taskRunId?: string;
  approverPolicy?: Record<string, unknown>;
}

export interface ApprovalDecisionInput {
  actor: RequestActor;
  decision: Exclude<ApprovalStatus, "pending">;
  comment?: string;
  rememberPolicy?: { kind: ApprovalPolicyKind };
  decisionSource?: ApprovalRecord["decisionSource"];
  policyId?: string;
}

class ApprovalDecisionConflictError extends Error {}

const FRESH_APPROVAL_ONLY_TOOLS = new Set([
  "rainbond_kube_exec_diagnostic",
  "rainbond_kube_manage_rollout",
  "rainbond_kube_manage_node",
  "rainbond_kube_cleanup_pods",
  "rainbond_kube_expand_pvc",
  "rainbond_kube_manage_job",
]);

export class CopilotApprovalService {
  private readonly resumeOwner: string;
  private readonly resumeLeaseMs: number;
  private readonly resumeHeartbeatMs: number;
  private readonly resumeMaxAttempts: number;

  constructor(private readonly deps: CopilotApprovalServiceDeps) {
    this.resumeOwner = deps.resumeOwner ?? createServerId("resume");
    this.resumeLeaseMs = Math.max(5_000, deps.resumeLeaseMs ?? 60_000);
    this.resumeHeartbeatMs = Math.max(
      5,
      deps.resumeHeartbeatMs ?? Math.floor(this.resumeLeaseMs / 3)
    );
    this.resumeMaxAttempts = Math.max(1, deps.resumeMaxAttempts ?? 3);
  }

  private cloneFollowUpActions(
    action?: ApprovalLedgerAction
  ): ApprovalLedgerAction[] | undefined {
    return action?.followUpActions?.map((item) => ({
      kind: item.kind,
      toolName: item.toolName,
      toolCallId: item.toolCallId,
      risk: item.risk,
      scope: item.scope,
      description: item.description,
      arguments: item.arguments ? { ...item.arguments } : undefined,
      followUpActions: this.cloneFollowUpActions(item),
    }));
  }

  private getApprovalPolicyMode(
    policy: Record<string, unknown> | undefined
  ): "auto" | "manual" {
    return policy?.mode === "auto" ? "auto" : "manual";
  }

  private readString(
    payload: Record<string, unknown> | undefined,
    ...keys: string[]
  ): string {
    if (!payload) return "";
    for (const key of keys) {
      const value = payload[key];
      if (typeof value === "string") {
        return value.trim().toLowerCase();
      }
    }
    return "";
  }

  private isDeleteLikeApproval(
    approval: ApprovalRecord,
    action?: ApprovalLedgerAction
  ): boolean {
    if (approval.risk === "high") return true;
    const toolName = approval.skillId.toLowerCase();
    const input = action?.arguments;
    const operation = this.readString(input, "operation", "op");
    const actionName = this.readString(input, "action", "verb");
    const method = this.readString(input, "method");
    const description = approval.description.toLowerCase();

    return (
      toolName.includes("_delete_") ||
      toolName.endsWith("_delete_resource") ||
      operation === "delete" ||
      operation === "remove" ||
      actionName === "delete" ||
      actionName === "remove" ||
      method === "delete" ||
      description.includes("删除") ||
      description.includes("移除") ||
      description.includes("delete") ||
      description.includes("remove")
    );
  }

  private shouldAutoApproveScheduledTask(
    approval: ApprovalRecord,
    action?: ApprovalLedgerAction
  ): boolean {
    if (FRESH_APPROVAL_ONLY_TOOLS.has(approval.skillId)) return false;
    if (
      approval.source !== "scheduled_task" &&
      approval.source !== "scheduled_task_test"
    ) {
      return false;
    }
    if (this.getApprovalPolicyMode(approval.approverPolicy) !== "auto") {
      return false;
    }
    return !this.isDeleteLikeApproval(approval, action);
  }

  private getAutoApprovalEligibility(
    approval: ApprovalRecord,
    action?: ApprovalLedgerAction
  ): boolean {
    if (approval.source === "feishu") return false;
    if (FRESH_APPROVAL_ONLY_TOOLS.has(approval.skillId)) return false;
    return (
      this.shouldAutoApproveScheduledTask(approval, action) ||
      (approval.source !== "scheduled_task" &&
        approval.source !== "scheduled_task_test" &&
        !this.isDeleteLikeApproval(approval, action))
    );
  }

  private async autoApproveScheduledTaskIfAllowed(
    approval: ApprovalRecord,
    actor: RequestActor,
    action?: ApprovalLedgerAction
  ): Promise<ApprovalRecord | null> {
    if (!this.shouldAutoApproveScheduledTask(approval, action)) {
      return null;
    }
    return this.decide(approval.approvalId, {
      actor,
      decision: "approved",
      comment: "已根据任务审批策略自动批准",
      decisionSource: "scheduled_policy",
    });
  }

  private targetKey(action?: ApprovalLedgerAction): string | undefined {
    const ref = extractTargetRef(action?.arguments) as Record<string, unknown> | null;
    if (!ref || typeof ref.kind !== "string") return undefined;
    const id =
      ref.kind === "service"
        ? ref.service_id || ref.service_alias
        : ref.kind === "app"
          ? ref.app_id
          : ref.kind === "team"
            ? ref.team_name
            : undefined;
    return typeof id === "string" && id ? `${ref.kind}:${id}` : undefined;
  }

  private async findSessionPolicy(
    approval: ApprovalRecord,
    actor: RequestActor,
    action?: ApprovalLedgerAction
  ): Promise<ApprovalPolicyRecord | null> {
    if (
      !this.deps.approvalPolicyStore ||
      !actor.enterpriseId ||
      approval.source === "feishu" ||
      actor.sourceSystem === "feishu" ||
      approval.source === "scheduled_task" ||
      approval.source === "scheduled_task_test" ||
      FRESH_APPROVAL_ONLY_TOOLS.has(approval.skillId) ||
      this.isDeleteLikeApproval(approval, action)
    ) {
      return null;
    }
    return this.deps.approvalPolicyStore.findMatching({
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      sessionId: approval.sessionId,
      targetKey: this.targetKey(action),
      operationKey: approval.skillId,
      risk: approval.risk,
    });
  }

  private buildSessionPolicy(
    approval: ApprovalRecord,
    actor: RequestActor,
    action: ApprovalLedgerAction | undefined,
    kind: ApprovalPolicyKind
  ): ApprovalPolicyRecord {
    if (
      ![
        "session_all",
        "session_target",
        "session_operation",
        "session_target_operation",
      ].includes(kind)
    ) {
      throw Object.assign(new Error("Unknown approval policy kind"), {
        statusCode: 400,
        code: "invalid_approval_policy",
      });
    }
    if (
      !this.deps.approvalPolicyStore ||
      !actor.enterpriseId ||
      approval.source === "feishu" ||
      actor.sourceSystem === "feishu" ||
      FRESH_APPROVAL_ONLY_TOOLS.has(approval.skillId) ||
      this.isDeleteLikeApproval(approval, action)
    ) {
      throw Object.assign(new Error("Approval policy is not allowed"), {
        statusCode: 422,
        code: "approval_policy_not_allowed",
      });
    }
    const targetKey = this.targetKey(action);
    if (
      (kind === "session_target" || kind === "session_target_operation") &&
      !targetKey
    ) {
      throw Object.assign(new Error("Approval target is unavailable"), {
        statusCode: 422,
        code: "approval_policy_not_allowed",
      });
    }
    const now = new Date();
    const identity = [
      actor.tenantId,
      actor.enterpriseId,
      actor.userId,
      approval.sessionId,
      kind,
      kind === "session_target" || kind === "session_target_operation"
        ? targetKey || ""
        : "",
      kind === "session_operation" || kind === "session_target_operation"
        ? approval.skillId
        : "",
    ].join("\u0000");
    const policy: ApprovalPolicyRecord = {
      policyId: `policy_${createHash("sha256").update(identity).digest("hex").slice(0, 40)}`,
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      sessionId: approval.sessionId,
      kind,
      ...(targetKey ? { targetKey } : {}),
      ...(kind === "session_operation" || kind === "session_target_operation"
        ? { operationKey: approval.skillId }
        : {}),
      maxRisk: "medium",
      source: "web",
      createdBy: actor.userId,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString(),
      createdAt: now.toISOString(),
    };
    return policy;
  }

  async createPendingApproval(
    input: CreatePendingApprovalInput
  ): Promise<ApprovalRecord> {
    const run = await this.deps.runStore.getById(input.runId, input.actor.tenantId);

    if (!run) {
      throw new Error("Run not found");
    }

    const session = await this.deps.sessionStore.getById(
      input.sessionId,
      input.actor.tenantId
    );

    if (!session) {
      throw new Error("Session not found");
    }

    const approval = createApprovalRecord({
      approvalId: createServerId("ap"),
      tenantId: input.actor.tenantId,
      sessionId: input.sessionId,
      runId: input.runId,
      skillId: input.skillId,
      description: input.description,
      risk: input.risk,
      scope: input.scope,
      requestedBy: input.actor.userId,
      source: input.source,
      taskId: input.taskId,
      taskRunId: input.taskRunId,
      approverPolicy: input.approverPolicy,
    });

    await this.deps.approvalStore.create(approval);

    const pendingAction = session.pendingWorkflowAction;
    const ledger = createApprovalLedger(session.approvalLedger);

    ledger.request({
      approvalId: approval.approvalId,
      kind: pendingAction?.kind ?? "mcp_tool",
      toolName: input.skillId,
      toolCallId: pendingAction?.toolCallId ?? approval.approvalId,
      risk: pendingAction?.risk ?? input.risk,
      scope: pendingAction?.scope ?? input.scope,
      description: pendingAction?.description ?? input.description,
      arguments: pendingAction?.arguments,
      followUpActions: this.cloneFollowUpActions(pendingAction),
    });

    await this.deps.sessionStore.update({
      ...session,
      approvalLedger: ledger.toJSON(),
    });

    const targetRef = extractTargetRef(pendingAction?.arguments);
    const autoApprovalEligible = this.getAutoApprovalEligibility(
      approval,
      pendingAction
    );
    await this.deps.eventPublisher.publish({
      type: "approval.requested",
      tenantId: input.actor.tenantId,
      sessionId: input.sessionId,
      runId: input.runId,
      data: {
        approval_id: approval.approvalId,
        skill_id: approval.skillId,
        tool_call_id: pendingAction?.toolCallId,
        input: pendingAction?.arguments,
        description: approval.description,
        risk: approval.risk,
        level_label: getApprovalRiskLabel(approval.risk),
        scope: approval.scope,
        scope_label: getApprovalScopeLabel(approval.scope),
        target_ref: targetRef,
        requested_by: input.actor.userId,
        requested_username: input.actor.displayName || input.actor.username,
        enterprise_id: input.actor.enterpriseId,
        source_system: input.actor.sourceSystem,
        source: approval.source,
        task_id: approval.taskId,
        task_run_id: approval.taskRunId,
        approval_mode: this.getApprovalPolicyMode(approval.approverPolicy),
        auto_approval_eligible: autoApprovalEligible,
      },
    });

    const publishWaitingApproval = async () => {
      await this.deps.runStore.update({
        ...run,
        status: "waiting_approval",
      });
      await this.deps.eventPublisher.publish({
        type: "run.status",
        tenantId: input.actor.tenantId,
        sessionId: input.sessionId,
        runId: input.runId,
        data: {
          status: "waiting_approval",
        },
      });
    };

    if (
      approval.source === "scheduled_task" ||
      approval.source === "scheduled_task_test"
    ) {
      await publishWaitingApproval();
      const scheduledDecision = await this.autoApproveScheduledTaskIfAllowed(
        approval,
        input.actor,
        pendingAction
      );
      return scheduledDecision ?? approval;
    }

    const matchedPolicy = await this.findSessionPolicy(
      approval,
      input.actor,
      pendingAction
    );
    if (matchedPolicy) {
      return this.decide(approval.approvalId, {
        actor: input.actor,
        decision: "approved",
        comment: "已根据会话审批规则自动批准",
        decisionSource: "policy",
        policyId: matchedPolicy.policyId,
      });
    }
    await publishWaitingApproval();
    return approval;
  }

  async decide(
    approvalId: string,
    input: ApprovalDecisionInput
  ): Promise<ApprovalRecord> {
    const approval = await this.deps.approvalStore.getById(
      approvalId,
      input.actor.tenantId
    );

    if (!approval) {
      throw new Error("Approval not found");
    }

    if (!this.canDecideApproval(approval, input.actor)) {
      throw new Error("Approval not found");
    }

    if (approval.status !== "pending") {
      return approval;
    }

    const run = await this.deps.runStore.getById(
      approval.runId,
      input.actor.tenantId
    );

    if (!run) {
      throw new Error("Run not found");
    }

    const session = await this.deps.sessionStore.getById(
      approval.sessionId,
      input.actor.tenantId
    );

    const ledger = session ? createApprovalLedger(session.approvalLedger) : undefined;
    const ledgerEntry = ledger?.getByApprovalId(approval.approvalId);
    const persistedPendingAction =
      !ledgerEntry &&
      session?.pendingWorkflowAction?.requiresApproval === true &&
      session.pendingWorkflowAction.toolName === approval.skillId
        ? session.pendingWorkflowAction
        : undefined;
    const policyAction = ledgerEntry ?? persistedPendingAction;
    let policy: ApprovalPolicyRecord | undefined;
    if (input.rememberPolicy) {
      if (input.decision !== "approved") {
        throw Object.assign(new Error("Only approvals can create a policy"), {
          statusCode: 422,
          code: "approval_policy_not_allowed",
        });
      }
      policy = this.buildSessionPolicy(
        approval,
        input.actor,
        policyAction,
        input.rememberPolicy.kind
      );
    }
    const updatedApproval: ApprovalRecord = {
      ...approval,
      status: input.decision,
      resolvedBy: input.actor.userId,
      resolvedAt: new Date().toISOString(),
      comment: input.comment,
      decisionSource:
        input.decisionSource ??
        (approval.source === "feishu" ? "feishu_once" : "web_once"),
      policyId: policy?.policyId ?? input.policyId,
      ...(input.decision === "approved"
        ? {
            resumeState: "ready" as const,
            resumeAttempts: approval.resumeAttempts ?? 0,
            resumeOwner: undefined,
            resumeLeaseUntil: undefined,
            resumeError: undefined,
          }
        : {}),
    };
    let resolved: boolean;
    if (this.deps.txRunner) {
      try {
        resolved = await this.deps.txRunner.run(async (stores) => {
          const didResolve = await stores.approval.resolvePending(updatedApproval);
          if (!didResolve) throw new ApprovalDecisionConflictError();
          if (policy) await stores.approvalPolicy.create(policy);
          return true;
        });
      } catch (error) {
        if (!(error instanceof ApprovalDecisionConflictError)) throw error;
        resolved = false;
      }
    } else {
      resolved = await this.deps.approvalStore.resolvePending(updatedApproval);
      if (resolved && policy && this.deps.approvalPolicyStore) {
        await this.deps.approvalPolicyStore.create(policy);
      }
    }
    if (!resolved) {
      const current = await this.deps.approvalStore.getById(
        approvalId,
        input.actor.tenantId
      );
      if (!current) throw new Error("Approval not found");
      return current;
    }

    if (session && ledger) {
      if (ledgerEntry) {
        if (input.decision === "approved") {
          ledger.approve(ledgerEntry.toolName, ledgerEntry.toolCallId);
        } else {
          ledger.reject(
            ledgerEntry.toolName,
            ledgerEntry.toolCallId,
            input.comment
          );
        }

        await this.deps.sessionStore.update({
          ...session,
          approvalLedger: ledger.toJSON(),
        });
      }
    }

    await this.deps.eventPublisher.publish({
      type: "approval.resolved",
      tenantId: input.actor.tenantId,
      sessionId: approval.sessionId,
      runId: approval.runId,
      data: {
        approval_id: approval.approvalId,
        status: updatedApproval.status,
        decision: updatedApproval.status,
        resolved_by: updatedApproval.resolvedBy,
        comment: updatedApproval.comment,
        auto_approved:
          updatedApproval.status === "approved" &&
          (updatedApproval.decisionSource === "policy" ||
            updatedApproval.decisionSource === "scheduled_policy"),
        decision_source: updatedApproval.decisionSource,
        policy_id: updatedApproval.policyId,
      },
    });

    if (input.decision === "approved") {
      await this.deps.runStore.update({
        ...run,
        status: "running",
      });
      void this.resumeApproval(updatedApproval);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    } else {
      await this.deps.runStore.update({
        ...run,
        status: "cancelled",
        finishedAt: new Date().toISOString(),
      });

      await this.deps.eventPublisher.publish({
        type: "run.status",
        tenantId: input.actor.tenantId,
        sessionId: approval.sessionId,
        runId: approval.runId,
        data: {
          status: "cancelled",
        },
      });
    }

    return updatedApproval;
  }

  async recoverResumableApprovals(limit = 20): Promise<number> {
    const candidates = await this.deps.approvalStore.listResumable(
      new Date().toISOString(),
      Math.max(1, Math.min(limit, 100)),
      this.resumeMaxAttempts
    );
    const results = await Promise.all(
      candidates.map((approval) => this.resumeApproval(approval))
    );
    return results.filter(Boolean).length;
  }

  private async resumeApproval(approval: ApprovalRecord): Promise<boolean> {
    const now = new Date();
    const claimed = await this.deps.approvalStore.claimResume(
      approval.tenantId,
      approval.approvalId,
      {
        owner: this.resumeOwner,
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + this.resumeLeaseMs).toISOString(),
        maxAttempts: this.resumeMaxAttempts,
      }
    );
    if (!claimed) return false;

    let heartbeatStopped = false;
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeatInFlight: Promise<void> = Promise.resolve();
    let leaseLost = false;
    const scheduleHeartbeat = (): void => {
      heartbeatTimer = setTimeout(() => {
        heartbeatInFlight = (async () => {
          try {
            const renewed = await this.deps.approvalStore.renewResumeLease(
              claimed.tenantId,
              claimed.approvalId,
              this.resumeOwner,
              new Date(Date.now() + this.resumeLeaseMs).toISOString()
            );
            leaseLost = !renewed;
          } catch (error) {
            console.error("Failed to renew approval resume lease", error);
          } finally {
            if (!heartbeatStopped && !leaseLost) scheduleHeartbeat();
          }
        })();
      }, this.resumeHeartbeatMs);
    };
    const stopHeartbeat = async (): Promise<void> => {
      heartbeatStopped = true;
      if (heartbeatTimer) clearTimeout(heartbeatTimer);
      await heartbeatInFlight;
    };
    scheduleHeartbeat();

    try {
      const resumed = await this.deps.runResumer.resume({
        tenantId: claimed.tenantId,
        runId: claimed.runId,
        approval: claimed,
      });
      if (!resumed) throw new Error("Run resume handler is unavailable");
      await stopHeartbeat();
      if (leaseLost) throw new Error("Approval resume lease ownership was lost");
      await this.deps.approvalStore.completeResume(
        claimed.tenantId,
        claimed.approvalId,
        this.resumeOwner,
        new Date().toISOString()
      );
      return true;
    } catch (error) {
      await stopHeartbeat();
      const message =
        error instanceof Error ? error.message : "Copilot run resume failed";
      const failed = await this.deps.approvalStore.failResume(
        claimed.tenantId,
        claimed.approvalId,
        this.resumeOwner,
        message,
        this.resumeMaxAttempts
      );
      if (failed.terminal) {
        await this.markRunResumeFailed(claimed, message);
      }
      return false;
    }
  }

  private async markRunResumeFailed(
    approval: ApprovalRecord,
    message: string
  ): Promise<void> {
    const currentSession = await this.deps.sessionStore.getById(
      approval.sessionId,
      approval.tenantId
    );
    if (
      currentSession &&
      (!currentSession.latestRunId ||
        currentSession.latestRunId === approval.runId) &&
      currentSession.pendingWorkflowAction?.toolName === approval.skillId
    ) {
      const repairedSession = applyMessageUpdate(
        currentSession,
        truncateOnAbort(
          currentSession.priorTurnMessages ?? [],
          "before_tool"
        ),
        {
          pendingLlmContinuation: undefined,
          pendingWorkflowAction: undefined,
        }
      );
      repairedSession.updatedAt = new Date().toISOString();
      await this.deps.sessionStore.update(repairedSession);
    }

    const currentRun = await this.deps.runStore.getById(
      approval.runId,
      approval.tenantId
    );
    if (
      !currentRun ||
      currentRun.status === "completed" ||
      currentRun.status === "failed" ||
      currentRun.status === "cancelled"
    ) {
      return;
    }
    await this.deps.runStore.update({
      ...currentRun,
      status: "failed",
      errorMessage: message,
      finishedAt: new Date().toISOString(),
    });
    await this.deps.eventPublisher.publish({
      type: "run.error",
      tenantId: approval.tenantId,
      sessionId: approval.sessionId,
      runId: approval.runId,
      data: { message },
    });
    await this.deps.eventPublisher.publish({
      type: "run.status",
      tenantId: approval.tenantId,
      sessionId: approval.sessionId,
      runId: approval.runId,
      data: { status: "error" },
    });
  }

  private canDecideApproval(
    approval: ApprovalRecord,
    actor: RequestActor
  ): boolean {
    if (approval.requestedBy === actor.userId) return true;
    if (
      approval.source === "scheduled_task" ||
      approval.source === "scheduled_task_test"
    ) {
      return actor.roles.some((role) => {
        const normalized = String(role).trim().toLowerCase();
        return (
          normalized === "admin" ||
          normalized === "owner" ||
          normalized === "enterprise_admin" ||
          normalized === "enterprise-admin" ||
          normalized === "管理员"
        );
      });
    }
    return false;
  }
}
