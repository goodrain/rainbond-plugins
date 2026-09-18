import { createServerId } from "../utils/id.js";
import type {
  ScheduledTaskRunEventRecord,
  ScheduledTaskRunRecord,
  ScheduledTaskStore,
} from "../stores/scheduled-task-store.js";
import type {
  ScheduledTaskInspectionConclusion,
  ScheduledTaskInspectionEvidence,
} from "./inspection-result-analyzer.js";

export const INSPECTION_CONCLUSION_EVENT_TYPE = "inspection.conclusion";
export const INSPECTION_CONCLUSION_EVENT_KEY =
  "inspection.conclusion:inspection-v2";

export interface FinalizeScheduledTaskInspectionRunInput {
  store: ScheduledTaskStore;
  run: ScheduledTaskRunRecord;
  now?: string;
  buildConclusion: (helpers: {
    ownerToken: string;
    recordJudgeAttempt: (judgeAttemptId?: string) => Promise<string>;
  }) => Promise<ScheduledTaskInspectionConclusion>;
}

export interface FinalizeScheduledTaskInspectionRunResult {
  finalized: boolean;
  recovered: boolean;
  run: ScheduledTaskRunRecord;
  conclusion?: ScheduledTaskInspectionConclusion;
  event?: ScheduledTaskRunEventRecord;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function deserializeEvidence(value: unknown): ScheduledTaskInspectionEvidence[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const record = asRecord(item) || {};
    return {
      source: readString(record, "source") || "",
      field: readString(record, "field") || "",
      expected: readString(record, "expected"),
      actual: readString(record, "actual"),
      message: readString(record, "message") || "",
    };
  });
}

function deserializeConclusion(value: unknown): ScheduledTaskInspectionConclusion | null {
  const record = asRecord(value);
  if (!record) return null;
  const status = readString(record, "status") as ScheduledTaskInspectionConclusion["status"];
  const label = readString(record, "label");
  const confidence = readString(record, "confidence") as ScheduledTaskInspectionConclusion["confidence"];
  const reason = readString(record, "reason");
  const handoffAction = (readString(record, "handoffAction") ||
    readString(record, "handoff_action")) as ScheduledTaskInspectionConclusion["handoffAction"];
  const handoffLabel =
    readString(record, "handoffLabel") || readString(record, "handoff_label");
  if (!status || !label || !confidence || !reason || !handoffAction || !handoffLabel) {
    return null;
  }
  return {
    status,
    label,
    confidence,
    reason,
    handoffAction,
    handoffLabel,
    evidence: deserializeEvidence(record.evidence),
    assertionResults: Array.isArray(record.assertionResults)
      ? (record.assertionResults as ScheduledTaskInspectionConclusion["assertionResults"])
      : Array.isArray(record.assertion_results)
        ? (record.assertion_results as ScheduledTaskInspectionConclusion["assertionResults"])
        : undefined,
    decisionSource:
      (readString(record, "decisionSource") ||
        readString(record, "decision_source")) as ScheduledTaskInspectionConclusion["decisionSource"],
  };
}

export function conclusionFromInspectionEvent(
  event: ScheduledTaskRunEventRecord | undefined
): ScheduledTaskInspectionConclusion | null {
  const data = event?.eventData || {};
  return deserializeConclusion(data.conclusion);
}

function conclusionEventData(
  conclusion: ScheduledTaskInspectionConclusion
): Record<string, unknown> {
  return {
    finalization_id: INSPECTION_CONCLUSION_EVENT_KEY,
    conclusion,
  };
}

export async function finalizeScheduledTaskInspectionRun(
  input: FinalizeScheduledTaskInspectionRunInput
): Promise<FinalizeScheduledTaskInspectionRunResult> {
  if (input.run.inspectionConclusion) {
    return {
      finalized: false,
      recovered: false,
      run: input.run,
      conclusion: input.run.inspectionConclusion,
    };
  }

  const now = input.now || new Date().toISOString();
  const ownerToken = createServerId("ifn");
  const acquired = await input.store.beginInspectionFinalization({
    tenantId: input.run.tenantId,
    taskRunId: input.run.taskRunId,
    ownerToken,
    startedAt: now,
  });

  if (!acquired.acquired) {
    if (acquired.existingConclusion) {
      return {
        finalized: false,
        recovered: false,
        run: input.run,
        conclusion: acquired.existingConclusion,
      };
    }
    const recoverableConclusion = conclusionFromInspectionEvent(
      acquired.recoverableEvent
    );
    if (recoverableConclusion) {
      const recoveredRun =
        (await input.store.recoverInspectionConclusionFromEvent({
          tenantId: input.run.tenantId,
          taskRunId: input.run.taskRunId,
          conclusion: recoverableConclusion,
          concludedAt: acquired.recoverableEvent?.createdAt || now,
        })) || input.run;
      return {
        finalized: false,
        recovered: true,
        run: recoveredRun,
        conclusion: recoverableConclusion,
        event: acquired.recoverableEvent,
      };
    }
    const latest = await input.store.getRun(input.run.tenantId, input.run.taskRunId);
    return {
      finalized: false,
      recovered: false,
      run: latest || input.run,
      conclusion: latest?.inspectionConclusion,
    };
  }

  const recordJudgeAttempt = async (judgeAttemptId = createServerId("ij")) => {
    await input.store.recordInspectionJudgeAttempt({
      tenantId: input.run.tenantId,
      taskRunId: input.run.taskRunId,
      ownerToken,
      judgeAttemptId,
      updatedAt: new Date().toISOString(),
    });
    return judgeAttemptId;
  };
  const conclusion = await input.buildConclusion({
    ownerToken,
    recordJudgeAttempt,
  });
  const completed = await input.store.completeInspectionFinalization({
    tenantId: input.run.tenantId,
    taskRunId: input.run.taskRunId,
    ownerToken,
    conclusion,
    concludedAt: new Date().toISOString(),
    eventKey: INSPECTION_CONCLUSION_EVENT_KEY,
    eventData: conclusionEventData(conclusion),
  });

  return {
    finalized: completed.completed,
    recovered: false,
    run: completed.run || input.run,
    conclusion: completed.existingConclusion || conclusion,
    event: completed.event,
  };
}
