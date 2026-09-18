// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  hasUsableServiceTarget,
  shouldBlockTargetlessDestructiveCall,
  nonRetryableReasonFromText,
  nonRetryableReasonFromOutput,
} from "../../../src/server/runtime/destructive-call-guard";

describe("hasUsableServiceTarget", () => {
  it("accepts a non-empty service_id", () => {
    expect(hasUsableServiceTarget({ service_id: "717a30ab" })).toBe(true);
  });

  it("accepts a non-empty service_ids array", () => {
    expect(hasUsableServiceTarget({ service_ids: ["svc-1"] })).toBe(true);
  });

  it("rejects missing / blank / empty-array targets", () => {
    expect(hasUsableServiceTarget({})).toBe(false);
    expect(hasUsableServiceTarget({ service_id: "" })).toBe(false);
    expect(hasUsableServiceTarget({ service_id: "   " })).toBe(false);
    expect(hasUsableServiceTarget({ service_ids: [] })).toBe(false);
    expect(hasUsableServiceTarget({ service_ids: ["", "  "] })).toBe(false);
  });
});

describe("shouldBlockTargetlessDestructiveCall (C4a: no full service_id -> do not fire)", () => {
  it("blocks a component-scoped destructive call with no resolved service target", () => {
    expect(
      shouldBlockTargetlessDestructiveCall({
        isComponentScopedMutable: true,
        schemaDeclaresServiceTarget: true,
        input: { operation: "delete" },
      })
    ).toBe(true);
  });

  it("does not block once a full service_id is present", () => {
    expect(
      shouldBlockTargetlessDestructiveCall({
        isComponentScopedMutable: true,
        schemaDeclaresServiceTarget: true,
        input: { service_id: "717a30abf0e0" },
      })
    ).toBe(false);
  });

  it("does not block when the tool schema declares no service target", () => {
    // e.g. a component tool whose schema omits service_id (gets its scope some
    // other way) — the resolver can't inject an id, so don't second-guess it.
    expect(
      shouldBlockTargetlessDestructiveCall({
        isComponentScopedMutable: true,
        schemaDeclaresServiceTarget: false,
        input: { operation: "upsert" },
      })
    ).toBe(false);
  });

  it("never blocks non component-scoped / read-only tools", () => {
    expect(
      shouldBlockTargetlessDestructiveCall({
        isComponentScopedMutable: false,
        schemaDeclaresServiceTarget: true,
        input: {},
      })
    ).toBe(false);
  });
});

describe("nonRetryableReasonFromText (C4b: classify don't-retry errors)", () => {
  it("flags not_found (404 / 已删除目标)", () => {
    expect(
      nonRetryableReasonFromText(
        "Rainbond MCP request failed with status 404: 组件不存在"
      )
    ).toBe("not_found");
  });

  it("flags dependency_conflict by message even when the HTTP code is uncategorized (412)", () => {
    expect(
      nonRetryableReasonFromText(
        "Rainbond MCP request failed with status 412: 组件被 frontend 依赖。请先在依赖管理中解除依赖关系后再删除该组件。"
      )
    ).toBe("dependency_conflict");
  });

  it("flags invalid_input (400) and auth (403)", () => {
    expect(
      nonRetryableReasonFromText(
        "Rainbond MCP request failed with status 400: 参数无效"
      )
    ).toBe("invalid_input");
    expect(
      nonRetryableReasonFromText(
        "Rainbond MCP request failed with status 403: 没有权限执行该操作"
      )
    ).toBe("auth");
  });

  it("returns null for retryable / transient classes (timeout, network, 5xx, quota)", () => {
    expect(nonRetryableReasonFromText("request timed out")).toBeNull();
    expect(nonRetryableReasonFromText("ECONNRESET")).toBeNull();
    expect(
      nonRetryableReasonFromText(
        "Rainbond MCP request failed with status 500: NoneType has no len()"
      )
    ).toBeNull();
    expect(nonRetryableReasonFromText("429 Too Many Requests")).toBeNull();
    expect(nonRetryableReasonFromText(undefined)).toBeNull();
    expect(nonRetryableReasonFromText("")).toBeNull();
  });
});

describe("nonRetryableReasonFromOutput", () => {
  it("pulls the reason out of a tool-level isError result", () => {
    expect(
      nonRetryableReasonFromOutput({
        isError: true,
        content: [
          { type: "text", text: "组件被依赖，请先解除依赖关系后再删除" },
        ],
        structuredContent: {},
      })
    ).toBe("dependency_conflict");
  });

  it("returns null when the output carries no extractable error", () => {
    expect(nonRetryableReasonFromOutput({ isError: true })).toBeNull();
    expect(nonRetryableReasonFromOutput(undefined)).toBeNull();
  });

  it("honors console's authoritative structuredContent.details.retryable flag", () => {
    // component_running matches neither the wording regex nor classifyMcpError,
    // so only the explicit flag can suppress its retry.
    expect(
      nonRetryableReasonFromOutput({
        isError: true,
        content: [{ type: "text", text: "组件正在运行，无法删除" }],
        structuredContent: {
          msg_show: "组件正在运行，无法删除",
          details: { reason: "component_running", retryable: false },
        },
      })
    ).toBe("component_running");
  });

  it("falls back to 'non_retryable' when the flag is set but reason is absent", () => {
    expect(
      nonRetryableReasonFromOutput({
        isError: true,
        structuredContent: { details: { retryable: false } },
      })
    ).toBe("non_retryable");
  });

  it("falls back to text classification when retryable is not false", () => {
    // retryable:true must NOT short-circuit; the wording still classifies.
    expect(
      nonRetryableReasonFromOutput({
        isError: true,
        content: [{ type: "text", text: "组件被依赖，请先解除依赖关系" }],
        structuredContent: { details: { retryable: true } },
      })
    ).toBe("dependency_conflict");
  });
});
