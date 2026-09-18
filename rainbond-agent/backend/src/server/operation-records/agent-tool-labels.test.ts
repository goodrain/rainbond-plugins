import { describe, expect, it } from "vitest";
import { formatOperationContent, formatToolLabel } from "./agent-tool-labels.js";

describe("formatToolLabel", () => {
  it("renders Kubernetes MCP tools with Chinese labels", () => {
    expect(formatToolLabel("rainbond_kube_list_resources")).toBe(
      "查询 Kubernetes 资源"
    );
    expect(formatToolLabel("rainbond_kube_describe_resource")).toBe(
      "查看 Kubernetes 资源详情"
    );
    expect(formatToolLabel("rainbond_kube_get_logs")).toBe(
      "查看 Kubernetes 日志"
    );
    expect(formatToolLabel("rainbond_kube_delete_resource")).toBe(
      "删除 Kubernetes 资源"
    );
  });

  it.each([
    ["rainbond_install_platform_plugin", "安装平台插件"],
    ["rainbond_create_ai_engine_model_download", "下载 AI 模型"],
    ["rainbond_delete_ai_engine_team_model", "删除 AI 模型"],
    ["rainbond_create_ai_engine_instance", "创建 AI 模型实例"],
    ["rainbond_update_ai_engine_instance_state", "更新 AI 模型实例状态"],
    ["rainbond_delete_ai_engine_instance", "删除 AI 模型实例"],
  ])("renders %s with a localized audit label", (toolName, expected) => {
    expect(formatToolLabel(toolName)).toBe(expected);
  });

  it.each([
    [
      "rainbond_install_platform_plugin",
      { plugin_id: "rainbond-ai-engine", team_name: "admin" },
      "安装 rainbond-ai-engine 平台插件",
    ],
    [
      "rainbond_create_ai_engine_model_download",
      { modelscope_model: "Qwen/Qwen3-8B", team_name: "admin" },
      "下载 Qwen/Qwen3-8B 模型",
    ],
    [
      "rainbond_delete_ai_engine_team_model",
      { model_key: "modelscope:Qwen/Qwen3-8B", team_name: "admin" },
      "删除 modelscope:Qwen/Qwen3-8B 模型",
    ],
    [
      "rainbond_create_ai_engine_instance",
      { model_key: "modelscope:Qwen/Qwen3-8B", team_name: "admin" },
      "创建 modelscope:Qwen/Qwen3-8B 模型实例",
    ],
    [
      "rainbond_create_ai_engine_instance",
      { instance_name: "qwen-prod", model_key: "modelscope:Qwen/Qwen3-8B", team_name: "admin" },
      "创建 qwen-prod 模型实例",
    ],
    [
      "rainbond_update_ai_engine_instance_state",
      { instance_id: "inst-1", target_state: "Running", team_name: "admin" },
      "启动 inst-1 模型实例",
    ],
    [
      "rainbond_update_ai_engine_instance_state",
      { instance_id: "inst-1", target_state: "Stopped", team_name: "admin" },
      "停止 inst-1 模型实例",
    ],
    [
      "rainbond_delete_ai_engine_instance",
      { instance_id: "inst-1", team_name: "admin" },
      "删除 inst-1 模型实例",
    ],
  ])("formats %s with its real safe target", (toolName, input, expected) => {
    const content = formatOperationContent({ toolName, input });
    expect(content).toBe(expected);
    expect(content).not.toContain("admin 工作空间");
    expect(content).not.toMatch(/ai engine/i);
  });
});
