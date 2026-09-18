/**
 * Extract deploy-failure classification signals from a successful
 * rainbond_get_operation_failure_context tool result so they land in
 * telemetry. This is what turns failures into a queryable Pareto: group
 * agent.mcp.called events by payload.classified_reason to see which root
 * causes dominate (image_pull_failed vs config_file_configmap_missing ...).
 */

export const FAILURE_CONTEXT_TOOL_NAME =
  "rainbond_get_operation_failure_context";

export interface FailureContextSignals {
  classified_reason: string;
  verification_level?: string;
}

function readSignals(record: Record<string, unknown>): FailureContextSignals | undefined {
  const reason = record.classified_reason;
  if (typeof reason !== "string" || !reason.trim()) {
    return undefined;
  }
  const level = record.verification_level;
  return {
    classified_reason: reason.trim(),
    ...(typeof level === "string" && level.trim()
      ? { verification_level: level.trim() }
      : {}),
  };
}

export function extractFailureContextSignals(
  toolName: unknown,
  output: unknown
): FailureContextSignals | undefined {
  if (toolName !== FAILURE_CONTEXT_TOOL_NAME) return undefined;
  if (!output || typeof output !== "object") return undefined;
  const o = output as { structuredContent?: unknown; content?: unknown };

  // 1) structuredContent carries the parsed tool payload (console MCP shape).
  if (o.structuredContent && typeof o.structuredContent === "object") {
    const signals = readSignals(o.structuredContent as Record<string, unknown>);
    if (signals) return signals;
  }

  // 2) Fallback: first text content block is the JSON-serialized payload.
  if (Array.isArray(o.content)) {
    for (const item of o.content) {
      const text =
        item && typeof item === "object"
          ? (item as { text?: unknown }).text
          : undefined;
      if (typeof text !== "string" || !text.trim()) continue;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") {
          const signals = readSignals(parsed as Record<string, unknown>);
          if (signals) return signals;
        }
      } catch {
        // not JSON — ignore and keep scanning
      }
    }
  }

  return undefined;
}
