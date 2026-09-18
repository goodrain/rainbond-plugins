import { describe, expect, it } from "vitest";
import {
  classifyMcpError,
  extractMcpErrorText,
  extractMcpErrorDisplay,
  structuredReasonCode,
} from "./mcp-error-classifier.js";

describe("classifyMcpError", () => {
  it("returns 'unknown' for undefined / empty input", () => {
    expect(classifyMcpError(undefined)).toBe("unknown");
    expect(classifyMcpError("")).toBe("unknown");
    expect(classifyMcpError(null)).toBe("unknown");
  });

  it("classifies auth errors", () => {
    expect(classifyMcpError("401 Unauthorized")).toBe("auth");
    expect(classifyMcpError("403 Forbidden")).toBe("auth");
    expect(classifyMcpError("permission denied")).toBe("auth");
    expect(classifyMcpError("invalid token")).toBe("auth");
    expect(classifyMcpError("authentication failed")).toBe("auth");
  });

  it("classifies timeout errors", () => {
    expect(classifyMcpError("request timeout")).toBe("timeout");
    expect(classifyMcpError("deadline exceeded")).toBe("timeout");
    expect(classifyMcpError("ETIMEDOUT")).toBe("timeout");
  });

  it("classifies not_found errors", () => {
    expect(classifyMcpError("404 Not Found")).toBe("not_found");
    expect(classifyMcpError("resource not found")).toBe("not_found");
    expect(classifyMcpError("app does not exist")).toBe("not_found");
  });

  it("classifies quota errors", () => {
    expect(classifyMcpError("429 Too Many Requests")).toBe("quota");
    expect(classifyMcpError("rate limit exceeded")).toBe("quota");
    expect(classifyMcpError("quota exceeded for project")).toBe("quota");
  });

  it("classifies network errors", () => {
    expect(classifyMcpError("ECONNREFUSED 127.0.0.1:8080")).toBe("network");
    expect(classifyMcpError("fetch failed")).toBe("network");
    expect(classifyMcpError("ENOTFOUND api.example.com")).toBe("network");
    expect(classifyMcpError("socket hang up")).toBe("network");
  });

  it("classifies invalid_input errors", () => {
    expect(classifyMcpError("400 Bad Request")).toBe("invalid_input");
    expect(classifyMcpError("validation failed: field is required")).toBe(
      "invalid_input"
    );
    expect(classifyMcpError("invalid argument")).toBe("invalid_input");
  });

  it("falls back to 'unknown' for unrecognized text", () => {
    expect(classifyMcpError("something weird happened")).toBe("unknown");
    expect(classifyMcpError("500 Internal Server Error")).toBe("unknown");
  });

  it("is case-insensitive", () => {
    expect(classifyMcpError("UNAUTHORIZED")).toBe("auth");
    expect(classifyMcpError("Timeout Occurred")).toBe("timeout");
  });

  it("ignores non-string inputs", () => {
    expect(classifyMcpError(42)).toBe("unknown");
    expect(classifyMcpError({ foo: "bar" })).toBe("unknown");
  });
});

