import { describe, expect, it } from "vitest";
import {
  createInMemoryOperationRecordStore,
  createOperationLogRecord,
} from "../stores/operation-record-store.js";
import type { RainSkillsAuditEvent } from "./rainskills-audit-client.js";
import {
  projectRainSkillsAuditEvent,
  RainSkillsAuditImporter,
} from "./rainskills-audit-importer.js";

function auditEvent(eventId = "event-1"): RainSkillsAuditEvent {
  return {
    schema: "rainskills.operation.v1" as const,
    event_id: eventId,
    event_type: "operation_started" as const,
    occurred_at: "2026-08-18T01:00:00.000Z",
    operation: {
      operation_id: "op-1", enterprise_id: "e1", user_id: "u1", username: "admin",
      deploy_client: "codex", tool_name: "rainbond_create_app", operation_class: "write",
      risk: "medium" as const, scope: "team", arguments_digest: "a".repeat(64),
      input_json: {},
      target_context: { app_id: 7 }, confirmation_type: "rainskills_cli" as const,
      status: "executing" as const, output_summary: null, error_code: null, error_message: null,
      started_at: "2026-08-18T01:00:00.000Z", finished_at: null,
    },
    skill: { id: "rainbond-fullstack-bootstrap", root_skill_id: "rainbond-app-assistant",
      profile: "cli" as const, package_version: "1.0.0", source_revision: null,
      content_sha256: "b".repeat(64), bundle_sha256: "c".repeat(64),
      provenance: "client_manifest_verified" },
  };
}

