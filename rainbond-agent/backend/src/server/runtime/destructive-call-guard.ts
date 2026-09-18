import {
  classifyMcpError,
  extractMcpErrorText,
} from "../telemetry/mcp-error-classifier.js";

/**
 * Agent guardrails for destructive (mutable) Rainbond MCP tool calls.
 *
 * Two failure modes seen in production telemetry:
 *   - ~7/13 failures had an empty/aliased component context: the agent fired a
 *     destructive call (delete/ports/storage/envs/…) with no resolved full
 *     `service_id`, hitting "component not found". -> shouldBlockTargetlessDestructiveCall
 *   - Non-retryable errors (404 already-deleted, 412 dependency conflict) were
 *     retried — the same delete ran 4× in one minute. -> nonRetryableReasonFrom*
 *
 * These are pure classifiers; the executor wires them into its mutable-tool
 * dispatch path and the failed-target tracking lives on the run state.
 */

/**
 * True when the resolved input carries a usable component target: a non-empty
 * `service_id` string, or a `service_ids` array with at least one non-blank
 * entry. An alias the resolver could not map to a full id will have been left
 * in place by resolveServiceIdCandidate; this check only asserts *presence*,
 * not full-id shape — the resolver owns alias->id mapping.
 */
export function hasUsableServiceTarget(input: Record<string, unknown>): boolean {
  const serviceId = input.service_id;
  if (typeof serviceId === "string" && serviceId.trim()) {
    return true;
  }
  const serviceIds = input.service_ids;
  if (
    Array.isArray(serviceIds) &&
    serviceIds.some((item) => typeof item === "string" && item.trim())
  ) {
    return true;
  }
  return false;
}

/**
 * C4a: a component-scoped destructive call with no resolved service target must
 * not be dispatched — firing it guarantees a "component not found" failure (and
 * an empty-context telemetry row). The caller passes whether the tool is both
 * mutable and component-scoped (policy.scope === "component") AND whether its
 * input schema actually declares a service_id/service_ids property: only tools
 * that take a per-component target are guarded, so app-scoped, read-only, and
 * schema-less tools are never blocked here.
 */
export function shouldBlockTargetlessDestructiveCall(params: {
  isComponentScopedMutable: boolean;
  schemaDeclaresServiceTarget: boolean;
  input: Record<string, unknown>;
}): boolean {
  if (!params.isComponentScopedMutable || !params.schemaDeclaresServiceTarget) {
    return false;
  }
  return !hasUsableServiceTarget(params.input);
}

// Dependency / mount conflicts surface as a 412 with Chinese remediation text
// from rainbond-console (mcp_query_service: "请先...解除依赖关系" /
// "请先解除存储挂载"). The HTTP code alone (412) is uncategorized, so match the
// reason wording directly.
const DEPENDENCY_CONFLICT_RE =
  /(解除依赖|依赖关系|被[^。]*依赖|解除存储挂载|存储挂载|dependency conflict|still depended)/i;

/**
 * C4b: classify whether a destructive failure is non-retryable, returning a
 * short reason label (used both to decide "stop retrying" and to tell the LLM
 * why). Retryable/transient classes (timeout, network, quota, 5xx) return null
 * so genuine transient failures still get the model's normal retry behavior.
 */
export function nonRetryableReasonFromText(
  errorText: string | undefined | null
): string | null {
  if (!errorText) {
    return null;
  }
  if (DEPENDENCY_CONFLICT_RE.test(errorText)) {
    return "dependency_conflict";
  }
  const code = classifyMcpError(errorText);
  if (code === "not_found" || code === "invalid_input" || code === "auth") {
    return code;
  }
  return null;
}

/**
 * Authoritative non-retryable signal from a tool result's structuredContent.
 *
 * rainbond-console marks deterministically non-retryable failures with
 * `structuredContent.details.retryable === false` plus a machine `details.reason`
 * (dependency_conflict, storage_mount_conflict, component_running, …). This is
 * the producer's explicit contract: honor it directly instead of inferring from
 * wording. It covers reasons the text heuristics miss — notably
 * `component_running`, which matches neither DEPENDENCY_CONFLICT_RE nor any of
 * the seven classifyMcpError classes — and survives console rewording its
 * remediation messages. Returns null when the flag is absent so older console
 * builds and non-console tools fall back to text classification.
 */
function structuredNonRetryableReason(output: unknown): string | null {
  if (!output || typeof output !== "object") {
    return null;
  }
  const structured = (output as { structuredContent?: unknown }).structuredContent;
  if (!structured || typeof structured !== "object") {
    return null;
  }
  const details = (structured as { details?: unknown }).details;
  if (!details || typeof details !== "object") {
    return null;
  }
  const { retryable, reason } = details as {
    retryable?: unknown;
    reason?: unknown;
  };
  if (retryable !== false) {
    return null;
  }
  return typeof reason === "string" && reason.trim()
    ? reason.trim()
    : "non_retryable";
}

/**
 * Same as nonRetryableReasonFromText, reading the reason out of a tool result.
 * Prefers the authoritative `structuredContent.details.retryable` flag, then
 * falls back to classifying the human-readable error text.
 */
export function nonRetryableReasonFromOutput(output: unknown): string | null {
  return (
    structuredNonRetryableReason(output) ??
    nonRetryableReasonFromText(extractMcpErrorText(output))
  );
}