describe("extractMcpErrorText", () => {
  it("returns undefined for non-objects / empty", () => {
    expect(extractMcpErrorText(undefined)).toBeUndefined();
    expect(extractMcpErrorText(null)).toBeUndefined();
    expect(extractMcpErrorText("oops")).toBeUndefined();
    expect(extractMcpErrorText({})).toBeUndefined();
  });

  it("reads transport-style { error: string }", () => {
    expect(extractMcpErrorText({ isError: true, error: "ECONNREFUSED 1.2.3.4:80" })).toBe(
      "ECONNREFUSED 1.2.3.4:80"
    );
  });

  it("reads MCP tool-level error from content[].text", () => {
    const output = {
      isError: true,
      content: [
        { type: "text", text: "volume path /data already exists" },
        { type: "text", text: "create_volume failed" },
      ],
      structuredContent: {},
    };
    expect(extractMcpErrorText(output)).toBe(
      "volume path /data already exists\ncreate_volume failed"
    );
  });

  it("reads a message field from structuredContent when content is empty", () => {
    const output = {
      isError: true,
      content: [],
      structuredContent: { message: "unauthorized: token expired" },
    };
    expect(extractMcpErrorText(output)).toBe("unauthorized: token expired");
  });

  it("falls back to compact JSON of structuredContent", () => {
    const output = {
      isError: true,
      content: [],
      structuredContent: { code: 409, conflict: "name in use" },
    };
    expect(extractMcpErrorText(output)).toBe('{"code":409,"conflict":"name in use"}');
  });

  it("feeds extracted text into classifyMcpError end to end", () => {
    const output = {
      isError: true,
      content: [{ type: "text", text: "403 Forbidden: permission denied" }],
      structuredContent: {},
    };
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("auth");
  });

  it("truncates very long error text", () => {
    const long = "x".repeat(5000);
    const out = extractMcpErrorText({ isError: true, error: long });
    expect(out?.length).toBe(1000);
  });
});

// Characterization of the *real* rainbond-console MCP failure shapes, so the
// pipeline (extract -> classify) is pinned against what production actually
// emits. rainbond-console returns tool errors as non-200 HTTP responses
// (general_message(status, msg, msg_show)); the copilot MCP client turns those
// into a thrown Error "Rainbond MCP request failed with status <NNN>: <detail>"
// (client.ts:398-404, where <detail> is the Chinese msg_show), and the LLM
// executor wraps the throw as { isError: true, error: <message> }
// (server-llm-executor.ts:1527-1542) before it reaches the chat.trace output
// that extractMcpErrorText reads. These tests prove extraction+classification
// already work for the live shapes — confirming the empty error_message seen
// in production is a deployment gap (the capture fix is unshipped), NOT a
// shape mismatch in this repo.
describe("extractMcpErrorText / classifyMcpError against real console shapes", () => {
  it("extracts and classifies a 404 'component not found' (Chinese msg_show)", () => {
    const output = {
      isError: true,
      error: "Rainbond MCP request failed with status 404: 组件不存在",
    };
    const text = extractMcpErrorText(output);
    expect(text).toBe("Rainbond MCP request failed with status 404: 组件不存在");
    expect(classifyMcpError(text)).toBe("not_found");
  });

  it("classifies a 400 invalid-parameter failure", () => {
    const output = {
      isError: true,
      error: "Rainbond MCP request failed with status 400: 参数services无效",
    };
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("invalid_input");
  });

  it("classifies a 401 expired-login failure", () => {
    const output = {
      isError: true,
      error: "Rainbond MCP request failed with status 401: 登录已过期，请重新登录",
    };
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("auth");
  });

  it("handles the newer tool-level structured error shape via content[].text", () => {
    // Forward-looking: when console wraps the failure as a 200 tool result
    // with the structured envelope (error_code + details), the MCP-standard
    // content[].text carries the human reason and extraction prefers it.
    const output = {
      isError: true,
      content: [{ type: "text", text: "端口别名不合法 (400)" }],
      structuredContent: {
        error_code: 400,
        details: { field: "port_alias", reason: "pattern_mismatch", retryable: false },
      },
    };
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("invalid_input");
  });

  it("still yields classifiable text when only the structured envelope is present", () => {
    // If a future console build emits the structured envelope WITHOUT a
    // top-level message/msg field and WITHOUT content[].text, extraction
    // falls back to compact JSON of structuredContent. error_code:400 keeps
    // it classifiable, but the reason lives in details.reason — a dedicated
    // reader for structuredContent.details.reason / error_code would be the
    // clean follow-up if/when that envelope ships to production (console K1).
    const output = {
      isError: true,
      content: [],
      structuredContent: {
        error_code: 400,
        details: { field: "port_alias", reason: "pattern_mismatch", retryable: false },
      },
    };
    const text = extractMcpErrorText(output);
    expect(text).toBeDefined();
    expect(text).toContain("pattern_mismatch");
    expect(classifyMcpError(text)).toBe("invalid_input");
  });

  it("captures but cannot classify a console 500 (5xx stays unknown by design)", () => {
    const output = {
      isError: true,
      error:
        "Rainbond MCP request failed with status 500: object of type 'NoneType' has no len()",
    };
    const text = extractMcpErrorText(output);
    // The reason is captured (non-empty) even though 5xx is intentionally
    // left uncategorized — message presence is what unblocks diagnosis.
    expect(text).toContain("NoneType");
    expect(classifyMcpError(text)).toBe("unknown");
  });
});

