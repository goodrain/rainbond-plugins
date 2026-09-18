// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createInMemoryFeishuStore } from "../../stores/feishu-store.js";
import { createInMemoryScheduledTaskStore } from "../../stores/scheduled-task-store.js";
import { ScheduledTaskFeishuNotifier } from "./scheduled-task-notifier.js";

async function fixture(policy: "record_only" | "always" | "attention_required") {
  const scheduledTaskStore = createInMemoryScheduledTaskStore();
  const feishuStore = createInMemoryFeishuStore();
  const task = await scheduledTaskStore.createTask({
    tenantId: "shared",
    enterpriseId: "ent-1",
    name: "Pod health",
    cronExpr: "0 9 * * *",
    taskType: "kubernetes",
    prompt: "检查 Pod",
    notificationPolicy: policy,
    createdBy: "owner-1",
  });
  const run = await scheduledTaskStore.createRun({
    tenantId: "shared",
    taskId: task.taskId,
    status: "completed",
    triggerType: "manual_test",
    actorSnapshot: {},
    targetContext: { region_name: "rainbond" },
    inputPrompt: task.prompt,
    notificationPolicySnapshot: policy,
    ...(policy === "record_only" ? {} : {
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    }),
  });
  return { scheduledTaskStore, feishuStore, task, run };
}

describe("ScheduledTaskFeishuNotifier", () => {
  it("records suppression without touching Feishu for record-only tasks", async () => {
    const f = await fixture("record_only");
    const resolveReadiness = vi.fn();
    const notifier = new ScheduledTaskFeishuNotifier({
      scheduledTaskStore: f.scheduledTaskStore,
      feishuStore: f.feishuStore,
      resolveReadiness,
      now: () => new Date("2026-07-23T08:00:00.000Z"),
    });

    await notifier.notify(f.task, f.run);

    expect(resolveReadiness).not.toHaveBeenCalled();
    await expect(
      f.scheduledTaskStore.listRunEvents("shared", f.run.taskRunId)
    ).resolves.toEqual([
      expect.objectContaining({
        eventType: "notification.suppressed",
        eventData: expect.objectContaining({ reason: "record_only" }),
      }),
    ]);
  });

  it("enqueues one abnormal result card for the frozen group", async () => {
    const f = await fixture("attention_required");
    const completed = {
      ...f.run,
      inspectionConclusion: {
        status: "abnormal" as const,
        label: "异常",
        confidence: "high" as const,
        reason: "Pod 未就绪",
        handoffAction: "handle_issue" as const,
        handoffLabel: "让 AI 处理",
        evidence: [],
      },
      finishedAt: "2026-07-23T08:00:00.000Z",
      resultSummary: "Pod 未就绪",
    };
    const resolveReadiness = vi.fn(async () => ({
      notification_ready: true,
      notification_reason: null,
      group: {
        policyId: "group-policy-1",
        chatId: "oc_group_1",
        status: "active" as const,
      },
    }));
    const notifier = new ScheduledTaskFeishuNotifier({
      scheduledTaskStore: f.scheduledTaskStore,
      feishuStore: f.feishuStore,
      resolveReadiness,
      now: () => new Date("2026-07-23T08:00:00.000Z"),
    });

    await notifier.notify(f.task, completed);
    await notifier.notify(f.task, completed);

    const leased = await f.feishuStore.leaseOutbox({
      now: "2026-07-23T08:00:01.000Z",
      leaseUntil: "2026-07-23T08:00:31.000Z",
      limit: 10,
      maxAttempts: 8,
    });
    expect(leased).toHaveLength(1);
    expect(resolveReadiness).toHaveBeenCalledWith({
      enterpriseId: "ent-1",
      groupPolicyId: "group-policy-1",
      chatId: "oc_group_1",
    });
    expect(leased[0]).toMatchObject({
      operation: "send_card",
      target: { chatId: "oc_group_1" },
      payload: {
        scheduled_task_run_id: f.run.taskRunId,
        tenant_id: "shared",
        group_policy_id: "group-policy-1",
      },
    });
    expect(JSON.stringify(leased[0].payload.card)).toContain(
      "定时任务 · Pod health ·"
    );
    const events = await f.scheduledTaskStore.listRunEvents("shared", f.run.taskRunId);
    expect(events.filter((event) => event.eventType === "notification.enqueued")).toHaveLength(1);
  });

  it("records a delivery failure when the frozen group is unavailable", async () => {
    const f = await fixture("always");
    const notifier = new ScheduledTaskFeishuNotifier({
      scheduledTaskStore: f.scheduledTaskStore,
      feishuStore: f.feishuStore,
      resolveReadiness: vi.fn(async () => ({
        notification_ready: false,
        notification_reason: "feishu_group_revoked",
      })),
      now: () => new Date("2026-07-23T08:00:00.000Z"),
    });

    await notifier.notify(f.task, f.run);

    await expect(
      f.scheduledTaskStore.listRunEvents("shared", f.run.taskRunId)
    ).resolves.toEqual([
      expect.objectContaining({
        eventType: "notification.failed",
        eventData: { reason: "feishu_group_revoked" },
      }),
    ]);
  });
});
