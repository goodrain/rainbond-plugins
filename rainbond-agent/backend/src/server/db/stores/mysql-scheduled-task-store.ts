import { z } from "zod";
import { sql, type Kysely } from "kysely";
import type { Database } from "../schema.js";
import {
  createScheduledTaskRecord,
  createScheduledTaskRunRecord,
  type CompleteInspectionFinalizationInput,
  type CompleteInspectionFinalizationResult,
  type CreateScheduledTaskInput,
  type CreateScheduledTaskRunInput,
  type InspectionFinalizationAcquireInput,
  type InspectionFinalizationAcquireResult,
  type ListResult,
  type RecordInspectionJudgeAttemptInput,
  type RecoverInspectionConclusionInput,
  type ScheduledTaskListOptions,
  type ScheduledTaskRecord,
  type ScheduledTaskRunEventRecord,
  type ScheduledTaskRunListOptions,
  type ScheduledTaskRunRecord,
  type ScheduledTaskStore,
} from "../../stores/scheduled-task-store.js";

function encodeJson(value: unknown): string {
  return JSON.stringify(value ?? {});
}

function decodeJson<T = Record<string, unknown>>(value: unknown): T {
  if (value == null) return {} as T;
  if (typeof value === "string") {
    if (!value) return {} as T;
    try {
      return JSON.parse(value) as T;
    } catch {
      return {} as T;
    }
  }
  return value as T;
}

function encodeDate(value: string | null | undefined): Date | null {
  return value == null ? null : new Date(value);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date().toISOString();
}

