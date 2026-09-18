// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  finalizeScheduledTaskInspectionRun,
  INSPECTION_CONCLUSION_EVENT_KEY,
} from "../../../src/server/scheduled-tasks/inspection-finalization-service";
import {
  createInMemoryScheduledTaskStore,
  type ScheduledTaskRunRecord,
} from "../../../src/server/stores/scheduled-task-store";
import type { ScheduledTaskInspectionConclusion } from "../../../src/server/scheduled-tasks/inspection-result-analyzer";

const conclusion: ScheduledTaskInspectionConclusion = {
  status: "normal",
  label: "正常",
  confidence: "high",
  reason: "结构化结果符合判断标准。",
  handoffAction: "view_analysis",
  handoffLabel: "查看分析",
  evidence: [],
  decisionSource: "deterministic",
};

async function createRun(): Promise<{
  store: ReturnType<typeof createInMemoryScheduledTaskStore>;
  run: ScheduledTaskRunRecord;
}> {
  const store = createInMemoryScheduledTaskStore();
  const task = await store.createTask({
    tenantId: "shared",
    enterpriseId: "eid-1",
    name: "inspection",
    cronExpr: "0 9 * * *",
    taskType: "kubernetes",
    prompt: "检查组件是否正常",
    targetContext: { region_name: "rainbond" },
    createdBy: "admin",
  });
  const run = await store.createRun({
    tenantId: "shared",
    taskId: task.taskId,
    triggerType: "manual_test",
    actorSnapshot: { user_id: "admin" },
    targetContext: task.targetContext,
    inputPrompt: task.prompt,
    status: "completed",
  });
  return { store, run };
}

describe("finalizeScheduledTaskInspectionRun", () => {
  it("writes one conclusion event and snapshot for concurrent finalize calls", async () => {
    const { store, run } = await createRun();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const buildConclusion = vi.fn(async () => {
      await gate;
      return conclusion;
    });

    const first = finalizeScheduledTaskInspectionRun({
      store,
      run,
      buildConclusion,
    });
    const second = finalizeScheduledTaskInspectionRun({
      store,
      run,
      buildConclusion,
    });
    release();
    const results = await Promise.all([first, second]);

    expect(buildConclusion).toHaveBeenCalledTimes(1);
    expect(results.filter((item) => item.finalized)).toHaveLength(1);
    const saved = await store.getRun("shared", run.taskRunId);
    const events = await store.listRunEvents("shared", run.taskRunId);
    expect(saved?.inspectionConclusion).toMatchObject({ status: "normal" });
    expect(events.filter((event) => event.eventType === "inspection.conclusion")).toHaveLength(1);
    expect(events[0]).toMatchObject({ eventKey: INSPECTION_CONCLUSION_EVENT_KEY });
  });

  it("recovers a missing snapshot from an existing conclusion event without rejudging", async () => {
    const { store, run } = await createRun();
    await store.appendRunEvent({
      tenantId: "shared",
      taskRunId: run.taskRunId,
      eventType: "inspection.conclusion",
      eventKey: INSPECTION_CONCLUSION_EVENT_KEY,
      eventData: {
        finalization_id: INSPECTION_CONCLUSION_EVENT_KEY,
        conclusion,
      },
    });
    const buildConclusion = vi.fn(async () => conclusion);

    const result = await finalizeScheduledTaskInspectionRun({
      store,
      run,
      buildConclusion,
    });

    expect(result.recovered).toBe(true);
    expect(buildConclusion).not.toHaveBeenCalled();
    const saved = await store.getRun("shared", run.taskRunId);
    expect(saved?.inspectionConclusion).toMatchObject({ status: "normal" });
  });

  it("records judge_attempt_id before external judging", async () => {
    const { store, run } = await createRun();
    const seenAttemptIds: Array<string | undefined> = [];

    await finalizeScheduledTaskInspectionRun({
      store,
      run,
      buildConclusion: async ({ recordJudgeAttempt }) => {
        const attemptId = await recordJudgeAttempt("ij_test");
        const saved = await store.getRun("shared", run.taskRunId);
        seenAttemptIds.push(saved?.inspectionJudgeAttemptId);
        expect(attemptId).toBe("ij_test");
        return conclusion;
      },
    });

    expect(seenAttemptIds).toEqual(["ij_test"]);
  });
});
