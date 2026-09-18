// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  filterMutableMcpToolsForActor,
} from "../../src/server/runtime/server-llm-executor";
import {
  filterReadOnlyMcpTools,
  isReadOnlyMcpToolName,
} from "../../src/server/integrations/rainbond-mcp/query-tools";
import {
  evaluateMutableToolApproval,
  getMutableToolPolicy,
} from "../../src/server/integrations/rainbond-mcp/mutable-tool-policy";
import {
  resolveToolTimeout,
} from "../../src/server/integrations/rainbond-mcp/tool-timeouts";
import type { McpToolDefinition } from "../../src/server/integrations/rainbond-mcp/types";

const mutable = [
  ["rainbond_install_platform_plugin", "enterprise", "medium"],
  ["rainbond_create_ai_engine_model_download", "team", "medium"],
  ["rainbond_delete_ai_engine_team_model", "team", "high"],
  ["rainbond_create_ai_engine_instance", "team", "medium"],
  ["rainbond_update_ai_engine_instance_state", "team", "medium"],
  ["rainbond_delete_ai_engine_instance", "team", "high"],
] as const;

function tool(name: string): McpToolDefinition {
  return { name, inputSchema: { type: "object", properties: {} } };
}

describe("AI Engine MCP host policy", () => {
  it("classifies search and all prerequisite query tools as read-only", () => {
    const names = [
      "rainbond_search_ai_engine_model_catalog",
      "rainbond_get_ai_engine_instance_deployment",
      "rainbond_list_ai_engine_instance_events",
      "rainbond_list_ai_engine_gpu_instance_usage",
    ];
    for (const name of names) expect(isReadOnlyMcpToolName(name)).toBe(true);
    expect(filterReadOnlyMcpTools(names.map(tool)).map((item) => item.name)).toEqual(names);
  });

  it("defines native approval policy for all six mutations", () => {
    for (const [name, scope, riskLevel] of mutable) {
      expect(getMutableToolPolicy(name)).toMatchObject({
        name,
        scope,
        riskLevel,
        allowDirectExecution: false,
      });
      expect(evaluateMutableToolApproval(name, {})).toMatchObject({
        requiresApproval: true,
        scope,
        risk: riskLevel,
      });
    }
  });

  it("exposes enterprise and team AI mutations to web actors for server-side authorization", () => {
    const visible = filterMutableMcpToolsForActor(
      mutable.map(([name]) => tool(name)),
      {
        tenantId: "team-a",
        userId: "user-a",
        username: "alice",
        sourceSystem: "rainbond-ui",
        roles: [],
      }
    ).map((item) => item.name);
    expect(visible).toEqual(mutable.map(([name]) => name));
    const feishuVisible = filterMutableMcpToolsForActor(
      mutable.map(([name]) => tool(name)),
      {
        tenantId: "team-a",
        userId: "user-a",
        username: "alice",
        sourceSystem: "feishu",
        authMode: "internal",
        roles: [],
      }
    ).map((item) => item.name);
    expect(feishuVisible).toEqual(visible);
  });

  it("uses a five-minute timeout only for platform plugin installation", () => {
    expect(resolveToolTimeout("rainbond_install_platform_plugin")).toBe(300_000);
    expect(resolveToolTimeout("rainbond_create_ai_engine_model_download")).toBe(30_000);
    expect(resolveToolTimeout("rainbond_create_ai_engine_instance")).toBe(30_000);
  });

  it("renders safe approval targets without extra argv values", () => {
    const secret = "token-value-must-not-leak";
    const decision = evaluateMutableToolApproval("rainbond_create_ai_engine_instance", {
      instance_name: "qwen-cpu",
      model_key: "modelscope:Qwen/Qwen3",
      extra_argv: ["--future-token", secret, "--enable-prefix-caching"],
    });
    expect(decision.reason).toContain("qwen-cpu");
    expect(decision.reason).toContain("--future-token");
    expect(decision.reason).toContain("--enable-prefix-caching");
    expect(decision.reason).not.toContain(secret);
  });
});