function toIsoOrUndef(value: unknown): string | undefined {
  if (value == null) return undefined;
  return toIso(value);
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

const TaskRowSchema = z.object({
  tenant_id: z.string(),
  task_id: z.string(),
  enterprise_id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  cron_expr: z.string(),
  timezone: z.string(),
  enabled: z.number(),
  task_type: z.enum(["kubernetes", "rainbond_mcp", "prompt"]),
  prompt: z.string(),
  target_context: z.unknown(),
  result_mode: z.enum(["assertion", "report"]).nullable().optional(),
  field_catalog_version: z.string().nullable().optional(),
  field_catalog_snapshot: z.unknown().nullable().optional(),
  assertion_extraction: z.unknown().nullable().optional(),
  inspection_engine_version: z.string().nullable().optional(),
  assertions: z.unknown().nullable().optional(),
  approval_policy: z.unknown().nullable().optional(),
  notification_policy: z
    .enum(["record_only", "always", "attention_required"])
    .default("record_only"),
  concurrency_policy: z.enum(["forbid", "replace", "allow"]),
  timeout_seconds: z.number(),
  created_by: z.string(),
  updated_by: z.string().nullable().optional(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
});

const RunRowSchema = z.object({
  tenant_id: z.string(),
  task_run_id: z.string(),
  task_id: z.string(),
  run_id: z.string().nullable().optional(),
  session_id: z.string().nullable().optional(),
  status: z.enum([
    "pending",
    "running",
    "waiting_approval",
    "completed",
    "failed",
    "cancelled",
    "rejected",
    "skipped",
  ]),
  trigger_type: z.enum(["schedule", "manual_test", "retry"]),
  scheduled_at: z.unknown().nullable().optional(),
  started_at: z.unknown().nullable().optional(),
  finished_at: z.unknown().nullable().optional(),
  actor_snapshot: z.unknown(),
  target_context: z.unknown(),
  input_prompt: z.string(),
  result_mode: z.enum(["assertion", "report"]).nullable().optional(),
  assertions: z.unknown().nullable().optional(),
  field_catalog_version: z.string().nullable().optional(),
  field_catalog_snapshot: z.unknown().nullable().optional(),
  assertion_extraction: z.unknown().nullable().optional(),
  inspection_engine_version: z.string().nullable().optional(),
  inspection_conclusion: z.unknown().nullable().optional(),
  inspection_concluded_at: z.unknown().nullable().optional(),
  inspection_finalization_owner: z.string().nullable().optional(),
  inspection_finalization_started_at: z.unknown().nullable().optional(),
  inspection_judge_attempt_id: z.string().nullable().optional(),
  notification_policy_snapshot: z
    .enum(["record_only", "always", "attention_required"])
    .default("record_only"),
  notification_group_policy_id_snapshot: z.string().nullable().optional(),
  notification_chat_id_snapshot: z.string().nullable().optional(),
  result_summary: z.string().nullable().optional(),
  error_message: z.string().nullable().optional(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
});

const EventRowSchema = z.object({
  tenant_id: z.string(),
  task_run_id: z.string(),
  sequence: z.number(),
  event_type: z.string(),
  event_key: z.string().nullable().optional(),
  event_data: z.unknown().nullable().optional(),
  created_at: z.unknown(),
});

function scheduledTaskRowToRecord(raw: unknown): ScheduledTaskRecord {
  const row = TaskRowSchema.parse(raw);
  const assertions = decodeJson(row.assertions);
  return {
    tenantId: row.tenant_id,
    taskId: row.task_id,
    enterpriseId: row.enterprise_id,
    name: row.name,
    description: row.description ?? undefined,
    cronExpr: row.cron_expr,
    timezone: row.timezone,
    enabled: Number(row.enabled) === 1,
    taskType: row.task_type,
    prompt: row.prompt,
    targetContext: decodeJson<Record<string, unknown>>(row.target_context),
    resultMode: row.result_mode || "assertion",
    fieldCatalogVersion: row.field_catalog_version ?? undefined,
    fieldCatalogSnapshot:
      row.field_catalog_snapshot == null
        ? undefined
        : decodeJson(row.field_catalog_snapshot),
    assertionExtraction:
      row.assertion_extraction == null
        ? undefined
        : decodeJson(row.assertion_extraction),
    inspectionEngineVersion: row.inspection_engine_version ?? undefined,
    assertions: Array.isArray(assertions)
      ? (assertions as ScheduledTaskRecord["assertions"])
      : [],
    approvalPolicy:
      row.approval_policy == null
        ? undefined
        : decodeJson<Record<string, unknown>>(row.approval_policy),
    notificationPolicy: row.notification_policy,
    concurrencyPolicy: row.concurrency_policy,
    timeoutSeconds: Number(row.timeout_seconds),
    createdBy: row.created_by,
    updatedBy: row.updated_by ?? undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function scheduledTaskRunRowToRecord(
  raw: unknown
): ScheduledTaskRunRecord {
  const row = RunRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    taskRunId: row.task_run_id,
    taskId: row.task_id,
    runId: row.run_id ?? undefined,
    sessionId: row.session_id ?? undefined,
    status: row.status,
    triggerType: row.trigger_type,
    scheduledAt: toIsoOrUndef(row.scheduled_at),
    startedAt: toIsoOrUndef(row.started_at),
    finishedAt: toIsoOrUndef(row.finished_at),
    actorSnapshot: decodeJson<Record<string, unknown>>(row.actor_snapshot),
    targetContext: decodeJson<Record<string, unknown>>(row.target_context),
    inputPrompt: row.input_prompt,
    resultMode: row.result_mode || "assertion",
    assertions: Array.isArray(decodeJson(row.assertions))
      ? (decodeJson(row.assertions) as ScheduledTaskRunRecord["assertions"])
      : [],
    fieldCatalogVersion: row.field_catalog_version ?? undefined,
    fieldCatalogSnapshot:
      row.field_catalog_snapshot == null
        ? undefined
        : decodeJson(row.field_catalog_snapshot),
    assertionExtraction:
      row.assertion_extraction == null
        ? undefined
        : decodeJson(row.assertion_extraction),
    inspectionEngineVersion: row.inspection_engine_version ?? undefined,
    inspectionConclusion: row.inspection_conclusion
      ? decodeJson(row.inspection_conclusion)
      : undefined,
    inspectionConcludedAt: toIsoOrUndef(row.inspection_concluded_at),
    inspectionFinalizationOwner: row.inspection_finalization_owner ?? undefined,
    inspectionFinalizationStartedAt: toIsoOrUndef(
      row.inspection_finalization_started_at
    ),
    inspectionJudgeAttemptId: row.inspection_judge_attempt_id ?? undefined,
    notificationPolicySnapshot: row.notification_policy_snapshot,
    notificationGroupPolicyIdSnapshot:
      row.notification_group_policy_id_snapshot ?? undefined,
    notificationChatIdSnapshot: row.notification_chat_id_snapshot ?? undefined,
    resultSummary: row.result_summary ?? undefined,
    errorMessage: row.error_message ?? undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function rowToEvent(raw: unknown): ScheduledTaskRunEventRecord {
  const row = EventRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    taskRunId: row.task_run_id,
    sequence: row.sequence,
    eventType: row.event_type,
    eventKey: row.event_key ?? undefined,
    eventData:
      row.event_data == null
        ? undefined
        : decodeJson<Record<string, unknown>>(row.event_data),
    createdAt: toIso(row.created_at),
  };
}

function scheduledTaskRecordToRowValues(task: ScheduledTaskRecord) {
  return {
    tenant_id: task.tenantId,
    task_id: task.taskId,
    enterprise_id: task.enterpriseId,
    name: task.name,
    description: task.description ?? null,
    cron_expr: task.cronExpr,
    timezone: task.timezone,
    enabled: task.enabled ? 1 : 0,
    task_type: task.taskType,
    prompt: task.prompt,
    target_context: encodeJson(task.targetContext) as never,
    result_mode: task.resultMode || "assertion",
    field_catalog_version: task.fieldCatalogVersion ?? null,
    field_catalog_snapshot: task.fieldCatalogSnapshot
      ? (encodeJson(task.fieldCatalogSnapshot) as never)
      : null,
    assertion_extraction: task.assertionExtraction
      ? (encodeJson(task.assertionExtraction) as never)
      : null,
    inspection_engine_version: task.inspectionEngineVersion ?? null,
    assertions: task.assertions ? (encodeJson(task.assertions) as never) : null,
    approval_policy: task.approvalPolicy
      ? (encodeJson(task.approvalPolicy) as never)
      : null,
    notification_policy: task.notificationPolicy,
    concurrency_policy: task.concurrencyPolicy,
    timeout_seconds: task.timeoutSeconds,
    created_by: task.createdBy,
    updated_by: task.updatedBy ?? null,
    created_at: encodeDate(task.createdAt) as Date,
    updated_at: encodeDate(task.updatedAt) as Date,
  };
}

function scheduledTaskRunRecordToRowValues(
  run: ScheduledTaskRunRecord
) {
  return {
    tenant_id: run.tenantId,
    task_run_id: run.taskRunId,
    task_id: run.taskId,
    run_id: run.runId ?? null,
    session_id: run.sessionId ?? null,
    status: run.status,
    trigger_type: run.triggerType,
    scheduled_at: encodeDate(run.scheduledAt),
    started_at: encodeDate(run.startedAt),
    finished_at: encodeDate(run.finishedAt),
    actor_snapshot: encodeJson(run.actorSnapshot) as never,
    target_context: encodeJson(run.targetContext) as never,
    input_prompt: run.inputPrompt,
    result_mode: run.resultMode || "assertion",
    assertions: run.assertions ? (encodeJson(run.assertions) as never) : null,
    field_catalog_version: run.fieldCatalogVersion ?? null,
    field_catalog_snapshot: run.fieldCatalogSnapshot
      ? (encodeJson(run.fieldCatalogSnapshot) as never)
      : null,
    assertion_extraction: run.assertionExtraction
      ? (encodeJson(run.assertionExtraction) as never)
      : null,
    inspection_engine_version: run.inspectionEngineVersion ?? null,
    inspection_conclusion: run.inspectionConclusion
      ? (encodeJson(run.inspectionConclusion) as never)
      : null,
    inspection_concluded_at: encodeDate(run.inspectionConcludedAt),
    inspection_finalization_owner: run.inspectionFinalizationOwner ?? null,
    inspection_finalization_started_at: encodeDate(
      run.inspectionFinalizationStartedAt
    ),
    inspection_judge_attempt_id: run.inspectionJudgeAttemptId ?? null,
    notification_policy_snapshot: run.notificationPolicySnapshot,
    notification_group_policy_id_snapshot:
      run.notificationGroupPolicyIdSnapshot ?? null,
    notification_chat_id_snapshot: run.notificationChatIdSnapshot ?? null,
    result_summary: run.resultSummary ?? null,
    error_message: run.errorMessage ?? null,
    created_at: encodeDate(run.createdAt) as Date,
    updated_at: encodeDate(run.updatedAt) as Date,
  };
}

export class MysqlScheduledTaskStore implements ScheduledTaskStore {
  constructor(private readonly db: Kysely<Database>) {}

  async createTask(input: CreateScheduledTaskInput): Promise<ScheduledTaskRecord> {
    const task = createScheduledTaskRecord(input);
    await this.db
      .insertInto("copilot_scheduled_task")
      .values(scheduledTaskRecordToRowValues(task))
      .execute();
    return task;
  }

  async updateTask(task: ScheduledTaskRecord): Promise<void> {
    const v = scheduledTaskRecordToRowValues(task);
    await this.db
      .updateTable("copilot_scheduled_task")
      .set({
        enterprise_id: v.enterprise_id,
        name: v.name,
        description: v.description,
        cron_expr: v.cron_expr,
        timezone: v.timezone,
        enabled: v.enabled,
        task_type: v.task_type,
        prompt: v.prompt,
        target_context: v.target_context,
        result_mode: v.result_mode,
        field_catalog_version: v.field_catalog_version,
        field_catalog_snapshot: v.field_catalog_snapshot,
        assertion_extraction: v.assertion_extraction,
        inspection_engine_version: v.inspection_engine_version,
        assertions: v.assertions,
        approval_policy: v.approval_policy,
        notification_policy: v.notification_policy,
        concurrency_policy: v.concurrency_policy,
        timeout_seconds: v.timeout_seconds,
        updated_by: v.updated_by,
        updated_at: v.updated_at,
      })
      .where("tenant_id", "=", task.tenantId)
      .where("task_id", "=", task.taskId)
      .execute();
  }

  async setTaskEnabled(
    tenantId: string,
    taskId: string,
    enabled: boolean,
    updatedBy: string,
    updatedAt: string
  ): Promise<boolean> {
    const result = await this.db
      .updateTable("copilot_scheduled_task")
      .set({
        enabled: enabled ? 1 : 0,
        updated_by: updatedBy,
        updated_at: encodeDate(updatedAt) as Date,
      })
      .where("tenant_id", "=", tenantId)
      .where("task_id", "=", taskId)
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async completeAssertionCompilation(
    task: ScheduledTaskRecord,
    compileRequestId: string
  ): Promise<boolean> {
    const v = scheduledTaskRecordToRowValues(task);
    const result = await this.db
      .updateTable("copilot_scheduled_task")
      .set({
        field_catalog_version: v.field_catalog_version,
        field_catalog_snapshot: v.field_catalog_snapshot,
        assertion_extraction: v.assertion_extraction,
        inspection_engine_version: v.inspection_engine_version,
        assertions: v.assertions,
        updated_by: v.updated_by,
        updated_at: v.updated_at,
      })
      .where("tenant_id", "=", task.tenantId)
      .where("task_id", "=", task.taskId)
      .where(
        sql<boolean>`JSON_UNQUOTE(JSON_EXTRACT(assertion_extraction, '$.status')) = 'compiling'`
      )
      .where(
        sql<boolean>`JSON_UNQUOTE(JSON_EXTRACT(assertion_extraction, '$.compile_request_id')) = ${compileRequestId}`
      )
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async deleteTask(tenantId: string, taskId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("copilot_scheduled_task")
      .where("tenant_id", "=", tenantId)
      .where("task_id", "=", taskId)
      .executeTakeFirst();
    return Number(result.numDeletedRows ?? 0) > 0;
  }

  async getTask(
    tenantId: string,
    taskId: string
  ): Promise<ScheduledTaskRecord | null> {
    const row = await this.db
      .selectFrom("copilot_scheduled_task")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("task_id", "=", taskId)
      .executeTakeFirst();
    return row ? scheduledTaskRowToRecord(row) : null;
  }

  async listTasks(
    tenantId: string,
    options?: ScheduledTaskListOptions
  ): Promise<ListResult<ScheduledTaskRecord>> {
    const { page, pageSize } = normalizePage(options);
    let query = this.db
      .selectFrom("copilot_scheduled_task")
      .selectAll()
      .where("tenant_id", "=", tenantId);
    let countQuery = this.db
      .selectFrom("copilot_scheduled_task")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("tenant_id", "=", tenantId);
    if (typeof options?.enabled === "boolean") {
      query = query.where("enabled", "=", options.enabled ? 1 : 0);
      countQuery = countQuery.where("enabled", "=", options.enabled ? 1 : 0);
    }
    const q = (options?.query || "").trim();
    if (q) {
      query = query.where((eb) =>
        eb.or([
          eb("name", "like", `%${q}%`),
          eb("description", "like", `%${q}%`),
          eb("prompt", "like", `%${q}%`),
        ])
      );
      countQuery = countQuery.where((eb) =>
        eb.or([
          eb("name", "like", `%${q}%`),
          eb("description", "like", `%${q}%`),
          eb("prompt", "like", `%${q}%`),
        ])
      );
    }
    const rows = await query
      .orderBy("updated_at", "desc")
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();
    const count = await countQuery.executeTakeFirst();
    return {
      items: rows.map(scheduledTaskRowToRecord),
      total: Number(count?.count ?? rows.length),
      page,
      pageSize,
    };
  }

  async createRun(
    input: CreateScheduledTaskRunInput
  ): Promise<ScheduledTaskRunRecord> {
    const run = createScheduledTaskRunRecord(input);
    await this.db
      .insertInto("copilot_scheduled_task_run")
      .values(scheduledTaskRunRecordToRowValues(run))
      .execute();
    return run;
  }

  async updateRun(run: ScheduledTaskRunRecord): Promise<void> {
    const v = scheduledTaskRunRecordToRowValues(run);
    await this.db
      .updateTable("copilot_scheduled_task_run")
      .set({
        run_id: v.run_id,
        session_id: v.session_id,
        status: v.status,
        started_at: v.started_at,
        finished_at: v.finished_at,
        actor_snapshot: v.actor_snapshot,
        target_context: v.target_context,
        input_prompt: v.input_prompt,
        result_mode: v.result_mode,
        assertions: v.assertions,
        field_catalog_version: v.field_catalog_version,
        field_catalog_snapshot: v.field_catalog_snapshot,
        assertion_extraction: v.assertion_extraction,
        inspection_engine_version: v.inspection_engine_version,
        inspection_conclusion: v.inspection_conclusion,
        inspection_concluded_at: v.inspection_concluded_at,
        inspection_finalization_owner: v.inspection_finalization_owner,
        inspection_finalization_started_at: v.inspection_finalization_started_at,
        inspection_judge_attempt_id: v.inspection_judge_attempt_id,
        notification_policy_snapshot: v.notification_policy_snapshot,
        notification_group_policy_id_snapshot:
          v.notification_group_policy_id_snapshot,
        notification_chat_id_snapshot: v.notification_chat_id_snapshot,
        result_summary: v.result_summary,
        error_message: v.error_message,
        updated_at: v.updated_at,
      })
      .where("tenant_id", "=", run.tenantId)
      .where("task_run_id", "=", run.taskRunId)
      .execute();
  }

  async getRun(
    tenantId: string,
    taskRunId: string
  ): Promise<ScheduledTaskRunRecord | null> {
    const row = await this.db
      .selectFrom("copilot_scheduled_task_run")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("task_run_id", "=", taskRunId)
      .executeTakeFirst();
    return row ? scheduledTaskRunRowToRecord(row) : null;
  }

  async getRunByRunId(
    tenantId: string,
    runId: string
  ): Promise<ScheduledTaskRunRecord | null> {
    const row = await this.db
      .selectFrom("copilot_scheduled_task_run")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("run_id", "=", runId)
      .executeTakeFirst();
    return row ? scheduledTaskRunRowToRecord(row) : null;
  }

  async listRuns(
    tenantId: string,
    options?: ScheduledTaskRunListOptions
  ): Promise<ListResult<ScheduledTaskRunRecord>> {
    const { page, pageSize } = normalizePage(options);
    let query = this.db
      .selectFrom("copilot_scheduled_task_run")
      .selectAll()
      .where("tenant_id", "=", tenantId);
    let countQuery = this.db
      .selectFrom("copilot_scheduled_task_run")
      .select(({ fn }) => fn.countAll<number>().as("count"))
      .where("tenant_id", "=", tenantId);
    if (options?.taskId) {
      query = query.where("task_id", "=", options.taskId);
      countQuery = countQuery.where("task_id", "=", options.taskId);
    }
    if (options?.status) {
      query = query.where("status", "=", options.status);
      countQuery = countQuery.where("status", "=", options.status);
    }
    const rows = await query
      .orderBy("created_at", "desc")
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();
    const count = await countQuery.executeTakeFirst();
    return {
      items: rows.map(scheduledTaskRunRowToRecord),
      total: Number(count?.count ?? rows.length),
      page,
      pageSize,
    };
  }

  async appendRunEvent(
    event: Omit<ScheduledTaskRunEventRecord, "sequence" | "createdAt">
  ): Promise<ScheduledTaskRunEventRecord> {
    const latest = await this.db
      .selectFrom("copilot_scheduled_task_run_event")
      .select("sequence")
      .where("tenant_id", "=", event.tenantId)
      .where("task_run_id", "=", event.taskRunId)
      .orderBy("sequence", "desc")
      .executeTakeFirst();
    const record: ScheduledTaskRunEventRecord = {
      ...event,
      sequence: Number(latest?.sequence || 0) + 1,
      createdAt: new Date().toISOString(),
    };
    await this.db
      .insertInto("copilot_scheduled_task_run_event")
      .values({
        tenant_id: record.tenantId,
        task_run_id: record.taskRunId,
        sequence: record.sequence,
        event_type: record.eventType,
        event_key: record.eventKey ?? null,
        event_data: record.eventData ? (encodeJson(record.eventData) as never) : null,
        created_at: encodeDate(record.createdAt) as Date,
      })
      .execute();
    return record;
  }

  async listRunEvents(
    tenantId: string,
    taskRunId: string,
    options?: { afterSequence?: number }
  ): Promise<ScheduledTaskRunEventRecord[]> {
    const rows = await this.db
      .selectFrom("copilot_scheduled_task_run_event")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("task_run_id", "=", taskRunId)
      .where("sequence", ">", options?.afterSequence || 0)
      .orderBy("sequence", "asc")
      .execute();
    return rows.map(rowToEvent);
  }

  async beginInspectionFinalization(
    input: InspectionFinalizationAcquireInput
  ): Promise<InspectionFinalizationAcquireResult> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("copilot_scheduled_task_run")
        .selectAll()
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .forUpdate()
        .executeTakeFirst();
      if (!row) return { acquired: false };
      const run = scheduledTaskRunRowToRecord(row);
      if (run.inspectionConclusion) {
        return { acquired: false, existingConclusion: run.inspectionConclusion };
      }
      const event = await trx
        .selectFrom("copilot_scheduled_task_run_event")
        .selectAll()
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .where("event_type", "=", "inspection.conclusion")
        .where("event_key", "=", "inspection.conclusion:inspection-v2")
        .executeTakeFirst();
      if (event) {
        return { acquired: false, recoverableEvent: rowToEvent(event) };
      }
      if (run.inspectionFinalizationOwner) return { acquired: false };
      await trx
        .updateTable("copilot_scheduled_task_run")
        .set({
          inspection_finalization_owner: input.ownerToken,
          inspection_finalization_started_at: encodeDate(input.startedAt),
          updated_at: encodeDate(input.startedAt) as Date,
        })
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .execute();
      return { acquired: true, ownerToken: input.ownerToken };
    });
  }

  async recordInspectionJudgeAttempt(
    input: RecordInspectionJudgeAttemptInput
  ): Promise<boolean> {
    const result = await this.db
      .updateTable("copilot_scheduled_task_run")
      .set({
        inspection_judge_attempt_id: input.judgeAttemptId,
        updated_at: encodeDate(input.updatedAt) as Date,
      })
      .where("tenant_id", "=", input.tenantId)
      .where("task_run_id", "=", input.taskRunId)
      .where("inspection_finalization_owner", "=", input.ownerToken)
      .executeTakeFirst();
    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  async completeInspectionFinalization(
    input: CompleteInspectionFinalizationInput
  ): Promise<CompleteInspectionFinalizationResult> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("copilot_scheduled_task_run")
        .selectAll()
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .forUpdate()
        .executeTakeFirst();
      if (!row) return { completed: false };
      const run = scheduledTaskRunRowToRecord(row);
      if (run.inspectionConclusion) {
        return { completed: false, existingConclusion: run.inspectionConclusion, run };
      }
      if (run.inspectionFinalizationOwner !== input.ownerToken) {
        return { completed: false };
      }

      const existingEvent = await trx
        .selectFrom("copilot_scheduled_task_run_event")
        .selectAll()
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .where("event_key", "=", input.eventKey)
        .executeTakeFirst();
      let event = existingEvent ? rowToEvent(existingEvent) : undefined;
      if (!event) {
        const latest = await trx
          .selectFrom("copilot_scheduled_task_run_event")
          .select("sequence")
          .where("tenant_id", "=", input.tenantId)
          .where("task_run_id", "=", input.taskRunId)
          .orderBy("sequence", "desc")
          .executeTakeFirst();
        event = {
          tenantId: input.tenantId,
          taskRunId: input.taskRunId,
          sequence: Number(latest?.sequence || 0) + 1,
          eventType: "inspection.conclusion",
          eventKey: input.eventKey,
          eventData: input.eventData || {
            finalization_id: input.eventKey,
            conclusion: input.conclusion,
          },
          createdAt: input.concludedAt,
        };
        await trx
          .insertInto("copilot_scheduled_task_run_event")
          .values({
            tenant_id: event.tenantId,
            task_run_id: event.taskRunId,
            sequence: event.sequence,
            event_type: event.eventType,
            event_key: event.eventKey ?? null,
            event_data: event.eventData
              ? (encodeJson(event.eventData) as never)
              : null,
            created_at: encodeDate(event.createdAt) as Date,
          })
          .execute();
      }
      await trx
        .updateTable("copilot_scheduled_task_run")
        .set({
          inspection_conclusion: encodeJson(input.conclusion) as never,
          inspection_concluded_at: encodeDate(input.concludedAt),
          inspection_finalization_owner: null,
          inspection_finalization_started_at: null,
          updated_at: encodeDate(input.concludedAt) as Date,
        })
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .execute();
      const updated = await trx
        .selectFrom("copilot_scheduled_task_run")
        .selectAll()
        .where("tenant_id", "=", input.tenantId)
        .where("task_run_id", "=", input.taskRunId)
        .executeTakeFirst();
      return {
        completed: true,
        run: updated ? scheduledTaskRunRowToRecord(updated) : undefined,
        event,
      };
    });
  }

  async recoverInspectionConclusionFromEvent(
    input: RecoverInspectionConclusionInput
  ): Promise<ScheduledTaskRunRecord | null> {
    const now = input.concludedAt;
    await this.db
      .updateTable("copilot_scheduled_task_run")
      .set({
        inspection_conclusion: encodeJson(input.conclusion) as never,
        inspection_concluded_at: encodeDate(input.concludedAt),
        inspection_finalization_owner: null,
        inspection_finalization_started_at: null,
        updated_at: encodeDate(now) as Date,
      })
      .where("tenant_id", "=", input.tenantId)
      .where("task_run_id", "=", input.taskRunId)
      .where("inspection_conclusion", "is", null)
      .execute();
    return this.getRun(input.tenantId, input.taskRunId);
  }
}
