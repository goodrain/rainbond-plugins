import type { ScheduledTaskRunStatus } from "../stores/scheduled-task-store.js";
import type { ScheduledTaskInspectionStatus } from "./inspection-result-analyzer.js";

export const SCHEDULED_TASK_NOTIFICATION_POLICIES = [
  "record_only",
  "always",
  "attention_required",
] as const;

export type ScheduledTaskNotificationPolicy =
  (typeof SCHEDULED_TASK_NOTIFICATION_POLICIES)[number];

export function parseScheduledTaskNotificationPolicy(
  value: unknown,
  fallback?: ScheduledTaskNotificationPolicy
): ScheduledTaskNotificationPolicy {
  if (value === undefined || value === null || value === "") {
    if (fallback) return fallback;
    return "record_only";
  }
  if (
    typeof value === "string" &&
    SCHEDULED_TASK_NOTIFICATION_POLICIES.includes(
      value as ScheduledTaskNotificationPolicy
    )
  ) {
    return value as ScheduledTaskNotificationPolicy;
  }
  throw new Error("invalid_notification_policy");
}

export interface ScheduledTaskNotificationDecision {
  required: boolean;
  reason: string;
}

const TERMINAL_RUN_STATUSES = new Set<ScheduledTaskRunStatus>([
  "completed",
  "failed",
  "cancelled",
  "rejected",
  "skipped",
]);

const ATTENTION_CONCLUSIONS = new Set<ScheduledTaskInspectionStatus>([
  "warning",
  "abnormal",
  "needs_confirmation",
  "check_failed",
]);

export function decideScheduledTaskNotification(input: {
  policy: ScheduledTaskNotificationPolicy;
  runStatus: ScheduledTaskRunStatus;
  conclusionStatus?: ScheduledTaskInspectionStatus;
}): ScheduledTaskNotificationDecision {
  if (!TERMINAL_RUN_STATUSES.has(input.runStatus)) {
    return { required: false, reason: "run_not_terminal" };
  }
  if (input.policy === "record_only") {
    return { required: false, reason: "record_only" };
  }
  if (input.policy === "always") {
    return { required: true, reason: "always" };
  }
  if (input.runStatus !== "completed") {
    return { required: true, reason: `run_${input.runStatus}` };
  }
  if (!input.conclusionStatus) {
    return { required: true, reason: "conclusion_missing" };
  }
  return {
    required: ATTENTION_CONCLUSIONS.has(input.conclusionStatus),
    reason: `conclusion_${input.conclusionStatus}`,
  };
}
