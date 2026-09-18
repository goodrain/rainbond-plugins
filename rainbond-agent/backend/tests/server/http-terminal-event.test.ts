// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  isScheduledTaskUpdateMethod,
  isTerminalCopilotEvent,
  shouldSkipMirroredTaskEvent,
  summarizeTaskEventData,
  taskEventTypeFromCopilotEvent,
  taskRunResultSummaryFromMirroredEvent,
} from "../../src/server/http";

describe("isScheduledTaskUpdateMethod", () => {
  it("accepts PUT through the Rainbond plugin proxy and keeps PATCH compatibility", () => {
    expect(isScheduledTaskUpdateMethod("PUT")).toBe(true);
    expect(isScheduledTaskUpdateMethod("PATCH")).toBe(true);
    expect(isScheduledTaskUpdateMethod("POST")).toBe(false);
  });
});

describe("isTerminalCopilotEvent", () => {
  it("returns true for run.status done", () => {
    expect(
      isTerminalCopilotEvent({ type: "run.status", data: { status: "done" } })
    ).toBe(true);
  });

  it("returns true for run.status error", () => {
    expect(
      isTerminalCopilotEvent({ type: "run.status", data: { status: "error" } })
    ).toBe(true);
  });

  it("returns true for run.status cancelled", () => {
    expect(
      isTerminalCopilotEvent({
        type: "run.status",
        data: { status: "cancelled" },
      })
    ).toBe(true);
  });

  it("returns FALSE for run.status waiting_approval (still active)", () => {
    expect(
      isTerminalCopilotEvent({
        type: "run.status",
        data: { status: "waiting_approval" },
      })
    ).toBe(false);
  });

  it("returns false for run.status running", () => {
    expect(
      isTerminalCopilotEvent({
        type: "run.status",
        data: { status: "running" },
      })
    ).toBe(false);
  });

  it("returns false for non run.status events", () => {
    expect(
      isTerminalCopilotEvent({ type: "approval.requested", data: {} })
    ).toBe(false);
    expect(isTerminalCopilotEvent({ type: "chat.trace", data: {} })).toBe(
      false
    );
  });

  it("returns false for malformed events", () => {
    expect(isTerminalCopilotEvent(null)).toBeFalsy();
    expect(isTerminalCopilotEvent({})).toBeFalsy();
    expect(isTerminalCopilotEvent({ type: "run.status" })).toBeFalsy();
  });
});

describe("scheduled task event mirror helpers", () => {
  it("does not mirror run.status waiting_approval as a blank approval card", () => {
    expect(
      taskEventTypeFromCopilotEvent({
        type: "run.status",
        data: { status: "waiting_approval" },
      })
    ).toBeNull();
  });

  it("mirrors assistant message completion as markdown final output", () => {
    const eventType = taskEventTypeFromCopilotEvent({
      type: "chat.message.completed",
      data: { content: "## 执行结果\n\n已完成。" },
    });
    const data = summarizeTaskEventData({
      type: "chat.message.completed",
      sequence: 12,
      timestamp: "2026-07-16T07:20:00.000Z",
      data: { content: "## 执行结果\n\n已完成。" },
    });

    expect(eventType).toBe("ai.step.finished");
    expect(data.description).toBe("## 执行结果\n\n已完成。");
    expect(taskRunResultSummaryFromMirroredEvent(eventType, data)).toBe(
      "## 执行结果\n\n已完成。"
    );
  });

  it("does not use tool or terminal events as the assistant result summary", () => {
    expect(
      taskRunResultSummaryFromMirroredEvent("tool.finished", {
        description: "tool output",
      })
    ).toBeNull();
    expect(
      taskRunResultSummaryFromMirroredEvent("task_run.completed", {
        description: "done",
      })
    ).toBeNull();
  });

  it("skips duplicate assistant output content", () => {
    expect(
      shouldSkipMirroredTaskEvent(
        [
          {
            tenantId: "t1",
            taskRunId: "run1",
            sequence: 1,
            eventType: "ai.step.finished",
            eventData: { description: "启动操作已成功提交" },
            createdAt: "2026-07-16T07:20:00.000Z",
          },
        ],
        "ai.step.finished",
        { description: "启动操作已成功提交" }
      )
    ).toBe(true);
  });

  it("skips duplicate approval lifecycle events by approval id", () => {
    const existing = [
      {
        tenantId: "t1",
        taskRunId: "run1",
        sequence: 1,
        eventType: "approval.requested",
        eventData: { approval_id: "approval-1" },
        createdAt: "2026-07-16T07:20:00.000Z",
      },
      {
        tenantId: "t1",
        taskRunId: "run1",
        sequence: 2,
        eventType: "approval.resolved",
        eventData: { approval_id: "approval-1", status: "approved" },
        createdAt: "2026-07-16T07:20:01.000Z",
      },
    ];

    expect(
      shouldSkipMirroredTaskEvent(existing, "approval.requested", {
        approval_id: "approval-1",
      })
    ).toBe(true);
    expect(
      shouldSkipMirroredTaskEvent(existing, "approval.resolved", {
        approval_id: "approval-1",
        status: "approved",
      })
    ).toBe(true);
    expect(
      shouldSkipMirroredTaskEvent(existing, "approval.resolved", {
        approval_id: "approval-1",
        status: "rejected",
      })
    ).toBe(false);
  });
});
