import { createServerId } from "../utils/id.js";
import type {
  AssertionFieldCatalogSnapshot,
  ScheduledTaskAssertion,
  ScheduledTaskAssertionExtractionSnapshot,
  ScheduledTaskResultMode,
} from "../scheduled-tasks/inspection-assertion-types.js";
import type { ScheduledTaskInspectionConclusion } from "../scheduled-tasks/inspection-result-analyzer.js";
import type { ScheduledTaskNotificationPolicy } from "../scheduled-tasks/scheduled-task-notification-policy.js";

export type ScheduledTaskType = "kubernetes" | "rainbond_mcp" | "prompt";
export type ScheduledTaskConcurrencyPolicy = "forbid" | "replace" | "allow";
export type ScheduledTaskRunStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled"
  | "rejected"
  | "skipped";
export type ScheduledTaskTriggerType = "schedule" | "manual_test" | "retry";

export interface ScheduledTaskRecord {
  tenantId: string;
  taskId: string;
  enterpriseId: string;
  name: string;
  description?: string;
  cronExpr: string;
  timezone: string;
  enabled: boolean;
  taskType: ScheduledTaskType;
  prompt: string;
  targetContext: Record<string, unknown>;
  resultMode?: ScheduledTaskResultMode;
  fieldCatalogVersion?: string;
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot;
  assertionExtraction?: ScheduledTaskAssertionExtractionSnapshot;
  inspectionEngineVersion?: string;
  assertions?: ScheduledTaskAssertion[];
  approvalPolicy?: Record<string, unknown>;
  notificationPolicy: ScheduledTaskNotificationPolicy;
  concurrencyPolicy: ScheduledTaskConcurrencyPolicy;
  timeoutSeconds: number;
  createdBy: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRunRecord {
  tenantId: string;
  taskRunId: string;
  taskId: string;
  runId?: string;
  sessionId?: string;
  status: ScheduledTaskRunStatus;
  triggerType: ScheduledTaskTriggerType;
  scheduledAt?: string;
  startedAt?: string;
  finishedAt?: string;
  actorSnapshot: Record<string, unknown>;
  targetContext: Record<string, unknown>;
  inputPrompt: string;
  resultMode?: ScheduledTaskResultMode;
  assertions?: ScheduledTaskAssertion[];
  fieldCatalogVersion?: string;
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot;
  assertionExtraction?: ScheduledTaskAssertionExtractionSnapshot;
  inspectionEngineVersion?: string;
  inspectionConclusion?: ScheduledTaskInspectionConclusion;
  inspectionConcludedAt?: string;
  inspectionFinalizationOwner?: string;
  inspectionFinalizationStartedAt?: string;
  inspectionJudgeAttemptId?: string;
  notificationPolicySnapshot: ScheduledTaskNotificationPolicy;
  notificationGroupPolicyIdSnapshot?: string;
  notificationChatIdSnapshot?: string;
  resultSummary?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRunEventRecord {
  tenantId: string;
  taskRunId: string;
  sequence: number;
  eventType: string;
  eventKey?: string;
  eventData?: Record<string, unknown>;
  createdAt: string;
}

export interface InspectionFinalizationAcquireInput {
  tenantId: string;
  taskRunId: string;
  ownerToken: string;
  startedAt: string;
}

export interface InspectionFinalizationAcquireResult {
  acquired: boolean;
  ownerToken?: string;
  existingConclusion?: ScheduledTaskInspectionConclusion;
  recoverableEvent?: ScheduledTaskRunEventRecord;
}

export interface RecordInspectionJudgeAttemptInput {
  tenantId: string;
  taskRunId: string;
  ownerToken: string;
  judgeAttemptId: string;
  updatedAt: string;
}

export interface CompleteInspectionFinalizationInput {
  tenantId: string;
  taskRunId: string;
  ownerToken: string;
  conclusion: ScheduledTaskInspectionConclusion;
  concludedAt: string;
  eventKey: string;
  eventData?: Record<string, unknown>;
}

export interface CompleteInspectionFinalizationResult {
  completed: boolean;
  run?: ScheduledTaskRunRecord;
  event?: ScheduledTaskRunEventRecord;
  existingConclusion?: ScheduledTaskInspectionConclusion;
}

export interface RecoverInspectionConclusionInput {
  tenantId: string;
  taskRunId: string;
  conclusion: ScheduledTaskInspectionConclusion;
  concludedAt: string;
}

export interface ScheduledTaskListOptions {
  enabled?: boolean;
  query?: string;
  page?: number;
  pageSize?: number;
}

export interface ScheduledTaskRunListOptions {
  taskId?: string;
  status?: ScheduledTaskRunStatus;
  page?: number;
  pageSize?: number;
}

export interface ListResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface CreateScheduledTaskInput {
  tenantId: string;
  enterpriseId: string;
  name: string;
  description?: string;
  cronExpr: string;
  timezone?: string;
  enabled?: boolean;
  taskType: ScheduledTaskType;
  prompt: string;
  targetContext?: Record<string, unknown>;
  resultMode?: ScheduledTaskResultMode;
  fieldCatalogVersion?: string;
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot;
  assertionExtraction?: ScheduledTaskAssertionExtractionSnapshot;
  inspectionEngineVersion?: string;
  assertions?: ScheduledTaskAssertion[];
  approvalPolicy?: Record<string, unknown>;
  notificationPolicy?: ScheduledTaskNotificationPolicy;
  concurrencyPolicy?: ScheduledTaskConcurrencyPolicy;
  timeoutSeconds?: number;
  createdBy: string;
}

export interface CreateScheduledTaskRunInput {
  tenantId: string;
  taskId: string;
  runId?: string;
  sessionId?: string;
  status?: ScheduledTaskRunStatus;
  triggerType: ScheduledTaskTriggerType;
  scheduledAt?: string;
  startedAt?: string;
  actorSnapshot: Record<string, unknown>;
  targetContext: Record<string, unknown>;
  inputPrompt: string;
  resultMode?: ScheduledTaskResultMode;
  assertions?: ScheduledTaskAssertion[];
  fieldCatalogVersion?: string;
  fieldCatalogSnapshot?: AssertionFieldCatalogSnapshot;
  assertionExtraction?: ScheduledTaskAssertionExtractionSnapshot;
  inspectionEngineVersion?: string;
  notificationPolicySnapshot?: ScheduledTaskNotificationPolicy;
  notificationGroupPolicyIdSnapshot?: string;
  notificationChatIdSnapshot?: string;
}

export interface ScheduledTaskStore {
  createTask(input: CreateScheduledTaskInput): Promise<ScheduledTaskRecord>;
  updateTask(task: ScheduledTaskRecord): Promise<void>;
  setTaskEnabled(
    tenantId: string,
    taskId: string,
    enabled: boolean,
    updatedBy: string,
    updatedAt: string
  ): Promise<boolean>;
  completeAssertionCompilation(
    task: ScheduledTaskRecord,
    compileRequestId: string
  ): Promise<boolean>;
  deleteTask(tenantId: string, taskId: string): Promise<boolean>;
  getTask(tenantId: string, taskId: string): Promise<ScheduledTaskRecord | null>;
  listTasks(
    tenantId: string,
    options?: ScheduledTaskListOptions
  ): Promise<ListResult<ScheduledTaskRecord>>;
  createRun(input: CreateScheduledTaskRunInput): Promise<ScheduledTaskRunRecord>;
  updateRun(run: ScheduledTaskRunRecord): Promise<void>;
  getRun(
    tenantId: string,
    taskRunId: string
  ): Promise<ScheduledTaskRunRecord | null>;
  getRunByRunId(
    tenantId: string,
    runId: string
  ): Promise<ScheduledTaskRunRecord | null>;
  listRuns(
    tenantId: string,
    options?: ScheduledTaskRunListOptions
  ): Promise<ListResult<ScheduledTaskRunRecord>>;
  appendRunEvent(
    event: Omit<ScheduledTaskRunEventRecord, "sequence" | "createdAt">
  ): Promise<ScheduledTaskRunEventRecord>;
  listRunEvents(
    tenantId: string,
    taskRunId: string,
    options?: { afterSequence?: number }
  ): Promise<ScheduledTaskRunEventRecord[]>;
  beginInspectionFinalization(
    input: InspectionFinalizationAcquireInput
  ): Promise<InspectionFinalizationAcquireResult>;
  recordInspectionJudgeAttempt(
    input: RecordInspectionJudgeAttemptInput
  ): Promise<boolean>;
  completeInspectionFinalization(
    input: CompleteInspectionFinalizationInput
  ): Promise<CompleteInspectionFinalizationResult>;
  recoverInspectionConclusionFromEvent(
    input: RecoverInspectionConclusionInput
  ): Promise<ScheduledTaskRunRecord | null>;
}

function normalizePage(options?: { page?: number; pageSize?: number }): {
  page: number;
  pageSize: number;
} {
  return {
    page: Math.max(1, Number(options?.page) || 1),
    pageSize: Math.min(Math.max(1, Number(options?.pageSize) || 10), 100),
  };
}

function cloneJsonSnapshot<T>(value: T | undefined): T | undefined {
  if (value === undefined) return undefined;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new TypeError("Scheduled task snapshot must be JSON serializable");
  }
  return JSON.parse(encoded) as T;
}

export function createScheduledTaskRecord(
  input: CreateScheduledTaskInput
): ScheduledTaskRecord {
  const now = new Date().toISOString();
  return {
    tenantId: input.tenantId,
    taskId: createServerId("task"),
    enterpriseId: input.enterpriseId,
    name: input.name,
    description: input.description,
    cronExpr: input.cronExpr,
    timezone: input.timezone || "Asia/Shanghai",
    enabled: input.enabled ?? true,
    taskType: input.taskType,
    prompt: input.prompt,
    targetContext: cloneJsonSnapshot(input.targetContext) || {},
    resultMode: input.resultMode || "assertion",
    fieldCatalogVersion: input.fieldCatalogVersion,
    fieldCatalogSnapshot: cloneJsonSnapshot(input.fieldCatalogSnapshot),
    assertionExtraction: cloneJsonSnapshot(input.assertionExtraction),
    inspectionEngineVersion: input.inspectionEngineVersion,
    assertions: cloneJsonSnapshot(input.assertions) || [],
    approvalPolicy: cloneJsonSnapshot(input.approvalPolicy),
    notificationPolicy: input.notificationPolicy || "record_only",
    concurrencyPolicy: input.concurrencyPolicy || "forbid",
    timeoutSeconds: input.timeoutSeconds || 600,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
  };
}

export function createScheduledTaskRunRecord(
  input: CreateScheduledTaskRunInput
): ScheduledTaskRunRecord {
  const now = new Date().toISOString();
  return {
    tenantId: input.tenantId,
    taskRunId: createServerId("tr"),
    taskId: input.taskId,
    runId: input.runId,
    sessionId: input.sessionId,
    status: input.status || "pending",
    triggerType: input.triggerType,
    scheduledAt: input.scheduledAt,
    startedAt: input.startedAt,
    actorSnapshot: cloneJsonSnapshot(input.actorSnapshot)!,
    targetContext: cloneJsonSnapshot(input.targetContext)!,
    inputPrompt: input.inputPrompt,
    resultMode: input.resultMode || "assertion",
    assertions: cloneJsonSnapshot(input.assertions) || [],
    fieldCatalogVersion: input.fieldCatalogVersion,
    fieldCatalogSnapshot: cloneJsonSnapshot(input.fieldCatalogSnapshot),
    assertionExtraction: cloneJsonSnapshot(input.assertionExtraction),
    inspectionEngineVersion: input.inspectionEngineVersion,
    notificationPolicySnapshot:
      input.notificationPolicySnapshot || "record_only",
    notificationGroupPolicyIdSnapshot:
      input.notificationGroupPolicyIdSnapshot,
    notificationChatIdSnapshot: input.notificationChatIdSnapshot,
    createdAt: now,
    updatedAt: now,
  };
}

export class InMemoryScheduledTaskStore implements ScheduledTaskStore {
  private tasks = new Map<string, ScheduledTaskRecord>();
  private runs = new Map<string, ScheduledTaskRunRecord>();
  private events = new Map<string, ScheduledTaskRunEventRecord[]>();

