// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { recoverScheduledTaskNotifications } from "../../../src/server/scheduled-tasks/scheduled-task-notification-recovery.js";
import { createInMemoryScheduledTaskStore } from "../../../src/server/stores/scheduled-task-store.js";

describe("scheduled task notification recovery", () => {
  it("replays only recent terminal runs with a frozen group target", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "ent-1",
      name: "recover",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查",
      notificationPolicy: "always",
      createdBy: "owner-1",
    });
    await store.createRun({
      tenantId: "shared",
      taskId: task.taskId,
      status: "completed",
      triggerType: "schedule",
      actorSnapshot: {},
      targetContext: {},
      inputPrompt: task.prompt,
      notificationPolicySnapshot: "always",
    });
    const completed = await store.createRun({
      tenantId: "shared",
      taskId: task.taskId,
      status: "completed",
      triggerType: "schedule",
      actorSnapshot: {},
      targetContext: {},
      inputPrompt: task.prompt,
      notificationPolicySnapshot: "always",
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });
    await store.createRun({
      tenantId: "shared",
      taskId: task.taskId,
      status: "running",
      triggerType: "schedule",
      actorSnapshot: {},
      targetContext: {},
      inputPrompt: task.prompt,
      notificationPolicySnapshot: "always",
    });
    const notify = vi.fn(async () => undefined);

    await expect(
      recoverScheduledTaskNotifications({
        store,
        notifier: { notify },
        tenantId: "shared",
      })
    ).resolves.toEqual({ inspected: 1 });
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(task, completed);
  });
});
