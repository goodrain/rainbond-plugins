import type { ToolDefinition } from "../../../llm/types.js";
import type { ApprovalScope } from "../../../shared/types.js";
import type { McpToolDefinition } from "./types.js";
import {
  evaluateMutableToolApproval as evaluateMutableToolApprovalFromPolicy,
  renderMutableToolApprovalMessage,
  type MutableToolPolicyEntry,
} from "./mutable-tool-policy.js";
import { isReadOnlyMcpToolName } from "./query-tools.js";

export interface MutableToolApprovalDecision {
  requiresApproval: boolean;
  scope?: ApprovalScope;
  scopeLabel?: string;
  risk: MutableToolPolicyEntry["riskLevel"];
  riskLabel?: string;
  reason: string;
}

export function isMutableMcpToolName(name: string): boolean {
  return !!name && name.startsWith("rainbond_") && !isReadOnlyMcpToolName(name);
}

export function filterMutableMcpTools(
  tools: McpToolDefinition[]
): McpToolDefinition[] {
  return tools.filter((tool) => !!tool.name && isMutableMcpToolName(tool.name));
}

export function toMutableLlmToolDefinition(
  tool: McpToolDefinition
): ToolDefinition {
  return {
    type: "function",
    function: {
      name: tool.name,
      description:
        tool.description || `Call Rainbond MCP mutable tool ${tool.name}`,
      parameters: sanitizeMutableToolInputSchemaForLlm(tool.name, tool.inputSchema),
    },
  };
}

const LLM_HIDDEN_MUTABLE_TOOL_FIELDS: Record<string, string[]> = {
  rainbond_delete_app: ["confirm", "confirmation_token"],
};

function sanitizeMutableToolInputSchemaForLlm(
  toolName: string,
  inputSchema: McpToolDefinition["inputSchema"]
): ToolDefinition["function"]["parameters"] {
  const schema = (inputSchema as ToolDefinition["function"]["parameters"]) || {
    type: "object",
    properties: {},
  };
  const hiddenFields = LLM_HIDDEN_MUTABLE_TOOL_FIELDS[toolName];
  if (!hiddenFields?.length || !schema || typeof schema !== "object") {
    return schema;
  }

  const properties =
    schema.properties && typeof schema.properties === "object"
      ? { ...schema.properties }
      : {};
  for (const field of hiddenFields) {
    delete properties[field];
  }

  const required = Array.isArray(schema.required)
    ? schema.required.filter((field) => !hiddenFields.includes(String(field)))
    : schema.required;

  return {
    ...schema,
    properties,
    required,
  };
}

export function buildMutableMcpToolDefinitions(
  tools: McpToolDefinition[]
): ToolDefinition[] {
  return filterMutableMcpTools(tools).map(toMutableLlmToolDefinition);
}

export function evaluateMutableToolApproval(
  toolName: string,
  input: Record<string, unknown>
): MutableToolApprovalDecision {
  return evaluateMutableToolApprovalFromPolicy(toolName, input);
}

export { renderMutableToolApprovalMessage };