  async createTask(input: CreateScheduledTaskInput): Promise<ScheduledTaskRecord> {
    const task = createScheduledTaskRecord(input);
    this.tasks.set(this.key(input.tenantId, task.taskId), task);
    return task;
  }

  async updateTask(task: ScheduledTaskRecord): Promise<void> {
    this.tasks.set(this.key(task.tenantId, task.taskId), task);
  }

  async setTaskEnabled(
    tenantId: string,
    taskId: string,
    enabled: boolean,
    updatedBy: string,
    updatedAt: string
  ): Promise<boolean> {
    const key = this.key(tenantId, taskId);
    const current = this.tasks.get(key);
    if (!current) return false;
    this.tasks.set(key, {
      ...current,
      enabled,
      updatedBy,
      updatedAt,
    });
    return true;
  }

  async completeAssertionCompilation(
    task: ScheduledTaskRecord,
    compileRequestId: string
  ): Promise<boolean> {
    const key = this.key(task.tenantId, task.taskId);
    const current = this.tasks.get(key);
    if (
      !current ||
      current.assertionExtraction?.status !== "compiling" ||
      current.assertionExtraction.compile_request_id !== compileRequestId
    ) {
      return false;
    }
    this.tasks.set(key, {
      ...current,
      fieldCatalogVersion: task.fieldCatalogVersion,
      fieldCatalogSnapshot: task.fieldCatalogSnapshot,
      assertionExtraction: task.assertionExtraction,
      inspectionEngineVersion: task.inspectionEngineVersion,
      assertions: task.assertions,
      updatedBy: task.updatedBy,
      updatedAt: task.updatedAt,
    });
    return true;
  }

