import { describe, expect, it } from "vitest";
import { createInMemoryApprovalStore, createApprovalRecord } from "./approval-store.js";
import { createInMemoryScheduledTaskStore } from "./scheduled-task-store.js";

describe("scheduled task store", () => {
  it("updates only the enabled state", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "compiling",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件状态",
      enabled: true,
      assertionExtraction: { status: "compiling" },
      assertions: [],
      createdBy: "admin",
    });

    await expect(
      store.setTaskEnabled(
        "shared",
        task.taskId,
        false,
        "admin",
        new Date().toISOString()
      )
    ).resolves.toBe(true);
    await expect(store.getTask("shared", task.taskId)).resolves.toMatchObject({
      enabled: false,
      assertions: [],
      assertionExtraction: { status: "compiling" },
    });
  });

  it("atomically completes only the current assertion compilation", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "original",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件状态",
      enabled: false,
      assertionExtraction: {
        status: "compiling",
        compile_request_id: "compile-current",
        requested_enabled: true,
      },
      createdBy: "admin",
    });
    await store.updateTask({
      ...task,
      name: "edited while compiling",
      assertionExtraction: {
        ...task.assertionExtraction!,
        requested_enabled: false,
      },
    });
    const completion = {
      ...task,
      enabled: true,
      assertions: [],
      assertionExtraction: { status: "unresolved" as const },
      updatedAt: new Date().toISOString(),
    };

    await expect(
      store.completeAssertionCompilation(completion, "compile-stale")
    ).resolves.toBe(false);
    await expect(
      store.completeAssertionCompilation(completion, "compile-current")
    ).resolves.toBe(true);
    await expect(store.getTask("shared", task.taskId)).resolves.toMatchObject({
      name: "edited while compiling",
      enabled: false,
      assertionExtraction: { status: "unresolved" },
    });
  });

  it("persists task runs and ordered run events", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "pod smoke",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "list pods",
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
    });

    await store.appendRunEvent({
      tenantId: "shared",
      taskRunId: run.taskRunId,
      eventType: "task_run.started",
      eventData: { ok: true },
    });
    await store.appendRunEvent({
      tenantId: "shared",
      taskRunId: run.taskRunId,
      eventType: "task_run.completed",
      eventData: { ok: true },
    });

    const events = await store.listRunEvents("shared", run.taskRunId);
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(events.map((event) => event.eventType)).toEqual([
      "task_run.started",
      "task_run.completed",
    ]);
    expect(task.notificationPolicy).toBe("record_only");
    expect(run.notificationPolicySnapshot).toBe("record_only");
  });

  it("snapshots the notification policy for each run", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "notify failures",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查组件状态",
      notificationPolicy: "attention_required",
      createdBy: "admin",
    });
    const run = await store.createRun({
      tenantId: "shared",
      taskId: task.taskId,
      triggerType: "manual_test",
      actorSnapshot: { user_id: "admin" },
      targetContext: {},
      inputPrompt: task.prompt,
      notificationPolicySnapshot: task.notificationPolicy,
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });

    await store.updateTask({
      ...task,
      notificationPolicy: "record_only",
      updatedAt: new Date().toISOString(),
    });

    expect((await store.getRun("shared", run.taskRunId))?.notificationPolicySnapshot).toBe(
      "attention_required"
    );
    expect(await store.getRun("shared", run.taskRunId)).toMatchObject({
      notificationGroupPolicyIdSnapshot: "group-policy-1",
      notificationChatIdSnapshot: "oc_group_1",
    });
  });

  it("persists scheduled task run inspection snapshot fields", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "disk check",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查磁盘是否超过 80%",
      targetContext: { region_name: "rainbond" },
      resultMode: "assertion",
      fieldCatalogVersion: "2026-07-17",
      assertions: [
        {
          schema_version: 1,
          field_catalog_version: "2026-07-17",
          assertion_id: "ast_disk",
          subject: "cluster",
          field: "node.disk.usage_percent",
          metric_key: "node.disk.usage_percent",
          quantifier: "max",
          operator: "lte",
          expected: 80,
          severity: "high",
          severity_policy: "critical",
          confidence: "high",
          extraction_confidence: "high",
          source: "rule",
          description: "节点磁盘使用率应不超过 80%",
        },
      ],
      createdBy: "admin",
    });

    const run = await store.createRun({
      tenantId: "shared",
      taskId: task.taskId,
      triggerType: "manual_test",
      actorSnapshot: { user_id: "admin" },
      targetContext: task.targetContext,
      inputPrompt: task.prompt,
      resultMode: task.resultMode,
      assertions: task.assertions,
      fieldCatalogVersion: task.fieldCatalogVersion,
    });

    await store.updateRun({
      ...run,
      status: "completed",
      inspectionConclusion: {
        status: "abnormal",
        label: "异常",
        confidence: "high",
        reason: "磁盘超过阈值。",
        handoffAction: "handle_issue",
        handoffLabel: "让 AI 处理",
        evidence: [],
        decisionSource: "deterministic",
      },
      inspectionConcludedAt: "2026-07-17T08:00:00.000Z",
    });

    const saved = await store.getRun("shared", run.taskRunId);
    expect(saved).toMatchObject({
      resultMode: "assertion",
      fieldCatalogVersion: "2026-07-17",
      assertions: [expect.objectContaining({ assertion_id: "ast_disk" })],
      inspectionConclusion: expect.objectContaining({
        status: "abnormal",
        decisionSource: "deterministic",
      }),
      inspectionConcludedAt: "2026-07-17T08:00:00.000Z",
    });
  });

  it("persists inspection finalization owner and judge attempt fields", async () => {
    const store = createInMemoryScheduledTaskStore();
    const task = await store.createTask({
      tenantId: "shared",
      enterpriseId: "eid-1",
      name: "disk check",
      cronExpr: "0 9 * * *",
      taskType: "kubernetes",
      prompt: "检查磁盘是否超过 80%",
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
    });

    const acquired = await store.beginInspectionFinalization({
      tenantId: "shared",
      taskRunId: run.taskRunId,
      ownerToken: "owner-a",
      startedAt: "2026-07-20T00:00:00.000Z",
    });
    const recorded = await store.recordInspectionJudgeAttempt({
      tenantId: "shared",
      taskRunId: run.taskRunId,
      ownerToken: "owner-a",
      judgeAttemptId: "ij-1",
      updatedAt: "2026-07-20T00:00:01.000Z",
    });

    expect(acquired.acquired).toBe(true);
    expect(recorded).toBe(true);
    await expect(
      store.beginInspectionFinalization({
        tenantId: "shared",
        taskRunId: run.taskRunId,
        ownerToken: "owner-b",
        startedAt: "2026-07-20T00:00:02.000Z",
      })
    ).resolves.toMatchObject({ acquired: false });
    const saved = await store.getRun("shared", run.taskRunId);
    expect(saved).toMatchObject({
      inspectionFinalizationOwner: "owner-a",
      inspectionFinalizationStartedAt: "2026-07-20T00:00:00.000Z",
      inspectionJudgeAttemptId: "ij-1",
    });
  });

  it("lists only scheduled task approvals when requested", async () => {
    const store = createInMemoryApprovalStore();
    await store.create(
      createApprovalRecord({
        approvalId: "ap_chat",
        tenantId: "shared",
        sessionId: "s1",
        runId: "r1",
        skillId: "rainbond_kube_delete_resource",
        description: "chat delete",
        risk: "high",
        requestedBy: "u1",
      })
    );
    await store.create(
      createApprovalRecord({
        approvalId: "ap_task",
        tenantId: "shared",
        sessionId: "s2",
        runId: "r2",
        skillId: "rainbond_kube_delete_resource",
        description: "task delete",
        risk: "high",
        requestedBy: "scheduled:tr1",
        source: "scheduled_task_test",
        taskId: "task1",
        taskRunId: "tr1",
      })
    );

    const result = await store.list("shared", {
      sources: ["scheduled_task", "scheduled_task_test"],
    });
    expect(result.items.map((item) => item.approvalId)).toEqual(["ap_task"]);
  });
});
