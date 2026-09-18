const SENSITIVE_KEY_PATTERN =
  /(token|password|secret|kubeconfig|authorization|client[-_]?key|client[-_]?certificate|certificate[-_]?authority|ca[-_]?data)/i;

const BEARER_TOKEN_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;

export function redactKubeSensitiveValue(value: string): string {
  return value.replace(BEARER_TOKEN_PATTERN, "Bearer [REDACTED]");
}

export function sanitizeKubeObject(value: unknown): unknown {
  return sanitizeValue(value);
}

function sanitizeValue(value: unknown, key = ""): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return "[REDACTED]";
  }

  if (typeof value === "string") {
    return redactKubeSensitiveValue(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const isSecret = record.kind === "Secret";
    const output: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of Object.entries(
      record
    )) {
      output[entryKey] = isSecret && (entryKey === "data" || entryKey === "stringData")
        ? "[REDACTED]"
        : sanitizeValue(entryValue, entryKey);
    }
    return output;
  }

  return value;
}

export function sanitizeKubeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactKubeSensitiveValue(message);
}
