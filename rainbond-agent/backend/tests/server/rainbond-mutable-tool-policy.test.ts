// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  evaluateMutableToolApproval,
  getMutableToolPolicy,
  MUTABLE_TOOL_POLICY_LIST,
} from "../../src/server/integrations/rainbond-mcp/mutable-tool-policy";

describe("rainbond mutable tool policy", () => {
  it("contains a complete policy list for all 70 visible approval-controlled tools", () => {
    expect(MUTABLE_TOOL_POLICY_LIST).toHaveLength(70);

    const uniqueNames = new Set(MUTABLE_TOOL_POLICY_LIST.map((item) => item.name));
    expect(uniqueNames.size).toBe(70);
  });

  it("marks direct-execution tools as not requiring approval", () => {
    const policy = getMutableToolPolicy("rainbond_check_yaml_app");

    expect(policy).toMatchObject({
      name: "rainbond_check_yaml_app",
      scope: "app",
      riskLevel: "low",
      allowDirectExecution: true,
    });

    expect(
      evaluateMutableToolApproval("rainbond_check_yaml_app", {})
    ).toMatchObject({
      requiresApproval: false,
      risk: "low",
    });
  });

  it("marks destructive tools as approval-required and reuses the configured approval message", () => {
    const decision = evaluateMutableToolApproval("rainbond_delete_component", {
      service_cname: "frontend-ui",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      scope: "component",
      scopeLabel: "组件级",
      risk: "high",
      riskLabel: "危险",
      reason: "删除组件 frontend-ui，该操作可能不可逆",
    });
  });

  it("marks medium-risk configuration changes as approval-required but not destructive", () => {
    const decision = evaluateMutableToolApproval("rainbond_manage_component_envs", {
      service_cname: "backend-api",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      scope: "component",
      risk: "medium",
      reason: "修改组件 backend-api 的环境变量",
    });
  });

  it("describes replace_build_envs as changing the component build source", () => {
    const decision = evaluateMutableToolApproval("rainbond_manage_component_envs", {
      operation: "replace_build_envs",
      service_cname: "backend-api",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      scope: "component",
      risk: "medium",
      reason: "修改组件 backend-api 的构建源",
    });
  });

  it("marks update_component_build_source as a component build source mutation", () => {
    const decision = evaluateMutableToolApproval("rainbond_update_component_build_source", {
      service_cname: "backend-api",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      scope: "component",
      risk: "medium",
      reason: "修改组件 backend-api 的构建源",
    });
  });

  it("prefers the template app name over the market name for install-app-model approvals", () => {
    const decision = evaluateMutableToolApproval("rainbond_install_app_model", {
      source: "cloud",
      market_name: "RainbondMarket",
      app_model_id: "cloud-model-mysql",
      app_model_name: "MySQL",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      scope: "app",
      risk: "medium",
      reason: "安装模板 MySQL",
    });
  });

  it("classifies enterprise write operations with enterprise scope metadata", () => {
    const policy = getMutableToolPolicy("rainbond_delete_region");

    expect(policy).toMatchObject({
      name: "rainbond_delete_region",
      scope: "enterprise",
      riskLevel: "high",
      allowDirectExecution: false,
    });

    expect(
      evaluateMutableToolApproval("rainbond_update_region", {
        region_name: "production-region",
        desc: "agent",
      })
    ).toMatchObject({
      requiresApproval: true,
      scope: "enterprise",
      scopeLabel: "企业级",
      risk: "medium",
      riskLabel: "警告",
      reason: "将集群 production-region 的简介修改为 agent",
    });
  });

  it("downgrades operate_app to medium for non-destructive actions on a single component", () => {
    const decision = evaluateMutableToolApproval("rainbond_operate_app", {
      action: "restart",
      service_ids: ["svc-1"],
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      risk: "medium",
      riskLabel: "警告",
      reason: "重启组件 svc-1",
    });
  });

  it("uses the resolved component cname for single-component operate_app approvals", () => {
    const decision = evaluateMutableToolApproval("rainbond_operate_app", {
      action: "deploy",
      service_ids: ["8fdb9afbcad20fe091a9511c6fedca04"],
      service_cname: "前端服务",
      service_alias: "gr-frontend",
    });

    expect(decision).toMatchObject({
      requiresApproval: true,
      risk: "medium",
      riskLabel: "警告",
      reason: "部署组件 前端服务",
    });
  });

  it("classifies operate_app stop as medium (recoverable runtime change, not deletion)", () => {
    expect(
      evaluateMutableToolApproval("rainbond_operate_app", {
        action: "stop",
        service_ids: ["svc-1"],
      })
    ).toMatchObject({ risk: "medium", riskLabel: "警告" });

    expect(
      evaluateMutableToolApproval("rainbond_operate_app", {
        action: "stop",
        service_ids: ["svc-1", "svc-2"],
      })
    ).toMatchObject({ risk: "medium", riskLabel: "警告" });
  });

  it("classifies batched restart/deploy as medium (same risk band as single-target)", () => {
    const decision = evaluateMutableToolApproval("rainbond_operate_app", {
      action: "restart",
      service_ids: ["svc-1", "svc-2"],
    });

    expect(decision).toMatchObject({ risk: "medium", riskLabel: "警告" });
  });

  it("scopes operate_app to component only when targeting a single service", () => {
    expect(
      evaluateMutableToolApproval("rainbond_operate_app", {
        action: "restart",
        service_ids: ["svc-1"],
      })
    ).toMatchObject({ scope: "component", scopeLabel: "组件级" });
  });

  it("scopes operate_app to app for batch targets and for whole-app calls", () => {
    expect(
      evaluateMutableToolApproval("rainbond_operate_app", {
        action: "restart",
        service_ids: ["svc-1", "svc-2"],
      })
    ).toMatchObject({ scope: "app", scopeLabel: "应用级" });

    expect(
      evaluateMutableToolApproval("rainbond_operate_app", {
        action: "stop",
      })
    ).toMatchObject({ scope: "app", scopeLabel: "应用级" });
  });

  it("classifies deploy/build/upgrade as medium, not high", () => {
    expect(
      getMutableToolPolicy("rainbond_build_component")?.riskLevel
    ).toBe("medium");
    expect(
      getMutableToolPolicy("rainbond_upgrade_app")?.riskLevel
    ).toBe("medium");
    expect(
      getMutableToolPolicy("rainbond_deploy_app_upgrade_record")?.riskLevel
    ).toBe("medium");
    expect(
      getMutableToolPolicy("rainbond_install_app_model")?.riskLevel
    ).toBe("medium");
  });

  it("classifies share-workflow tools as low risk (state-machine flow, not runtime mutation)", () => {
    for (const tool of [
      "rainbond_start_app_share_event",
      "rainbond_submit_app_share_info",
      "rainbond_complete_app_share",
      "rainbond_giveup_app_share",
      "rainbond_create_app_share_record",
    ]) {
      expect(getMutableToolPolicy(tool)?.riskLevel).toBe("low");
    }
  });

  it("reserves high risk for delete-class tools only", () => {
    for (const tool of [
      "rainbond_delete_app",
      "rainbond_delete_component",
      "rainbond_delete_region",
      "rainbond_delete_app_share_record",
      "rainbond_delete_app_version_snapshot",
      "rainbond_delete_app_version_rollback_record",
      "rainbond_kube_delete_resource",
    ]) {
      expect(getMutableToolPolicy(tool)?.riskLevel).toBe("high");
    }
  });

  it("classifies Kubernetes mutation tools by recoverability", () => {
    for (const tool of [
      "rainbond_kube_restart_workload",
      "rainbond_kube_scale_workload",
      "rainbond_kube_patch_resource",
    ]) {
      expect(getMutableToolPolicy(tool)).toMatchObject({
        scope: "enterprise",
        riskLevel: "medium",
        allowDirectExecution: false,
      });
    }

    expect(getMutableToolPolicy("rainbond_kube_delete_resource")).toMatchObject({
      scope: "enterprise",
      riskLevel: "high",
      allowDirectExecution: false,
    });
    expect(getMutableToolPolicy("rainbond_kube_exec_diagnostic")).toMatchObject({
      scope: "enterprise",
      riskLevel: "high",
      allowDirectExecution: false,
    });
  });

  it("executes structured Kubernetes dry-runs without approval but approves the real repair", () => {
    expect(evaluateMutableToolApproval("rainbond_kube_manage_rollout", {
      context_id: "prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
      operation: "restart",
      dry_run: true,
    })).toMatchObject({ requiresApproval: false, risk: "low" });

    expect(evaluateMutableToolApproval("rainbond_kube_manage_rollout", {
      context_id: "prod",
      namespace: "default",
      kind: "Deployment",
      name: "web",
      operation: "restart",
      precheck_hash: "precheck",
    })).toMatchObject({ requiresApproval: true, risk: "medium" });
  });

  it("classifies close/rollback as medium (recoverable, not deletion)", () => {
    for (const tool of [
      "rainbond_close_apps",
      "rainbond_rollback_app_upgrade_record",
      "rainbond_rollback_app_version_snapshot",
    ]) {
      expect(getMutableToolPolicy(tool)?.riskLevel).toBe("medium");
    }
  });

  it("treats summary-style sub-operations on mutable component tools as low-risk direct execution", () => {
    expect(
      evaluateMutableToolApproval("rainbond_manage_component_ports", {
        operation: "summary",
        service_cname: "backend-api",
      })
    ).toMatchObject({
      requiresApproval: false,
      risk: "low",
    });

    expect(
      evaluateMutableToolApproval("rainbond_manage_component_probe", {
        operation: "get",
        service_cname: "backend-api",
      })
    ).toMatchObject({
      requiresApproval: false,
      risk: "low",
    });
  });
});
