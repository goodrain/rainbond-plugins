import {
  getMutableToolPolicy,
  renderMutableToolApprovalMessage,
  type MutableToolPolicyEntry,
} from "../integrations/rainbond-mcp/mutable-tool-policy.js";

export interface LoopMcpApprovalDecision {
  requiresApproval: boolean;
  /**
   * The policy entry, when one exists. Tools without a policy entry are
   * treated as read-only and never require approval. Tools whose policy
   * has `allowDirectExecution: true` (e.g. validation, snapshot creation)
   * also bypass approval — that flag is the policy author's explicit
   * declaration that the operation is non-destructive.
   */
  policy: MutableToolPolicyEntry | null;
  /** Human-readable description with placeholders interpolated from args. */
  message?: string;
}

/**
 * Operations on multi-mode rainbond_manage_* tools that are pure reads
 * and therefore safe to bypass the mutation approval. The platform's
 * manage tools combine read and write under one name; the `operation`
 * argument is what actually distinguishes them. Without this set the
 * gate would over-block every "show me current envs/deps/probes" call.
 *
 * Only values that demonstrably do not mutate state belong here. When in
 * doubt, leave the operation out — the worst case is one unnecessary
 * approval prompt, not an unreviewed mutation.
 */
const READ_ONLY_OPERATION_VALUES: ReadonlySet<string> = new Set([
  "summary",
  "list",
  "get",
  "show",
  "query",
  "describe",
  "inspect",
]);

/**
 * Decides whether a loop-issued MCP tool call must be paused for user
 * approval before the call leaves the server.
 *
 * Compiled loops (rainbond-fullstack-troubleshooter and friends) call MCP
 * tools directly, without going through the legacy ActionSkill →
 * evaluateSkillApproval pipeline. This gate is what keeps mutating calls
 * from bypassing the same human-approval contract that the rest of the
 * system enforces.
 */
export function evaluateLoopMcpApproval(
  toolName: string,
  args: Record<string, unknown> = {}
): LoopMcpApprovalDecision {
  const policy = getMutableToolPolicy(toolName);
  if (!policy) {
    return { requiresApproval: false, policy: null };
  }
  if (policy.allowDirectExecution) {
    return { requiresApproval: false, policy };
  }
  if (isReadOnlyOperation(args)) {
    return { requiresApproval: false, policy };
  }
  return {
    requiresApproval: true,
    policy,
    message: buildApprovalMessage(toolName, policy.approvalMessage, args),
  };
}

function isReadOnlyOperation(args: Record<string, unknown>): boolean {
  const operation = args.operation;
  return (
    typeof operation === "string" &&
    READ_ONLY_OPERATION_VALUES.has(operation.toLowerCase())
  );
}

function interpolateApprovalMessage(
  template: string,
  args: Record<string, unknown>
): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    const candidates = [
      key,
      key === "component" ? "service_cname" : null,
      key === "component" ? "component_name" : null,
      key === "component" ? "service_alias" : null,
      key === "component" ? "service_id" : null,
      key === "component" ? "component_id" : null,
      key === "app" ? "app_name" : null,
      key === "app" ? "group_name" : null,
      key === "app" ? "target_app_name" : null,
      key === "app" ? "app_alias" : null,
      key === "app" ? "group_alias" : null,
      key === "app" ? "app_id" : null,
      key === "region" ? "region_name" : null,
      key === "market" ? "market_name" : null,
      key === "template" ? "app_model_name" : null,
      key === "template" ? "template_name" : null,
      key === "template" ? "app_name" : null,
      key === "template" ? "app_model_id" : null,
    ].filter(Boolean) as string[];
    for (const candidate of candidates) {
      const value = args[candidate];
      if (typeof value === "string" || typeof value === "number") {
        return String(value);
      }
    }
    return `{${key}}`;
  });
}

function buildApprovalMessage(
  toolName: string,
  template: string,
  args: Record<string, unknown>
): string {
  if (
    toolName === "rainbond_manage_component_envs" &&
    typeof args.operation === "string" &&
    args.operation.toLowerCase() === "replace_build_envs"
  ) {
    return renderMutableToolApprovalMessage(toolName, args);
  }
  if (toolName === "rainbond_update_component_build_source") {
    return renderMutableToolApprovalMessage(toolName, args);
  }
  return interpolateApprovalMessage(template, args);
}