  async deleteTask(tenantId: string, taskId: string): Promise<boolean> {
    return this.tasks.delete(this.key(tenantId, taskId));
  }

  async getTask(
    tenantId: string,
    taskId: string
  ): Promise<ScheduledTaskRecord | null> {
    return this.tasks.get(this.key(tenantId, taskId)) || null;
  }

  async listTasks(
    tenantId: string,
    options?: ScheduledTaskListOptions
  ): Promise<ListResult<ScheduledTaskRecord>> {
    const { page, pageSize } = normalizePage(options);
    const query = (options?.query || "").trim().toLowerCase();
    const filtered = Array.from(this.tasks.values())
      .filter((task) => {
        if (task.tenantId !== tenantId) return false;
        if (typeof options?.enabled === "boolean" && task.enabled !== options.enabled) {
          return false;
        }
        if (query) {
          const haystack = `${task.name} ${task.description || ""} ${task.prompt}`.toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async createRun(
    input: CreateScheduledTaskRunInput
  ): Promise<ScheduledTaskRunRecord> {
    const run = createScheduledTaskRunRecord(input);
    this.runs.set(this.key(input.tenantId, run.taskRunId), run);
    return run;
  }

  async updateRun(run: ScheduledTaskRunRecord): Promise<void> {
    this.runs.set(this.key(run.tenantId, run.taskRunId), run);
  }

  async getRun(
    tenantId: string,
    taskRunId: string
  ): Promise<ScheduledTaskRunRecord | null> {
    return this.runs.get(this.key(tenantId, taskRunId)) || null;
  }

  async getRunByRunId(
    tenantId: string,
    runId: string
  ): Promise<ScheduledTaskRunRecord | null> {
    return (
      Array.from(this.runs.values()).find(
        (run) => run.tenantId === tenantId && run.runId === runId
      ) || null
    );
  }

  async listRuns(
    tenantId: string,
    options?: ScheduledTaskRunListOptions
  ): Promise<ListResult<ScheduledTaskRunRecord>> {
    const { page, pageSize } = normalizePage(options);
    const filtered = Array.from(this.runs.values())
      .filter((run) => {
        if (run.tenantId !== tenantId) return false;
        if (options?.taskId && run.taskId !== options.taskId) return false;
        if (options?.status && run.status !== options.status) return false;
        return true;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async appendRunEvent(
    event: Omit<ScheduledTaskRunEventRecord, "sequence" | "createdAt">
  ): Promise<ScheduledTaskRunEventRecord> {
    const key = this.key(event.tenantId, event.taskRunId);
    const list = this.events.get(key) || [];
    if (event.eventKey) {
      const existing = list.find((item) => item.eventKey === event.eventKey);
      if (existing) return existing;
    }
    const record = {
      ...event,
      sequence: list.length + 1,
      createdAt: new Date().toISOString(),
    };
    this.events.set(key, [...list, record]);
    return record;
  }

  async listRunEvents(
    tenantId: string,
    taskRunId: string,
    options?: { afterSequence?: number }
  ): Promise<ScheduledTaskRunEventRecord[]> {
    return (this.events.get(this.key(tenantId, taskRunId)) || []).filter(
      (event) => event.sequence > (options?.afterSequence || 0)
    );
  }

  async beginInspectionFinalization(
    input: InspectionFinalizationAcquireInput
  ): Promise<InspectionFinalizationAcquireResult> {
    const key = this.key(input.tenantId, input.taskRunId);
    const run = this.runs.get(key);
    if (!run) return { acquired: false };
    if (run.inspectionConclusion) {
      return { acquired: false, existingConclusion: run.inspectionConclusion };
    }
    const recoverableEvent = (this.events.get(key) || []).find(
      (event) =>
        event.eventType === "inspection.conclusion" &&
        event.eventKey === "inspection.conclusion:inspection-v2"
    );
    if (recoverableEvent) {
      return { acquired: false, recoverableEvent };
    }
    if (run.inspectionFinalizationOwner) {
      return { acquired: false };
    }
    this.runs.set(key, {
      ...run,
      inspectionFinalizationOwner: input.ownerToken,
      inspectionFinalizationStartedAt: input.startedAt,
      updatedAt: input.startedAt,
    });
    return { acquired: true, ownerToken: input.ownerToken };
  }

  async recordInspectionJudgeAttempt(
    input: RecordInspectionJudgeAttemptInput
  ): Promise<boolean> {
    const key = this.key(input.tenantId, input.taskRunId);
    const run = this.runs.get(key);
    if (!run || run.inspectionFinalizationOwner !== input.ownerToken) {
      return false;
    }
    this.runs.set(key, {
      ...run,
      inspectionJudgeAttemptId: input.judgeAttemptId,
      updatedAt: input.updatedAt,
    });
    return true;
  }

  async completeInspectionFinalization(
    input: CompleteInspectionFinalizationInput
  ): Promise<CompleteInspectionFinalizationResult> {
    const key = this.key(input.tenantId, input.taskRunId);
    const run = this.runs.get(key);
    if (!run) return { completed: false };
    if (run.inspectionConclusion) {
      return { completed: false, existingConclusion: run.inspectionConclusion, run };
    }
    if (run.inspectionFinalizationOwner !== input.ownerToken) {
      return { completed: false };
    }
    const event = await this.appendRunEvent({
      tenantId: input.tenantId,
      taskRunId: input.taskRunId,
      eventType: "inspection.conclusion",
      eventKey: input.eventKey,
      eventData: input.eventData || {
        finalization_id: input.eventKey,
        conclusion: input.conclusion,
      },
    });
    const nextRun = {
      ...run,
      inspectionConclusion: input.conclusion,
      inspectionConcludedAt: input.concludedAt,
      inspectionFinalizationOwner: undefined,
      inspectionFinalizationStartedAt: undefined,
      updatedAt: input.concludedAt,
    };
    this.runs.set(key, nextRun);
    return { completed: true, run: nextRun, event };
  }

  async recoverInspectionConclusionFromEvent(
    input: RecoverInspectionConclusionInput
  ): Promise<ScheduledTaskRunRecord | null> {
    const key = this.key(input.tenantId, input.taskRunId);
    const run = this.runs.get(key);
    if (!run) return null;
    const nextRun = {
      ...run,
      inspectionConclusion: input.conclusion,
      inspectionConcludedAt: input.concludedAt,
      inspectionFinalizationOwner: undefined,
      inspectionFinalizationStartedAt: undefined,
      updatedAt: input.concludedAt,
    };
    this.runs.set(key, nextRun);
    return nextRun;
  }

  private key(tenantId: string, id: string): string {
    return `${tenantId}:${id}`;
  }
}

export function createInMemoryScheduledTaskStore(): ScheduledTaskStore {
  return new InMemoryScheduledTaskStore();
}
