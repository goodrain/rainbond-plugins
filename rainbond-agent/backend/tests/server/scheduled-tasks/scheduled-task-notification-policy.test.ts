// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  decideScheduledTaskNotification,
  parseScheduledTaskNotificationPolicy,
} from "../../../src/server/scheduled-tasks/scheduled-task-notification-policy";

describe("scheduled task notification policy", () => {
  it("accepts the three public policy values and rejects unknown values", () => {
    expect(parseScheduledTaskNotificationPolicy("record_only")).toBe("record_only");
    expect(parseScheduledTaskNotificationPolicy("always")).toBe("always");
    expect(parseScheduledTaskNotificationPolicy("attention_required")).toBe(
      "attention_required"
    );
    expect(() => parseScheduledTaskNotificationPolicy("abnormal")).toThrow(
      "invalid_notification_policy"
    );
  });

  it("never notifies for record-only tasks", () => {
    expect(
      decideScheduledTaskNotification({
        policy: "record_only",
        runStatus: "failed",
        conclusionStatus: "check_failed",
      })
    ).toEqual({ required: false, reason: "record_only" });
  });

  it("notifies every terminal result for always", () => {
    for (const runStatus of [
      "completed",
      "failed",
      "cancelled",
      "rejected",
      "skipped",
    ] as const) {
      expect(
        decideScheduledTaskNotification({
          policy: "always",
          runStatus,
          conclusionStatus: runStatus === "completed" ? "normal" : "check_failed",
        })
      ).toEqual({ required: true, reason: "always" });
    }
  });

  it("does not notify non-terminal runs even when policy is always", () => {
    for (const runStatus of ["pending", "running", "waiting_approval"] as const) {
      expect(
        decideScheduledTaskNotification({
          policy: "always",
          runStatus,
          conclusionStatus: "processing",
        })
      ).toEqual({ required: false, reason: "run_not_terminal" });
    }
  });

  it("notifies attention-required tasks for abnormal or uncertain conclusions", () => {
    for (const conclusionStatus of [
      "warning",
      "abnormal",
      "needs_confirmation",
      "check_failed",
    ] as const) {
      expect(
        decideScheduledTaskNotification({
          policy: "attention_required",
          runStatus: "completed",
          conclusionStatus,
        })
      ).toEqual({ required: true, reason: `conclusion_${conclusionStatus}` });
    }
  });

  it("suppresses normal and report conclusions for attention-required tasks", () => {
    for (const conclusionStatus of ["normal", "report"] as const) {
      expect(
        decideScheduledTaskNotification({
          policy: "attention_required",
          runStatus: "completed",
          conclusionStatus,
        })
      ).toEqual({ required: false, reason: `conclusion_${conclusionStatus}` });
    }
  });

  it("notifies attention-required tasks when execution fails or conclusion is missing", () => {
    expect(
      decideScheduledTaskNotification({
        policy: "attention_required",
        runStatus: "failed",
      })
    ).toEqual({ required: true, reason: "run_failed" });
    expect(
      decideScheduledTaskNotification({
        policy: "attention_required",
        runStatus: "completed",
      })
    ).toEqual({ required: true, reason: "conclusion_missing" });
  });
});
