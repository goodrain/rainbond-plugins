import type { ChatMessage } from "../../llm/types.js";
import type { ApprovalScope, RiskLevel } from "../../shared/types.js";
import type { NextStep } from "./next-step.js";

export type RunExecutionStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed";

export type PendingRunApprovalKind = "mcp_tool" | "action_skill";

export interface PendingRunApproval {
  kind?: PendingRunApprovalKind;
  toolName: string;
  toolCallId: string;
  requiresApproval?: boolean;
  risk: RiskLevel;
  scope?: ApprovalScope;
  description?: string;
  arguments: Record<string, unknown>;
  followUpActions?: PendingRunApproval[];
}

export interface DeferredRunActionResolution {
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface DeferredRunAction {
  toolName: string;
  requiresApproval: boolean;
  arguments: Record<string, unknown>;
  missingArgument: string;
  suggestedValue?: string;
  resolutionTool?: DeferredRunActionResolution;
}

export interface CompletedMutationTarget {
  toolName: string;
  targetKey: string;
}

export interface FailedDestructiveTarget {
  toolName: string;
  targetKey: string;
  /** Short non-retryable reason, e.g. not_found / dependency_conflict. */
  reason: string;
}

export interface RunExecutionState {
  runId: string;
  sessionId: string;
  tenantId: string;
  messages: ChatMessage[];
  iteration: number;
  nextStep: NextStep;
  pendingApprovals: PendingRunApproval[];
  deferredAction?: DeferredRunAction | null;
  completedToolCallIds: string[];
  completedMutationTargets?: CompletedMutationTarget[];
  failedDestructiveTargets?: FailedDestructiveTarget[];
  finalOutput: string | null;
  status: RunExecutionStatus;
}

export type SerializedRunExecutionState = RunExecutionState;

export interface CreateRunExecutionStateInput {
  runId: string;
  sessionId: string;
  tenantId: string;
  initialMessage: string;
}

export function createRunExecutionState(
  input: CreateRunExecutionStateInput
): RunExecutionState {
  return {
    runId: input.runId,
    sessionId: input.sessionId,
    tenantId: input.tenantId,
    messages: [
      {
        role: "user",
        content: input.initialMessage,
      },
    ],
    iteration: 0,
    nextStep: { type: "run_again" },
    pendingApprovals: [],
    deferredAction: null,
    completedToolCallIds: [],
    completedMutationTargets: [],
    failedDestructiveTargets: [],
    finalOutput: null,
    status: "running",
  };
}

export function readMutationTargetString(
  input: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

export function buildCompletedMutationTargetKey(
  toolName: string,
  input: Record<string, unknown>
): string | null {
  if (toolName !== "rainbond_delete_component") {
    return null;
  }
  const serviceId = readMutationTargetString(
    input,
    "service_id",
    "component_id"
  );
  if (serviceId) {
    return `service_id:${serviceId}`;
  }
  const serviceCname = readMutationTargetString(
    input,
    "service_cname",
    "component_name",
    "service_alias"
  );
  return serviceCname ? `service_cname:${serviceCname}` : null;
}

export function hasCompletedMutationTarget(
  state: RunExecutionState,
  toolName: string,
  input: Record<string, unknown>
): boolean {
  const targetKey = buildCompletedMutationTargetKey(toolName, input);
  if (!targetKey) {
    return false;
  }
  return (state.completedMutationTargets || []).some(
    (target) => target.toolName === toolName && target.targetKey === targetKey
  );
}

export function recordCompletedMutationTarget(
  state: RunExecutionState,
  toolName: string,
  input: Record<string, unknown>
): void {
  const targetKey = buildCompletedMutationTargetKey(toolName, input);
  if (!targetKey) {
    return;
  }
  const targets = state.completedMutationTargets || [];
  if (
    targets.some(
      (target) => target.toolName === toolName && target.targetKey === targetKey
    )
  ) {
    state.completedMutationTargets = targets;
    return;
  }
  state.completedMutationTargets = [...targets, { toolName, targetKey }];
}

/**
 * Identify the component target of any destructive tool call, generalizing the
 * delete_component-only key above. Prefers the resolved full service_id, then
 * a service_ids batch (order-insensitive), then a component name/alias. Returns
 * "" when the call carries no identifiable target (nothing to dedupe on).
 */
export function buildDestructiveTargetKey(
  _toolName: string,
  input: Record<string, unknown>
): string {
  const serviceId = readMutationTargetString(input, "service_id");
  if (serviceId) {
    return `service_id:${serviceId}`;
  }
  if (Array.isArray(input.service_ids)) {
    const ids = input.service_ids
      .filter((item): item is string => typeof item === "string" && !!item.trim())
      .map((item) => item.trim())
      .sort();
    if (ids.length > 0) {
      return `service_ids:${ids.join(",")}`;
    }
  }
  const serviceCname = readMutationTargetString(
    input,
    "service_cname",
    "component_id",
    "component_name",
    "service_alias"
  );
  return serviceCname ? `service_cname:${serviceCname}` : "";
}

/**
 * Record that a destructive call against a given target failed with a
 * non-retryable error (404, dependency conflict, invalid input, …) so the run
 * loop can refuse identical re-attempts instead of forming a retry storm.
 */
export function recordFailedDestructiveTarget(
  state: RunExecutionState,
  toolName: string,
  input: Record<string, unknown>,
  reason: string
): void {
  const targetKey = buildDestructiveTargetKey(toolName, input);
  if (!targetKey) {
    return;
  }
  const targets = state.failedDestructiveTargets || [];
  if (
    targets.some(
      (target) => target.toolName === toolName && target.targetKey === targetKey
    )
  ) {
    state.failedDestructiveTargets = targets;
    return;
  }
  state.failedDestructiveTargets = [...targets, { toolName, targetKey, reason }];
}

export function getFailedDestructiveTarget(
  state: RunExecutionState,
  toolName: string,
  input: Record<string, unknown>
): FailedDestructiveTarget | undefined {
  const targetKey = buildDestructiveTargetKey(toolName, input);
  if (!targetKey) {
    return undefined;
  }
  return (state.failedDestructiveTargets || []).find(
    (target) => target.toolName === toolName && target.targetKey === targetKey
  );
}
