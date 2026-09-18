import { describe, expect, it } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import {
  createInMemoryOperationRecordStore,
  createOperationLogRecord,
  createOperationTraceRecord,
} from "../../../src/server/stores/operation-record-store";
import {
  createInMemoryRunStore,
  createRunRecord,
} from "../../../src/server/stores/run-store";
import type { RequestActor } from "../../../src/shared/types";

const adminActor: RequestActor = {
  tenantId: "tenant-1",
  userId: "u-1",
  username: "admin",
  sourceSystem: "rainbond-ui",
  roles: ["enterprise_admin"],
  enterpriseId: "eid-1",
};

describe("operation record API", () => {
  it("fills detail conversation message from the triggering run", async () => {
    const runStore = createInMemoryRunStore();
    const operationRecordStore = createInMemoryOperationRecordStore();
    await runStore.create(
      createRunRecord({
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        messageText: "帮我创建 nginx 组件并打开外部访问",
      })
    );
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        operationId: "op-1",
        userId: "u-1",
        username: "admin",
        source: "chat",
        operationType: "组件级操作",
        operationContent: "新增 nginx 组件",
        status: "completed",
        risk: "medium",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      runStore,
      operationRecordStore,
    });

    const response = await controller.getOperationRecord({
      actor: adminActor,
      params: { operationId: "op-1" },
    });

    expect(response.data.operation.question).toBe(
      "帮我创建 nginx 组件并打开外部访问"
    );
  });

  it("returns operation record statistics for filtered logs", async () => {
    const operationRecordStore = createInMemoryOperationRecordStore();
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        operationId: "op-manual",
        userId: "u-1",
        source: "chat",
        operationType: "组件级操作",
        status: "waiting_approval",
        risk: "medium",
        approvalCount: 1,
        createdAt: "2026-07-20T01:00:00.000Z",
      })
    );
    await operationRecordStore.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-manual",
        operationId: "op-manual",
        runId: "run-1",
        sequence: 1,
        eventType: "approval_requested",
        approvalId: "ap-manual",
        approvalStatus: "pending",
        approvalMode: "manual",
      })
    );
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "cs-2",
        runId: "run-2",
        operationId: "op-auto",
        userId: "u-1",
        source: "scheduled_task",
        operationType: "组件级操作",
        status: "completed",
        risk: "medium",
        approvalCount: 1,
        createdAt: "2026-07-20T02:00:00.000Z",
      })
    );
    await operationRecordStore.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-auto",
        operationId: "op-auto",
        runId: "run-2",
        sequence: 1,
        eventType: "approval_requested",
        approvalId: "ap-auto",
        approvalStatus: "pending",
        approvalMode: "auto",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      operationRecordStore,
    });

    const response = await controller.listOperationRecords({
      actor: adminActor,
      query: { page: "1", page_size: "1" },
    });

    expect(response.data).toHaveLength(1);
    expect(response.data[0].approval_summary).toEqual({
      total: 1,
      manual: 0,
      auto: 1,
    });
    expect(response.meta.total).toBe(2);
    expect(response.meta.stats).toEqual({
      approvals: { total: 2, manual: 1, auto: 1 },
      sources: {
        chat: 1,
        scheduled_task: 1,
        scheduled_task_test: 0,
        feishu: 0,
        rainskills_cli: 0,
      },
    });

    const autoResponse = await controller.listOperationRecords({
      actor: adminActor,
      query: { approval_mode: "auto", page: "1", page_size: "10" },
    });
    expect(autoResponse.meta.total).toBe(1);
    expect(autoResponse.data[0].operation_id).toBe("op-auto");
    expect(autoResponse.data[0].approval_summary).toEqual({
      total: 1,
      manual: 0,
      auto: 1,
    });
  });

  it("returns readable context and execution tree in detail", async () => {
    const runStore = createInMemoryRunStore();
    const operationRecordStore = createInMemoryOperationRecordStore();
    await runStore.create(
      createRunRecord({
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        messageText: "重启 api 组件",
      })
    );
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        operationId: "op-1",
        userId: "u-1",
        username: "admin",
        source: "chat",
        operationType: "组件级操作",
        operationContent: "重启 api 组件",
        targetContext: {
          region_name: "rainbond",
          team_alias: "测试团队",
          app_name: "demo",
          service_cname: "api",
        },
        status: "completed",
        risk: "medium",
      })
    );
    await operationRecordStore.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-approval",
        operationId: "op-1",
        runId: "run-1",
        sequence: 1,
        eventType: "approval_requested",
        skillId: "rainbond_restart_component",
        toolCallId: "call-1",
        approvalId: "ap-1",
        approvalStatus: "pending",
        approvalMode: "manual",
        outputSummary: "重启组件",
      })
    );
    await operationRecordStore.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "trace-tool",
        operationId: "op-1",
        runId: "run-1",
        sequence: 2,
        eventType: "tool_call_finished",
        toolName: "rainbond_restart_component",
        toolCallId: "call-1",
        approvalId: "ap-1",
        approvalStatus: "approved",
        outputSummary: "重启成功",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      runStore,
      operationRecordStore,
    });

    const response = await controller.getOperationRecord({
      actor: adminActor,
      params: { operationId: "op-1" },
    });

    expect(response.data.context_view).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "集群与团队",
          items: expect.arrayContaining([
            { label: "集群", key: "region_name", value: "rainbond" },
            { label: "团队", key: "team_name", value: "测试团队" },
          ]),
        }),
        expect.objectContaining({
          title: "应用与组件",
          items: expect.arrayContaining([
            { label: "应用", key: "app_name", value: "demo" },
            { label: "组件", key: "component_name", value: "api" },
          ]),
        }),
      ])
    );
    expect(response.data.execution_tree.nodes).toHaveLength(1);
    expect(response.data.execution_tree.nodes[0]).toMatchObject({
      id: "call-1",
      type: "mcp_call",
      approval: {
        approval_id: "ap-1",
        mode: "manual",
      },
      result: {
        event_type: "tool_call_finished",
        summary: "重启成功",
      },
    });
    expect(response.data.operation.approval_summary).toEqual({
      total: 1,
      manual: 1,
      auto: 0,
    });
  });

  it("returns RainSkills identity separately from confirmation when snapshot is unavailable", async () => {
    const operationRecordStore = createInMemoryOperationRecordStore();
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "rs-session-1",
        runId: "rs-run-1",
        operationId: "rs-operation-1",
        userId: "u-1",
        username: "admin",
        enterpriseId: "eid-1",
        source: "rainskills_cli",
        operationType: "rainbond_manage_component_envs",
        operationContent: JSON.stringify({ envs: [{ name: "LOG_LEVEL", value: "info" }] }),
        targetContext: { service_cname: "demo-api" },
        status: "completed",
        risk: "medium",
      })
    );
    await operationRecordStore.appendTrace(
      createOperationTraceRecord({
        tenantId: "tenant-1",
        traceId: "rs-trace-1",
        operationId: "rs-operation-1",
        runId: "rs-run-1",
        sequence: 1,
        eventType: "skill_selected",
        skillId: "rainbond-app-assistant",
        rootSkillId: "rainbond-app-assistant",
        skillProfile: "cli",
        skillVersion: "2.2.0",
        skillRevision: "revision-1",
        skillDigest: "a".repeat(64),
        skillBundleDigest: "b".repeat(64),
        skillProvenance: "installed_manifest",
        confirmationType: "rainskills_cli",
        outputSummary: "rainbond-app-assistant",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      operationRecordStore,
      rainskillsAuditClient: {
        getSnapshot: async () => null,
      } as never,
    });

    const response = await controller.getOperationRecord({
      actor: adminActor,
      params: { operationId: "rs-operation-1" },
    });

    expect(response.data.confirmation).toEqual({ type: "rainskills_cli" });
    expect(response.data.operation.operation_type).toBe("组件级操作");
    expect(response.data.operation.operation_content).toBe("修改 demo-api 的环境变量");
    expect(response.data.approvals).toEqual([]);
    expect(response.data.skills).toEqual([
      expect.objectContaining({
        skill_id: "rainbond-app-assistant",
        root_skill_id: "rainbond-app-assistant",
        profile: "cli",
        package_version: "2.2.0",
        content_sha256: "a".repeat(64),
        content: null,
        content_available: false,
      }),
    ]);

    const conversationApprovalResponse = await controller.listOperationRecords({
      actor: adminActor,
      query: { approval_mode: "conversation", page: "1", page_size: "10" },
    });
    expect(conversationApprovalResponse.meta.total).toBe(1);
    expect(conversationApprovalResponse.data[0].operation_id).toBe("rs-operation-1");

    const unboundResponse = await controller.listOperationRecords({
      actor: { ...adminActor, enterpriseId: undefined },
      query: { page: "1", page_size: "10" },
    });
    expect(unboundResponse.meta.total).toBe(0);
  });

  it("replaces stored component ids with the resolved component name for RainSkills list and detail", async () => {
    const operationRecordStore = createInMemoryOperationRecordStore();
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "rs-session-resolved",
        runId: "rs-run-resolved",
        operationId: "rs-operation-resolved",
        userId: "u-1",
        username: "admin",
        enterpriseId: "eid-1",
        source: "rainskills_cli",
        operationType: "组件级操作",
        operationContent: "删除 eb41f90bfafd646e34a6b9da07bc321f 的环境变量",
        targetContext: {
          service_id: "eb41f90bfafd646e34a6b9da07bc321f",
          service_alias: "gr0ab12c",
          service_cname: "demo-2048",
        },
        status: "completed",
        risk: "medium",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      operationRecordStore,
    });

    const list = await controller.listOperationRecords({
      actor: adminActor,
      query: { page: "1", page_size: "10" },
    });
    const detail = await controller.getOperationRecord({
      actor: adminActor,
      params: { operationId: "rs-operation-resolved" },
    });

    expect(list.data[0].operation_content).toBe("删除 demo-2048 的环境变量");
    expect(detail.data.operation.operation_content).toBe("删除 demo-2048 的环境变量");
    expect(detail.data.operation.target_context).toMatchObject({
      service_id: "eb41f90bfafd646e34a6b9da07bc321f",
      service_alias: "gr0ab12c",
      service_cname: "demo-2048",
    });
  });

  it("repairs legacy AI Engine CLI operation content in list and detail responses", async () => {
    const operationRecordStore = createInMemoryOperationRecordStore();
    await operationRecordStore.createLog(
      createOperationLogRecord({
        tenantId: "tenant-1",
        sessionId: "rs-session-ai",
        runId: "rs-run-ai",
        operationId: "rs-operation-ai",
        userId: "u-1",
        username: "admin",
        enterpriseId: "eid-1",
        source: "rainskills_cli",
        operationType: "团队级操作",
        operationContent: "删除 ai engine instance",
        targetContext: {
          team_name: "admin",
          instance_id: "inst-1",
          operation_descriptor: {
            schema: "rainskills.audit-operation.v1",
            effect: "destructive",
            action: "delete_ai_engine_instance",
            resource_type: "ai_engine_instance",
            scope: "team",
            target_mode: "none",
            targets: [],
          },
        },
        status: "completed",
        risk: "high",
      })
    );
    const controller = createCopilotController({
      llmClient: null,
      operationRecordStore,
    });

    const list = await controller.listOperationRecords({
      actor: adminActor,
      query: { page: "1", page_size: "10" },
    });
    const detail = await controller.getOperationRecord({
      actor: adminActor,
      params: { operationId: "rs-operation-ai" },
    });

    expect(list.data[0].operation_content).toBe("删除 inst-1 模型实例");
    expect(detail.data.operation.operation_content).toBe("删除 inst-1 模型实例");
    expect(list.data[0].operation_type).toBe("团队级操作");
    expect(list.data[0].risk).toBe("high");
  });
});