// extractMcpErrorDisplay: store/show the clean human reason while classification
// keeps the rich blob. Mirrors the console K1 "200 + isError" envelope shape.
describe("extractMcpErrorDisplay (clean reason for storage/report)", () => {
  it("prefers structuredContent.msg_show over the content[].text JSON blob", () => {
    const err = {
      status_code: 404,
      error_code: 404,
      msg: "tool execution error",
      msg_show: "组件不存在",
    };
    const output = {
      isError: true,
      content: [{ type: "text", text: JSON.stringify(err) }],
      structuredContent: err,
    };
    // display is clean...
    expect(extractMcpErrorDisplay(output)).toBe("组件不存在");
    // ...while classification still sees the status code in the blob.
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("not_found");
  });

  it("uses msg_show, not the generic msg, on the catch-all envelope", () => {
    const err = {
      status_code: 500,
      msg: "tool execution error",
      msg_show: "集群接口返回错误状态 502",
    };
    expect(
      extractMcpErrorDisplay({ isError: true, structuredContent: err })
    ).toBe("集群接口返回错误状态 502");
  });

  it("keeps the K2 dependency-conflict guidance as the display reason", () => {
    const err = {
      status_code: 412,
      msg_show: "组件 web 被组件 api、worker 依赖，请先解除依赖再删除",
      details: { reason: "dependency_conflict", retryable: false },
    };
    expect(
      extractMcpErrorDisplay({ isError: true, structuredContent: err })
    ).toBe("组件 web 被组件 api、worker 依赖，请先解除依赖再删除");
  });

  it("falls back to the transport error string when no structured reason exists", () => {
    const output = {
      isError: true,
      error: "Rainbond MCP request failed with status 404: 组件不存在",
    };
    expect(extractMcpErrorDisplay(output)).toBe(
      "Rainbond MCP request failed with status 404: 组件不存在"
    );
  });
});

// structuredReasonCode: console's authoritative details.reason becomes the
// error_code, fixing the dependency-conflict-classified-as-unknown gap.
describe("structuredReasonCode (authoritative error_code from details.reason)", () => {
  it("returns the console details.reason", () => {
    const output = {
      isError: true,
      structuredContent: {
        status_code: 412,
        msg_show: "组件被ruoyi-admin依赖，不可删除。请先在依赖管理中解除依赖关系后再删除该组件。",
        details: { reason: "dependency_conflict", retryable: false },
      },
    };
    // Real production shape: text inference alone yields "unknown" (no 412 /
    // English keyword), but the structured reason is authoritative.
    expect(classifyMcpError(extractMcpErrorText(output))).toBe("unknown");
    expect(structuredReasonCode(output)).toBe("dependency_conflict");
  });

  it("returns undefined when there is no details.reason (so classify takes over)", () => {
    expect(structuredReasonCode({ isError: true })).toBeUndefined();
    expect(
      structuredReasonCode({ isError: true, structuredContent: { msg_show: "x" } })
    ).toBeUndefined();
    expect(
      structuredReasonCode({
        isError: true,
        structuredContent: { details: { retryable: false } },
      })
    ).toBeUndefined();
    expect(structuredReasonCode(undefined)).toBeUndefined();
  });
});
