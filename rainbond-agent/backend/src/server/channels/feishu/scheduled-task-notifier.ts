import { createHash } from "node:crypto";
import type { FeishuStore } from "../../stores/feishu-store.js";
import type {
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskStore,
} from "../../stores/scheduled-task-store.js";
import { decideScheduledTaskNotification } from "../../scheduled-tasks/scheduled-task-notification-policy.js";
import { createScheduledTaskResultCard } from "./scheduled-task-card.js";

interface NotificationReadiness {
  notification_ready: boolean;
  notification_reason: string | null;
  group?: {
    policyId: string;
    chatId: string;
    status: "pending" | "active" | "disabled" | "revoked";
  };
}

interface ScheduledTaskFeishuNotifierOptions {
  scheduledTaskStore: ScheduledTaskStore;
  feishuStore: FeishuStore;
  resolveReadiness(input: {
    enterpriseId: string;
    groupPolicyId?: string;
    chatId?: string;
  }): Promise<NotificationReadiness>;
  now?: () => Date;
}

const DECISION_EVENT_KEY = "notification.decision:feishu-v1";

function notificationOutboxId(taskRunId: string): string {
  const digest = createHash("sha256").update(taskRunId, "utf8").digest("hex");
  return `fsn_${digest.slice(0, 40)}`;
}

export class ScheduledTaskFeishuNotifier {
  private readonly scheduledTaskStore: ScheduledTaskStore;
  private readonly feishuStore: FeishuStore;
  private readonly resolveReadiness: ScheduledTaskFeishuNotifierOptions["resolveReadiness"];
  private readonly now: () => Date;

  constructor(options: ScheduledTaskFeishuNotifierOptions) {
    this.scheduledTaskStore = options.scheduledTaskStore;
    this.feishuStore = options.feishuStore;
    this.resolveReadiness = options.resolveReadiness;
    this.now = options.now ?? (() => new Date());
  }

  async notify(
    task: ScheduledTaskRecord,
    run: ScheduledTaskRunRecord
  ): Promise<void> {
    const existingEvents = await this.scheduledTaskStore.listRunEvents(
      run.tenantId,
      run.taskRunId
    );
    if (existingEvents.some((event) => event.eventKey === DECISION_EVENT_KEY)) {
      return;
    }
    const decision = decideScheduledTaskNotification({
      policy: run.notificationPolicySnapshot,
      runStatus: run.status,
      conclusionStatus: run.inspectionConclusion?.status,
    });
    if (!decision.required) {
      await this.recordDecision(run, "notification.suppressed", {
        reason: decision.reason,
      });
      return;
    }
    const readiness = await this.resolveReadiness({
      enterpriseId: task.enterpriseId,
      groupPolicyId: run.notificationGroupPolicyIdSnapshot,
      chatId: run.notificationChatIdSnapshot,
    });
    if (
      !run.notificationGroupPolicyIdSnapshot ||
      !run.notificationChatIdSnapshot ||
      !readiness.notification_ready ||
      !readiness.group
    ) {
      await this.recordDecision(run, "notification.failed", {
        reason: readiness.notification_reason || "feishu_group_missing",
      });
      return;
    }
    const timestamp = this.now().toISOString();
    const outboxId = notificationOutboxId(run.taskRunId);
    await this.feishuStore.enqueueOutbox({
      outboxId,
      dedupeKey: `scheduled-task-group-result:${run.taskRunId}:${run.notificationGroupPolicyIdSnapshot}`,
      operation: "send_card",
      target: { chatId: run.notificationChatIdSnapshot },
      payload: {
        tenant_id: run.tenantId,
        scheduled_task_run_id: run.taskRunId,
        group_policy_id: run.notificationGroupPolicyIdSnapshot,
        card: createScheduledTaskResultCard({
          taskName: task.name,
          taskRunId: run.taskRunId,
          triggerType: run.triggerType,
          runStatus: run.status,
          conclusion: run.inspectionConclusion,
          finishedAt: run.finishedAt,
          targetContext: run.targetContext,
          resultSummary: run.resultSummary,
          errorMessage: run.errorMessage,
        }),
      },
      sequence: 0,
      status: "pending",
      attempts: 0,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.recordDecision(run, "notification.enqueued", {
      reason: decision.reason,
    });
  }

  private async recordDecision(
    run: ScheduledTaskRunRecord,
    eventType: string,
    eventData: Record<string, unknown>
  ): Promise<void> {
    await this.scheduledTaskStore.appendRunEvent({
      tenantId: run.tenantId,
      taskRunId: run.taskRunId,
      eventType,
      eventKey: DECISION_EVENT_KEY,
      eventData,
    });
  }
}
