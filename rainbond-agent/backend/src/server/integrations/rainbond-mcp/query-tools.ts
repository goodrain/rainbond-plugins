import type { ToolDefinition } from "../../../llm/types.js";
import type { CallToolOptions } from "./client.js";
import type { McpToolDefinition, McpToolResult } from "./types.js";

export interface RainbondQueryToolClient {
  listTools(): Promise<McpToolDefinition[]>;
  getAvailability?(): Promise<RainbondToolAvailability>;
  callTool<T = unknown>(
    name: string,
    arguments_: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T>>;
}

export interface RainbondToolAvailability {
  consoleMcp: {
    status: "available" | "unavailable";
    errorCode?: string;
  };
}

const READ_ONLY_NAME_PREFIXES = [
  "rainbond_get_",
  "rainbond_query_",
  "rainbond_list_",
  "rainbond_search_",
];

const READ_ONLY_NAME_SET = new Set([
  "rainbond_kube_list_resources",
  "rainbond_kube_get_logs",
  "rainbond_kube_describe_resource",
  "rainbond_kube_discover_api_resources",
  "rainbond_kube_query_resources",
  "rainbond_kube_get_resource_metrics",
  "rainbond_kube_get_rollout_status",
  "rainbond_kube_diagnose_cluster",
  "rainbond_kube_diagnose_resource",
  "rainbond_kube_wait_condition",
]);

export function isReadOnlyMcpToolName(name: string): boolean {
  return (
    READ_ONLY_NAME_SET.has(name) ||
    READ_ONLY_NAME_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

export function filterReadOnlyMcpTools(
  tools: McpToolDefinition[]
): McpToolDefinition[] {
  return tools.filter(
    (tool) => !!tool.name && isReadOnlyMcpToolName(tool.name)
  );
}

export function toLlmToolDefinition(tool: McpToolDefinition): ToolDefinition {
  return {
    type: "function",
    function: {
      name: tool.name,
      description:
        tool.description || `Call Rainbond MCP query tool ${tool.name}`,
      parameters: ((tool.inputSchema as ToolDefinition["function"]["parameters"]) || {
        type: "object",
        properties: {},
      }),
    },
  };
}

export function buildReadOnlyMcpToolDefinitions(
  tools: McpToolDefinition[]
): ToolDefinition[] {
  return filterReadOnlyMcpTools(tools).map(toLlmToolDefinition);
}
