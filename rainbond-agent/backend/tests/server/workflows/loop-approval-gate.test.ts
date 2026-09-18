// @vitest-environment node
import { describe, expect, it } from "vitest";
import { evaluateLoopMcpApproval } from "../../../src/server/workflows/loop-approval-gate";

describe("evaluateLoopMcpApproval", () => {
  it("treats unknown (read-only) tool names as not requiring approval", () => {
    const decision = evaluateLoopMcpApproval("rainbond_get_component_summary");
    expect(decision.requiresApproval).toBe(false);
    expect(decision.policy).toBeNull();
  });

  it("flags mutating tools whose policy disallows direct execution", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_manage_component_dependency",
      { service_id: "svc-api" }
    );
    expect(decision.requiresApproval).toBe(true);
    expect(decision.policy?.scope).toBe("component");
    expect(decision.policy?.riskLevel).toBe("medium");
  });

  it("does not require approval for policies that allow direct execution", () => {
    const decision = evaluateLoopMcpApproval("rainbond_check_yaml_app");
    expect(decision.requiresApproval).toBe(false);
    expect(decision.policy?.allowDirectExecution).toBe(true);
  });

  it("interpolates {component} from service_id when building the message", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_manage_component_envs",
      { service_id: "svc-api" }
    );
    expect(decision.message).toContain("svc-api");
  });

  it("interpolates {app} from the resolved app display name before app_id", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_delete_app",
      { app_id: 42, group_name: "中文应用" }
    );
    expect(decision.message).toBe("删除应用 中文应用，该操作可能不可逆");
  });

  it("describes replace_build_envs as a build source change", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_manage_component_envs",
      { operation: "replace_build_envs", service_cname: "backend-api" }
    );
    expect(decision.requiresApproval).toBe(true);
    expect(decision.message).toBe("修改组件 backend-api 的构建源");
  });

  it("interpolates {action} for rainbond_operate_app", () => {
    const decision = evaluateLoopMcpApproval("rainbond_operate_app", {
      action: "restart",
    });
    expect(decision.message).toContain("restart");
  });

  it("interpolates {template} from app_model_name for template installation", () => {
    const decision = evaluateLoopMcpApproval("rainbond_install_app_model", {
      app_model_name: "MySQL",
    });
    expect(decision.message).toBe("安装模板 MySQL");
  });

  it("leaves placeholders intact when args do not supply a value", () => {
    const decision = evaluateLoopMcpApproval("rainbond_manage_component_envs", {});
    expect(decision.message).toContain("{component}");
  });

  it("does not require approval for operation=summary on a multi-mode manage_* tool", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_manage_component_dependency",
      { service_id: "svc-api", operation: "summary" }
    );
    expect(decision.requiresApproval).toBe(false);
    // policy is still attached so callers can introspect, but the gate is open.
    expect(decision.policy?.name).toBe("rainbond_manage_component_dependency");
  });

  it("still requires approval for write operations on the same tool", () => {
    const decision = evaluateLoopMcpApproval(
      "rainbond_manage_component_dependency",
      { service_id: "svc-api", operation: "add", dep_service_id: "svc-pg" }
    );
    expect(decision.requiresApproval).toBe(true);
  });

  it("treats list/get/show/query as read", () => {
    for (const op of ["list", "get", "show", "query", "describe", "inspect"]) {
      const decision = evaluateLoopMcpApproval(
        "rainbond_manage_component_envs",
        { operation: op }
      );
      expect(decision.requiresApproval).toBe(false);
    }
  });
});
