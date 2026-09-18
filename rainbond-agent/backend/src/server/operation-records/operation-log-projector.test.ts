import { describe, expect, it } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import { createInMemoryOperationRecordStore } from "../stores/operation-record-store.js";
import type { RunRecord } from "../stores/run-store.js";
import { OperationLogProjector } from "./operation-log-projector.js";

const actor: RequestActor = {
  tenantId: "tenant-1",
  userId: "u-1",
  username: "admin",
  sourceSystem: "rainbond-ui",
  roles: ["enterprise_admin"],
  enterpriseId: "eid-1",
};

const run: RunRecord = {
  tenantId: "tenant-1",
  sessionId: "cs-1",
  runId: "run-1",
  messageText: "创建两个组件",
  status: "running",
  startedAt: "2026-07-09T01:00:00.000Z",
};

describe("OperationLogProjector", () => {
  it("does not create an operation record for a user question/run alone", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.createForRun({
      actor,
      run,
      context: { enterprise_id: "eid-1", region_name: "rainbond" },
    });

    const logs = await store.listLogs("tenant-1");
    expect(logs.total).toBe(0);
  });

  it("creates one operation record for each approval action in the same run", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent(
      {
        type: "approval.requested",
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        sequence: 1,
        timestamp: "2026-07-09T01:01:00.000Z",
        data: {
          approval_id: "ap-create",
          skill_id: "rainbond_create_component",
          tool_call_id: "call-create",
          description: "创建组件 api",
          risk: "medium",
          scope: "component",
          requested_by: "u-1",
          requested_username: "admin",
          enterprise_id: "eid-1",
        },
      },
      { enterprise_id: "eid-1", region_name: "rainbond", team_name: "team-a" }
    );
    await projector.projectEvent(
      {
        type: "approval.requested",
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-1",
        sequence: 2,
        timestamp: "2026-07-09T01:02:00.000Z",
        data: {
          approval_id: "ap-delete",
          skill_id: "rainbond_delete_component",
          tool_call_id: "call-delete",
          description: "删除组件 web",
          risk: "high",
          scope: "component",
          requested_by: "u-1",
          requested_username: "admin",
          enterprise_id: "eid-1",
        },
      },
      { enterprise_id: "eid-1", region_name: "rainbond", team_name: "team-a" }
    );

    const logs = await store.listLogs("tenant-1", { pageSize: 10 });
    expect(logs.total).toBe(2);
    expect(logs.items.map((item) => item.operationContent).sort()).toEqual([
      "删除 web 组件",
      "新增 api 组件",
    ]);
    expect(logs.items.every((item) => item.operationType === "组件级操作")).toBe(
      true
    );
    expect(logs.items.every((item) => item.question === undefined)).toBe(true);

    const createDetail = await store.getDetail("tenant-1", "op_ap-create");
    expect(createDetail?.log.status).toBe("waiting_approval");
    expect(createDetail?.log.approvalCount).toBe(1);
    expect(createDetail?.traces[0]).toMatchObject({
      eventType: "approval_requested",
      approvalId: "ap-create",
      toolCallId: "call-create",
      approvalStatus: "pending",
    });
  });

  it("records automatic approval mode only when the approval request is eligible", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent(
      {
        type: "approval.requested",
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-auto",
        sequence: 1,
        timestamp: "2026-07-20T01:01:00.000Z",
        data: {
          approval_id: "ap-auto",
          skill_id: "rainbond_restart_component",
          tool_call_id: "call-auto",
          description: "重启组件 api",
          risk: "medium",
          scope: "component",
          requested_by: "u-1",
          requested_username: "admin",
          source: "scheduled_task",
          source_system: "scheduled_task",
          approval_mode: "auto",
          auto_approval_eligible: true,
        },
      },
      { source: "scheduled_task" }
    );
    await projector.projectEvent(
      {
        type: "approval.requested",
        tenantId: "tenant-1",
        sessionId: "cs-1",
        runId: "run-auto",
        sequence: 2,
        timestamp: "2026-07-20T01:02:00.000Z",
        data: {
          approval_id: "ap-manual",
          skill_id: "rainbond_delete_component",
          tool_call_id: "call-manual",
          description: "删除组件 api",
          risk: "high",
          scope: "component",
          requested_by: "u-1",
          requested_username: "admin",
          source: "scheduled_task",
          source_system: "scheduled_task",
          approval_mode: "auto",
          auto_approval_eligible: false,
        },
      },
      { source: "scheduled_task" }
    );

    const autoDetail = await store.getDetail("tenant-1", "op_ap-auto");
    const manualDetail = await store.getDetail("tenant-1", "op_ap-manual");
    expect(autoDetail?.traces[0]).toMatchObject({
      approvalId: "ap-auto",
      approvalMode: "auto",
    });
    expect(manualDetail?.traces[0]).toMatchObject({
      approvalId: "ap-manual",
      approvalMode: "manual",
    });

    const list = await store.listLogs("tenant-1", {
      source: "scheduled_task",
      pageSize: 10,
    });
    expect(list.stats.approvals).toEqual({ total: 2, manual: 1, auto: 1 });
    expect(list.approvalSummaries["op_ap-auto"]).toEqual({
      total: 1,
      manual: 0,
      auto: 1,
    });

    const autoList = await store.listLogs("tenant-1", {
      source: "scheduled_task",
      approvalMode: "auto",
      pageSize: 10,
    });
    expect(autoList.total).toBe(1);
    expect(autoList.items[0].operationId).toBe("op_ap-auto");
  });

  it("records a Feishu manual approval in the shared operation log", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);
    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-feishu",
      sequence: 1,
      timestamp: "2026-07-22T01:00:00.000Z",
      data: {
        approval_id: "ap-feishu",
        skill_id: "rainbond_restart_component",
        description: "重启组件",
        risk: "medium",
        source_system: "feishu",
        requested_by: "u-1",
      },
    });
    await projector.projectEvent({
      type: "approval.resolved",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-feishu",
      sequence: 2,
      timestamp: "2026-07-22T01:01:00.000Z",
      data: {
        approval_id: "ap-feishu",
        status: "approved",
        decision_source: "feishu_once",
        resolved_by: "u-1",
        auto_approved: false,
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-feishu");
    expect(detail?.log.source).toBe("feishu");
    expect(detail?.traces[1]).toMatchObject({
      decisionSource: "feishu_once",
      resolvedBy: "u-1",
    });
    expect(detail?.traces[1].approvalPolicyId).toBeUndefined();
    expect(detail?.traces[1].approvalMode).toBe("manual");

    const list = await store.listLogs("tenant-1", {
      source: "feishu",
      approvalMode: "manual",
      pageSize: 10,
    });
    expect(list.items).toHaveLength(1);
    expect(list.approvalSummaries["op_ap-feishu"]).toEqual({
      total: 1,
      manual: 1,
      auto: 0,
    });
  });

  it("keeps human operation content when projecting the approved MCP call", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-1",
      sequence: 1,
      timestamp: "2026-07-09T01:01:00.000Z",
      data: {
        approval_id: "ap-app",
        skill_id: "rainbond_create_app",
        tool_call_id: "call-app",
        input: { app_name: "demo" },
        description: "创建应用 demo",
        risk: "medium",
        scope: "team",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });
    await projector.projectEvent({
      type: "chat.trace",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-1",
      sequence: 2,
      timestamp: "2026-07-09T01:02:00.000Z",
      data: {
        tool_call_id: "call-app",
        tool_name: "rainbond_create_app",
        input: { app_name: "demo" },
        output: {
          isError: false,
          structuredContent: {
            app_id: 1,
            result_ref: {
              kind: "app",
              team_name: "team-a",
              team_alias: "测试团队",
              region_name: "rainbond",
              app_id: 1,
              app_name: "demo",
            },
          },
        },
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-app");
    expect(detail?.log.operationType).toBe("应用级操作");
    expect(detail?.log.operationContent).toBe("新增 demo 应用");
    expect(detail?.log.status).toBe("completed");
    expect(detail?.log.targetContext).toMatchObject({
      team_name: "team-a",
      team_alias: "测试团队",
      region_name: "rainbond",
      app_id: 1,
      app_name: "demo",
    });
    expect(detail?.traces.find((trace) => trace.eventType === "tool_call_finished")).toMatchObject({
      approvalId: "ap-app",
      approvalStatus: "approved",
      outputSummary: expect.any(String),
    });
  });

  it("keeps created app name for later component operations in the same run", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-app-component",
      sequence: 1,
      timestamp: "2026-07-09T01:01:00.000Z",
      data: {
        approval_id: "ap-app",
        skill_id: "rainbond_create_app",
        tool_call_id: "call-app",
        input: { app_name: "test-xu" },
        description: "创建应用 test-xu",
        risk: "medium",
        scope: "team",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });
    await projector.projectEvent({
      type: "chat.trace",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-app-component",
      sequence: 2,
      timestamp: "2026-07-09T01:02:00.000Z",
      data: {
        tool_call_id: "call-app",
        tool_name: "rainbond_create_app",
        input: { app_name: "test-xu" },
        output: {
          isError: false,
          structuredContent: {
            app_id: 779,
            result_ref: {
              kind: "app",
              team_name: "team-a",
              region_name: "rainbond",
              app_id: 779,
              app_name: "test-xu",
            },
          },
        },
      },
    });
    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-app-component",
      sequence: 3,
      timestamp: "2026-07-09T01:03:00.000Z",
      data: {
        approval_id: "ap-component",
        skill_id: "rainbond_create_component_from_image",
        tool_call_id: "call-component",
        input: { app_id: 779, service_cname: "nginx" },
        description: "创建组件 nginx",
        risk: "medium",
        scope: "component",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });
    await projector.projectEvent({
      type: "chat.trace",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-app-component",
      sequence: 4,
      timestamp: "2026-07-09T01:04:00.000Z",
      data: {
        tool_call_id: "call-component",
        tool_name: "rainbond_create_component_from_image",
        input: { app_id: 779, service_cname: "nginx" },
        output: {
          isError: false,
          structuredContent: {
            result_ref: {
              kind: "service",
              team_name: "team-a",
              region_name: "rainbond",
              app_id: 779,
              service_id: "svc-nginx",
              service_alias: "grnginx",
              service_cname: "nginx",
            },
          },
        },
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-component");
    expect(detail?.log.operationType).toBe("组件级操作");
    expect(detail?.log.targetContext).toMatchObject({
      app_id: 779,
      app_name: "test-xu",
      group_name: "test-xu",
      service_cname: "nginx",
    });
  });

  it("uses the rainbond-ui MCP label mapping plus target arguments for operation content", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-1",
      sequence: 1,
      timestamp: "2026-07-09T01:01:00.000Z",
      data: {
        approval_id: "ap-storage",
        skill_id: "rainbond_manage_component_storage",
        tool_call_id: "call-storage",
        input: {
          operation: "update",
          service_cname: "api",
          service_alias: "grapi",
          service_id: "svc-api",
        },
        description: "修改组件 api 的存储配置",
        risk: "medium",
        scope: "component",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-storage");
    expect(detail?.log.operationType).toBe("组件级操作");
    expect(detail?.log.operationContent).toBe("修改 api 的存储配置");
    expect(detail?.log.targetContext).toMatchObject({
      service_cname: "api",
      service_alias: "grapi",
      service_id: "svc-api",
    });
    expect(detail?.traces[0]).toMatchObject({
      eventType: "approval_requested",
      outputSummary: "更新组件存储",
      inputJson: {
        operation: "update",
        service_cname: "api",
        service_alias: "grapi",
        service_id: "svc-api",
      },
    });
  });

  it("records Kubernetes operations with textual namespace kind and name context", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-kube",
      sequence: 1,
      timestamp: "2026-07-09T01:01:00.000Z",
      data: {
        approval_id: "ap-kube-create",
        skill_id: "rainbond_kube_create_resource",
        tool_call_id: "call-kube-create",
        input: {
          region_name: "rainbond",
          namespace: "default",
          manifest: {
            kind: "Deployment",
            metadata: { name: "kube-ops-smoke-test" },
          },
        },
        description: "创建 Kubernetes Deployment kube-ops-smoke-test",
        risk: "medium",
        scope: "enterprise",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-kube-create");
    expect(detail?.log.operationType).toBe("平台级操作");
    expect(detail?.log.operationContent).toBe(
      "在 rainbond 集群的 default 命名空间中，新增 Deployment kube-ops-smoke-test"
    );
    expect(detail?.log.targetContext).toMatchObject({
      resource_scope: "kubernetes",
      region_name: "rainbond",
      namespace: "default",
      kind: "Deployment",
      name: "kube-ops-smoke-test",
    });
  });

  it("merges Kubernetes execution output context without creating navigation refs", async () => {
    const store = createInMemoryOperationRecordStore();
    const projector = new OperationLogProjector(store);

    await projector.projectEvent({
      type: "approval.requested",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-kube-patch",
      sequence: 1,
      timestamp: "2026-07-09T01:01:00.000Z",
      data: {
        approval_id: "ap-kube-patch",
        skill_id: "rainbond_kube_patch_resource",
        tool_call_id: "call-kube-patch",
        input: {
          context_id: "rainbond",
          namespace: "rbd-plugins",
          kind: "Deployment",
          name: "rainbond-agent-api",
          patch: { spec: { replicas: 1 } },
        },
        description: "修改 Kubernetes rbd-plugins/Deployment/rainbond-agent-api",
        risk: "high",
        scope: "enterprise",
        requested_by: "u-1",
        requested_username: "admin",
      },
    });
    await projector.projectEvent({
      type: "chat.trace",
      tenantId: "tenant-1",
      sessionId: "cs-1",
      runId: "run-kube-patch",
      sequence: 2,
      timestamp: "2026-07-09T01:02:00.000Z",
      data: {
        tool_call_id: "call-kube-patch",
        tool_name: "rainbond_kube_patch_resource",
        input: {
          context_id: "rainbond",
          namespace: "rbd-plugins",
          kind: "Deployment",
          name: "rainbond-agent-api",
          patch: { spec: { replicas: 1 } },
        },
        output: {
          context_id: "rainbond",
          namespace: "rbd-plugins",
          kind: "Deployment",
          name: "rainbond-agent-api",
          output_summary: {
            metadata: { name: "rainbond-agent-api", namespace: "rbd-plugins" },
            kind: "Deployment",
          },
        },
      },
    });

    const detail = await store.getDetail("tenant-1", "op_ap-kube-patch");
    expect(detail?.log.operationContent).toBe(
      "在 rainbond 集群的 rbd-plugins 命名空间中，修改 Deployment rainbond-agent-api"
    );
    expect(detail?.log.targetContext).toMatchObject({
      resource_scope: "kubernetes",
      context_id: "rainbond",
      namespace: "rbd-plugins",
      kind: "Deployment",
      name: "rainbond-agent-api",
    });
    expect(detail?.log.targetContext).not.toHaveProperty("app_id");
    expect(detail?.log.targetContext).not.toHaveProperty("service_id");
  });
});

it('preserves AI instance identity separately from team scope for chat approvals', async () => {
  const store = createInMemoryOperationRecordStore();
  const projector = new OperationLogProjector(store);
  await projector.projectEvent({type: 'approval.requested', tenantId: 'tenant-1', sessionId: 'cs-1', runId: 'run-1', sequence: 1, timestamp: '2026-09-09T09:25:00.000Z', data: {
    approval_id: 'ai-create', skill_id: 'rainbond_create_ai_engine_instance', scope: 'team',
    input: {team_name: 'default', region_name: 'rainbond', instance_name: 'qwen3-1.7b-gpu', model_key: 'modelscope:Qwen/Qwen3-1.7B'},
  }}, {team_name: 'default', team_display_name: 'admin 工作空间'});
  const logs = await store.listLogs('tenant-1');
  expect(logs.items[0].operationContent).toBe('创建 qwen3-1.7b-gpu 模型实例');
  expect(logs.items[0].targetContext).toMatchObject({model_key: 'modelscope:Qwen/Qwen3-1.7B', instance_name: 'qwen3-1.7b-gpu', operation_descriptor: {resource_type: 'ai_engine_instance', scope: 'team'}});
});
