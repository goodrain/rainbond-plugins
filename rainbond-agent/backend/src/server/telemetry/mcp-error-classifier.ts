export type McpErrorCode =
  | "auth"
  | "timeout"
  | "not_found"
  | "quota"
  | "network"
  | "invalid_input"
  | "unknown";

const PATTERNS: Array<{ code: McpErrorCode; re: RegExp }> = [
  { code: "auth", re: /(\b401\b|\b403\b|unauthori[sz]ed|forbidden|permission denied|authentication failed|invalid token)/i },
  { code: "timeout", re: /(timeout|timed out|deadline exceeded|etimedout)/i },
  { code: "not_found", re: /(\b404\b|not found|does not exist|no such)/i },
  { code: "quota", re: /(\b429\b|rate limit|quota exceeded|too many requests)/i },
  { code: "network", re: /(econnrefused|enotfound|econnreset|fetch failed|socket hang up|network error)/i },
  { code: "invalid_input", re: /(\b400\b|bad request|validation failed|invalid (argument|input|parameter|request))/i },
];

export function classifyMcpError(input: unknown): McpErrorCode {
  if (typeof input !== "string" || input.length === 0) return "unknown";
  for (const { code, re } of PATTERNS) {
    if (re.test(input)) return code;
  }
  return "unknown";
}

const MAX_ERROR_TEXT = 1000;

// Pull a human-readable failure reason out of an MCP tool result.
// Tool failures come in two shapes:
//   1. transport/exception errors  -> { isError: true, error: "<string>" }
//   2. tool-level errors           -> { isError: true, content: [{type,text}], structuredContent }
// The reason for (2) lives in content[].text / structuredContent, NOT in `error`,
// so reading only `error` (the old behaviour) lost it and stored null.
export function extractMcpErrorText(output: unknown): string | undefined {
  if (!output || typeof output !== "object") return undefined;
  const o = output as {
    error?: unknown;
    content?: unknown;
    structuredContent?: unknown;
  };

  // 1) transport-style { error: "..." }
  if (typeof o.error === "string" && o.error.trim()) {
    return o.error.trim().slice(0, MAX_ERROR_TEXT);
  }

  // 2) MCP standard content: [{ type, text }]
  if (Array.isArray(o.content)) {
    const text = o.content
      .map((item) =>
        item &&
        typeof item === "object" &&
        typeof (item as { text?: unknown }).text === "string"
          ? (item as { text: string }).text
          : ""
      )
      .filter(Boolean)
      .join("\n")
      .trim();
    if (text) return text.slice(0, MAX_ERROR_TEXT);
  }

  // 3) structuredContent: prefer a known message field, else compact JSON
  const sc = o.structuredContent;
  if (sc && typeof sc === "object") {
    const record = sc as Record<string, unknown>;
    for (const key of ["message", "error", "msg", "detail", "reason"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim().slice(0, MAX_ERROR_TEXT);
      }
    }
    try {
      const serialized = JSON.stringify(sc);
      if (serialized && serialized !== "{}" && serialized !== "null") {
        return serialized.slice(0, MAX_ERROR_TEXT);
      }
    } catch {
      // ignore non-serializable structuredContent
    }
  }

  return undefined;
}

// A clean, human-facing failure reason for STORAGE/DISPLAY (telemetry
// error_message, the daily-report sample line) — as opposed to
// extractMcpErrorText, which deliberately keeps the status-code-bearing blob
// that classifyMcpError needs (e.g. "...status 404..." -> not_found).
//
// After rainbond-console K1, tool failures arrive as a 200 result with
// content[].text = a JSON envelope and structuredContent = { status_code,
// error_code, msg, msg_show, details }. extractMcpErrorText returns that JSON
// blob (great for classification, ugly in a report). The user-facing reason
// lives in structuredContent.msg_show (msg is a generic label like
// "tool execution error"), so prefer it. Fall back to the rich text for
// transport errors / non-console tools that carry no structured display field.
export function extractMcpErrorDisplay(output: unknown): string | undefined {
  if (output && typeof output === "object") {
    const sc = (output as { structuredContent?: unknown }).structuredContent;
    if (sc && typeof sc === "object") {
      const record = sc as Record<string, unknown>;
      for (const key of ["msg_show", "message"]) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) {
          return value.trim().slice(0, MAX_ERROR_TEXT);
        }
      }
    }
  }
  return extractMcpErrorText(output);
}

// The machine-readable failure reason rainbond-console attaches at
// structuredContent.details.reason (dependency_conflict, storage_mount_conflict,
// component_running, …). It is the authoritative category and is more specific
// than classifyMcpError can infer from text — a 412 dependency conflict carries
// no status code or English keyword the regex matches, so it would otherwise
// fall to "unknown". Used as the error_code when present, before text inference.
export function structuredReasonCode(output: unknown): string | undefined {
  if (!output || typeof output !== "object") return undefined;
  const sc = (output as { structuredContent?: unknown }).structuredContent;
  if (!sc || typeof sc !== "object") return undefined;
  const details = (sc as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const reason = (details as { reason?: unknown }).reason;
  return typeof reason === "string" && reason.trim()
    ? reason.trim().slice(0, 128)
    : undefined;
}
