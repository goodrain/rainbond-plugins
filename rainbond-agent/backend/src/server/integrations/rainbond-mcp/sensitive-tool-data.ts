const REDACTED = "***REDACTED***";
const SENSITIVE_KEY_RE =
  /password|passwd|token|secret|api[_-]?key|apikey|authorization|cookie|kubeconfig|certificate|private[_-]?key|client[_-]?key|key[_-]?file|bearer|access[_-]?token|refresh[_-]?token/i;
const ARGV_KEYS = new Set(["extra_argv", "resolved_argv", "extraArgs", "resolvedArgv"]);
const LOG_KEYS = /^(logs?|log_text|raw_logs?|stdout|stderr)$/i;

function parameterName(value: string): string | null {
  if (!value.startsWith("--")) return null;
  const name = value.split("=", 1)[0].trim();
  return /^--[a-z0-9][a-z0-9-]*$/i.test(name) ? name : null;
}

export function normalizeArgvParameterNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap((item) => {
    if (typeof item !== "string") return [];
    const name = parameterName(item);
    return name ? [name] : [];
  }))];
}

export function redactSensitiveText(value: string): string {
  return value
    .replace(/\b(authorization|cookie)\s*[:=]\s*[^\s,;]+(?:\s+[^\s,;]+)?/gi, "$1=***REDACTED***")
    .replace(/\b(password|passwd|token|secret|api[_-]?key|private[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=***REDACTED***")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1***REDACTED***@")
    .replace(/\/models?\/[^\s"']+/gi, "/models/***REDACTED***");
}

export function sanitizeSensitiveToolData(value: unknown, key = ""): unknown {
  if (value == null) return value;
  if (SENSITIVE_KEY_RE.test(key)) return REDACTED;
  if (ARGV_KEYS.has(key)) return normalizeArgvParameterNames(value);
  if (LOG_KEYS.test(key)) return REDACTED;
  if (typeof value === "string") return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeSensitiveToolData(item));
  if (typeof value !== "object") return value;

  const object = value as Record<string, unknown>;
  const kind = typeof object.kind === "string" ? object.kind.toLowerCase() : "";
  const result: Record<string, unknown> = {};
  for (const [childKey, child] of Object.entries(object)) {
    if (kind === "secret" && (childKey === "data" || childKey === "stringData")) {
      result[childKey] = REDACTED;
    } else {
      result[childKey] = sanitizeSensitiveToolData(child, childKey);
    }
  }
  return result;
}
