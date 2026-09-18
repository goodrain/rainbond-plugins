import { sanitizeSensitiveToolData } from "../integrations/rainbond-mcp/sensitive-tool-data.js";

const REDACTED = "***REDACTED***";
const MAX_OUTPUT_SUMMARY_LENGTH = 16 * 1024;

const SENSITIVE_KEY_RE =
  /password|passwd|token|secret|key|api_key|apikey|authorization|cookie|kubeconfig|certificate|private_key|client_key|bearer|access_token|refresh_token/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

function sanitizeKubernetesObject(value: Record<string, unknown>): Record<string, unknown> {
  const kind = typeof value.kind === "string" ? value.kind.toLowerCase() : "";
  const sanitized: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (kind === "secret" && (key === "data" || key === "stringData")) {
      sanitized[key] = REDACTED;
      continue;
    }
    if (
      kind === "configmap" &&
      key === "data" &&
      isPlainObject(child)
    ) {
      const configMapData: Record<string, unknown> = {};
      for (const [dataKey, dataValue] of Object.entries(child)) {
        configMapData[dataKey] = isSensitiveKey(dataKey)
          ? REDACTED
          : sanitizeOperationTracePayload(dataValue);
      }
      sanitized[key] = configMapData;
      continue;
    }
    sanitized[key] = sanitizeOperationTracePayload(child);
  }
  return sanitized;
}

export function sanitizeOperationTracePayload(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const object = value as Record<string, unknown>;
    const kind = typeof object.kind === "string" ? object.kind.toLowerCase() : "";
    if (kind === "secret" || kind === "configmap") return sanitizeKubernetesObject(object);
  }
  return sanitizeSensitiveToolData(value);
}

export function truncateOperationText(
  value: string | null | undefined,
  limit: number
): string | null {
  if (value == null) return null;
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1))}…`;
}

export function summarizeOperationTraceOutput(value: unknown): {
  summary: string | null;
  truncated: boolean;
} {
  if (value == null) return { summary: null, truncated: false };
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  if (raw.length <= MAX_OUTPUT_SUMMARY_LENGTH) {
    return { summary: raw, truncated: false };
  }
  return {
    summary: raw.slice(0, MAX_OUTPUT_SUMMARY_LENGTH),
    truncated: true,
  };
}