describe("RainSkillsAuditImporter", () => {
  it("interprets legacy offset-less Console timestamps as Asia/Shanghai", () => {
    const event = auditEvent();
    event.occurred_at = "2026-08-19T17:55:00";
    event.operation.started_at = "2026-08-19T17:55:00";
    event.operation.finished_at = "2026-08-19T17:55:01";

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.createdAt).toBe("2026-08-19T09:55:00.000Z");
    expect(projected.log.finishedAt).toBe("2026-08-19T09:55:01.000Z");
    expect(projected.traces[0].createdAt).toBe("2026-08-19T09:55:00.000Z");
  });

  it("preserves the instant carried by new explicit Asia/Shanghai timestamps", () => {
    const event = auditEvent();
    event.occurred_at = "2026-08-19T17:55:00+08:00";
    event.operation.started_at = "2026-08-19T17:55:00+08:00";

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.createdAt).toBe("2026-08-19T09:55:00.000Z");
    expect(projected.traces[0].createdAt).toBe("2026-08-19T09:55:00.000Z");
  });

  it("keeps mixed-source ordering chronological after legacy timestamp normalization", async () => {
    const store = createInMemoryOperationRecordStore();
    const event = auditEvent();
    event.occurred_at = "2026-08-19T17:55:00";
    event.operation.started_at = "2026-08-19T17:55:00";
    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);
    await store.importExternalAuditBatch({
      tenantId: "shared",
      enterpriseId: "e1",
      source: "rainskills_cli",
      logs: [projected.log],
      traces: projected.traces,
      nextCursor: 1,
    });
    await store.createLog(createOperationLogRecord({
      tenantId: "shared",
      sessionId: "chat-session",
      runId: "chat-run",
      userId: "u1",
      source: "chat",
      operationType: "组件级操作",
      status: "completed",
      createdAt: "2026-08-19T10:00:00.000Z",
    }));

    const result = await store.listLogs("shared", { pageSize: 10 });

    expect(result.items.map((item) => item.source)).toEqual(["chat", "rainskills_cli"]);
  });

  it.each([
    ["start", "启动"],
    ["stop", "关闭"],
    ["restart", "重启"],
  ])("renders a single component runtime %s from server semantics", (action, actionText) => {
    const event = auditEvent();
    event.operation.tool_name = "rainbond_operate_app";
    event.operation.scope = "component";
    event.operation.input_json = { action, service_ids: ["service-long-id"] };
    event.operation.operation_descriptor = {
      schema: "rainskills.audit-operation.v1",
      effect: "write",
      action,
      resource_type: "component_runtime",
      scope: "component",
      target_mode: "single",
      targets: [{
        type: "component", id: "service-long-id",
        navigation_id: "gr-demo", name: "demo-2048",
      }],
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe("组件级操作");
    expect(projected.log.operationContent).toBe(`${actionText} demo-2048 组件`);
    expect(projected.log.targetContext).toMatchObject({
      service_id: "service-long-id", service_alias: "gr-demo", service_cname: "demo-2048",
    });
  });

  it("renders multiple component targets as an app-scoped operation", () => {
    const event = auditEvent();
    event.operation.tool_name = "rainbond_operate_app";
    event.operation.scope = "app";
    event.operation.operation_descriptor = {
      schema: "rainskills.audit-operation.v1", effect: "write", action: "restart",
      resource_type: "component_runtime", scope: "app", target_mode: "multiple",
      targets: [
        { type: "component", id: "service-1", navigation_id: "gr-one", name: "one" },
        { type: "component", id: "service-2", navigation_id: "gr-two", name: "two" },
      ],
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe("应用级操作");
    expect(projected.log.operationContent).toBe("对 2 个组件执行重启操作");
    expect(projected.log.targetContext?.operation_descriptor).toEqual(
      event.operation.operation_descriptor
    );
  });

  it("renders an omitted service_ids call as all components in the target app", () => {
    const event = auditEvent();
    event.operation.tool_name = "rainbond_operate_app";
    event.operation.scope = "app";
    event.operation.target_context = { app_id: 801, app_name: "demo-app" };
    event.operation.operation_descriptor = {
      schema: "rainskills.audit-operation.v1", effect: "write", action: "start",
      resource_type: "component_runtime", scope: "app", target_mode: "all", targets: [],
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe("应用级操作");
    expect(projected.log.operationContent).toBe("启动 demo-app 应用的全部组件");
  });

  it.each([
    ["rainbond_manage_component_envs", "component_env", "remove", "删除", "环境变量"],
    ["rainbond_manage_component_connection_envs", "component_connection_env", "patch_scope", "修改", "连接信息"],
    ["rainbond_manage_component_ports", "component_port", "open_outer", "启用", "端口配置"],
    ["rainbond_manage_component_storage", "component_storage", "delete_volume", "删除", "存储配置"],
    ["rainbond_manage_component_autoscaler", "component_autoscaler", "create_rule", "新增", "伸缩策略"],
    ["rainbond_manage_component_probe", "component_probe", "edit", "修改", "探针配置"],
    ["rainbond_manage_component_dependency", "component_dependency", "add_reverse", "新增", "依赖关系"],
  ])("renders the actual %s subresource action from server semantics", (
    toolName,
    resourceType,
    action,
    verb,
    resourceLabel
  ) => {
    const event = auditEvent();
    event.operation.tool_name = toolName;
    event.operation.scope = "component";
    event.operation.input_json = { operation: action, service_id: "service-long-id" };
    event.operation.operation_descriptor = {
      schema: "rainskills.audit-operation.v1",
      effect: "write",
      action,
      resource_type: resourceType,
      scope: "component",
      target_mode: "single",
      targets: [{
        type: "component", id: "service-long-id",
        navigation_id: "gr-demo", name: "demo-2048",
      }],
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe("组件级操作");
    expect(projected.log.operationContent).toBe(`${verb} demo-2048 的${resourceLabel}`);
  });

  it("projects the server-owned scope and a concise operation description", () => {
    const event = auditEvent();
    event.operation.tool_name = "rainbond_manage_component_envs";
    event.operation.scope = "component";
    event.operation.target_context = {
      service_id: "service-1",
      service_alias: "gr-demo-api",
      service_cname: "demo-api",
    };
    event.operation.input_json = {
      operation: "update",
      service_id: "service-1",
      service_cname: "demo-api",
      envs: [{ name: "LOG_LEVEL", value: "info" }],
    };
    event.operation.status = "succeeded";
    event.operation.output_summary = JSON.stringify({
      envs: [{ name: "LOG_LEVEL", value: "info" }],
      service_id: "service-1",
    });

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe("组件级操作");
    expect(projected.log.operationContent).toBe("修改 demo-api 的环境变量");
    expect(projected.log.operationContent).not.toContain("LOG_LEVEL");
    expect(projected.log.targetContext).toMatchObject({
      service_id: "service-1",
      service_alias: "gr-demo-api",
      service_cname: "demo-api",
    });
    expect(projected.traces.find((trace) => trace.eventType === "operation_started")?.inputJson)
      .toEqual(event.operation.input_json);
  });

  it.each([
    [
      "rainbond_install_platform_plugin",
      "enterprise",
      "medium",
      "platform_plugin",
      { plugin_id: "rainbond-ai-engine", region_name: "rainbond" },
      "平台级操作",
      "安装 rainbond-ai-engine 平台插件",
    ],
    [
      "rainbond_create_ai_engine_model_download",
      "team",
      "medium",
      "ai_engine_model",
      { team_name: "admin", modelscope_model: "Qwen/Qwen3-8B" },
      "团队级操作",
      "下载 Qwen/Qwen3-8B 模型",
    ],
    [
      "rainbond_delete_ai_engine_team_model",
      "team",
      "high",
      "ai_engine_model",
      { team_name: "admin", model_key: "modelscope:Qwen/Qwen3-8B" },
      "团队级操作",
      "删除 modelscope:Qwen/Qwen3-8B 模型",
    ],
    [
      "rainbond_create_ai_engine_instance",
      "team",
      "medium",
      "ai_engine_instance",
      { team_name: "admin", instance_name: "qwen-prod", model_key: "modelscope:Qwen/Qwen3-8B" },
      "团队级操作",
      "创建 qwen-prod 模型实例",
    ],
    [
      "rainbond_update_ai_engine_instance_state",
      "team",
      "medium",
      "ai_engine_instance_runtime",
      { team_name: "admin", instance_id: "inst-1", target_state: "Stopped" },
      "团队级操作",
      "停止 inst-1 模型实例",
    ],
    [
      "rainbond_delete_ai_engine_instance",
      "team",
      "high",
      "ai_engine_instance",
      { team_name: "admin", instance_id: "inst-1" },
      "团队级操作",
      "删除 inst-1 模型实例",
    ],
  ])("projects localized CLI audit content for %s", (
    toolName,
    scope,
    risk,
    resourceType,
    input,
    expectedType,
    expectedContent
  ) => {
    const event = auditEvent();
    event.operation.tool_name = toolName;
    event.operation.scope = scope;
    event.operation.risk = risk as "medium" | "high";
    event.operation.input_json = input;
    event.operation.target_context = input;
    event.operation.operation_descriptor = {
      schema: "rainskills.audit-operation.v1",
      effect: risk === "high" ? "destructive" : "write",
      action: toolName.replace(/^rainbond_/, ""),
      resource_type: resourceType,
      scope: scope as "enterprise" | "team",
      target_mode: "none",
      targets: [],
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationType).toBe(expectedType);
    expect(projected.log.operationContent).toBe(expectedContent);
    expect(projected.log.operationContent).not.toContain("admin 工作空间");
    expect(projected.log.operationContent).not.toMatch(/ai engine/i);
    expect(projected.log.risk).toBe(risk);
  });

  it.each([
    ["rainbond_manage_component_envs", "环境变量"],
    ["rainbond_manage_component_ports", "端口配置"],
    ["rainbond_manage_component_storage", "存储配置"],
    ["rainbond_manage_component_probe", "探针配置"],
    ["rainbond_manage_component_dependency", "依赖关系"],
    ["rainbond_manage_component_connection_envs", "连接信息"],
  ])("keeps delete semantics scoped to the managed component resource for %s", (
    toolName,
    resourceLabel
  ) => {
    const event = auditEvent();
    event.operation.tool_name = toolName;
    event.operation.scope = "component";
    event.operation.target_context = {
      service_id: "eb41f90bfafd646e34a6b9da07bc321f",
      service_alias: "gr0ab12c",
      service_cname: "demo-2048",
    };
    event.operation.input_json = {
      operation: "delete",
      service_id: "eb41f90bfafd646e34a6b9da07bc321f",
      env_id: "env-1",
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.operationContent).toBe(`删除 demo-2048 的${resourceLabel}`);
    expect(projected.log.operationContent).not.toContain("删除 demo-2048 组件");
  });

  it("projects deterministic records without approvals and survives replay", async () => {
    const store = createInMemoryOperationRecordStore();
    const event = auditEvent();
    const client = {
      listEvents: async (_enterpriseId: string, cursor: number) => cursor === 0
        ? { data: [{ cursor: 1, event }], nextCursor: 1, hasMore: false }
        : { data: [], nextCursor: 1, hasMore: false },
    };
    const importer = new RainSkillsAuditImporter(store, client as never);
    await importer.syncEnterprise("shared", "e1");
    await importer.syncEnterprise("shared", "e1");
    const list = await store.listLogs("shared", { source: "rainskills_cli" });
    expect(list.items[0].source).toBe("rainskills_cli");
    expect(list.items[0].approvalCount).toBe(0);
    const detail = await store.getDetail("shared", list.items[0].operationId);
    expect(detail?.traces).toHaveLength(2);
    expect(detail?.traces.some((trace) => trace.eventType === "skill_selected")).toBe(true);
    expect(detail?.traces.filter((trace) => trace.externalEventId === "event-1")).toHaveLength(1);
  });

  it("continues a paginated import after the request budget and cancels cleanly", async () => {
    const store = createInMemoryOperationRecordStore();
    const cursors: number[] = [];
    const client = {
      listEvents: async (_enterpriseId: string, cursor: number) => {
        cursors.push(cursor);
        if (cursor === 0) {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return {
            data: [{ cursor: 1, event: auditEvent("event-page-1") }],
            nextCursor: 1,
            hasMore: true,
          };
        }
        return { data: [], nextCursor: 1, hasMore: false };
      },
    };
    const importer = new RainSkillsAuditImporter(store, client as never);

    await importer.syncEnterprise("shared", "e1", 10);
    await new Promise((resolve) => setTimeout(resolve, 30));
    importer.stop();

    expect(cursors).toEqual([0, 1]);
    expect(await store.getExternalAuditCursor("shared", "e1")).toBe(1);
  });

  it("redacts external target context and bounds imported diagnostic text", () => {
    const event = {
      schema: "rainskills.operation.v1" as const,
      event_id: "event-sensitive",
      event_type: "operation_failed" as const,
      occurred_at: "2026-08-18T01:00:00.000Z",
      operation: {
        operation_id: "op-sensitive",
        enterprise_id: "e1",
        user_id: "u1",
        username: "admin",
        deploy_client: "codex",
        tool_name: "rainbond_create_app",
        operation_class: "write",
        risk: "medium" as const,
        scope: "team",
        arguments_digest: "a".repeat(64),
        input_json: {
          app_name: "demo",
          password: "plain-text-secret",
        },
        target_context: {
          password: "plain-text-secret",
          nested: { api_key: "another-secret", app_id: 7 },
          kubernetes: { kind: "Secret", data: { token: "encoded-secret" } },
        },
        confirmation_type: "rainskills_cli" as const,
        status: "failed" as const,
        output_summary: "x".repeat(3_000),
        error_code: "failed",
        error_message: "y".repeat(3_000),
        started_at: "2026-08-18T01:00:00.000Z",
        finished_at: "2026-08-18T01:00:01.000Z",
      },
      skill: null,
    };

    const projected = projectRainSkillsAuditEvent("shared", "e1", 1, event);

    expect(projected.log.targetContext).toEqual({
      password: "***REDACTED***",
      nested: { api_key: "***REDACTED***", app_id: 7 },
      kubernetes: { kind: "Secret", data: "***REDACTED***" },
    });
    expect(projected.log.operationContent).toBe("新增 demo 应用");
    expect(projected.log.operationContent).not.toContain("plain-text-secret");
    expect(projected.traces[0].outputSummary).toHaveLength(2_048);
    expect(projected.traces[0].errorMessage).toHaveLength(2_048);
  });

  it("does not import a page whose cursor moves backwards", async () => {
    const store = createInMemoryOperationRecordStore();
    await store.importExternalAuditBatch({
      tenantId: "shared",
      enterpriseId: "e1",
      source: "rainskills_cli",
      logs: [],
      traces: [],
      nextCursor: 5,
    });
    const client = {
      listEvents: async () => ({ data: [], nextCursor: 4, hasMore: false }),
    };
    const importer = new RainSkillsAuditImporter(store, client as never);

    await importer.syncEnterprise("shared", "e1");

    expect(await store.getExternalAuditCursor("shared", "e1")).toBe(5);
  });
});
