import type {
  ScheduledTaskRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskStore,
} from "../stores/scheduled-task-store.js";

interface NotificationReplayer {
  notify(task: ScheduledTaskRecord, run: ScheduledTaskRunRecord): Promise<void>;
}

const TERMINAL_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "rejected",
  "skipped",
]);

export async function recoverScheduledTaskNotifications(input: {
  store: ScheduledTaskStore;
  notifier: NotificationReplayer;
  tenantId: string;
}): Promise<{ inspected: number }> {
  const tasks = await input.store.listTasks(input.tenantId, {
    page: 1,
    pageSize: 100,
  });
  let inspected = 0;
  for (const task of tasks.items) {
    const runs = await input.store.listRuns(input.tenantId, {
      taskId: task.taskId,
      page: 1,
      pageSize: 5,
    });
    for (const run of runs.items) {
      if (!TERMINAL_STATUSES.has(run.status)) continue;
      if (
        !run.notificationGroupPolicyIdSnapshot ||
        !run.notificationChatIdSnapshot
      ) continue;
      inspected += 1;
      await input.notifier.notify(task, run);
    }
  }
  return { inspected };
}
