import { createHash } from "node:crypto";

const SECRET_KEY_RE =
  /(token|authorization|cookie|password|secret|kubeconfig|api[_-]?key|apikey|access[_-]?key)/i;
const SESSION_SCOPE_IDENTIFIER_RE =
  /^(conversation[_-]?key|chat[_-]?id|open[_-]?id|union[_-]?id)$/i;

export function truncateText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length > limit ? value.slice(0, limit) : value;
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (SESSION_SCOPE_IDENTIFIER_RE.test(key)) continue;
    result[key] = SECRET_KEY_RE.test(key) ? "[REDACTED]" : redactSecrets(child);
  }
  return result;
}

export function hashValue(value: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${value}`).digest("hex");
}
