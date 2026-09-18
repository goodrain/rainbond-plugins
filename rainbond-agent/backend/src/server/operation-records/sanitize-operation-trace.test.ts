import { describe, expect, it } from "vitest";
import { sanitizeOperationTracePayload } from "./sanitize-operation-trace.js";

describe("sanitizeOperationTracePayload", () => {
  it("redacts sensitive keys recursively", () => {
    const input = {
      token: "abc",
      nested: {
        apiKey: "secret",
        safe: "visible",
      },
      items: [{ authorization: "Bearer abc" }],
    };

    expect(sanitizeOperationTracePayload(input)).toEqual({
      token: "***REDACTED***",
      nested: {
        apiKey: "***REDACTED***",
        safe: "visible",
      },
      items: [{ authorization: "***REDACTED***" }],
    });
  });

  it("redacts Kubernetes Secret data and kubeconfig payloads", () => {
    const secret = {
      kind: "Secret",
      metadata: { name: "db-secret", namespace: "default" },
      data: { password: "cGFzcw==" },
      stringData: { username: "root" },
    };

    expect(sanitizeOperationTracePayload(secret)).toEqual({
      kind: "Secret",
      metadata: { name: "db-secret", namespace: "default" },
      data: "***REDACTED***",
      stringData: "***REDACTED***",
    });

    expect(
      sanitizeOperationTracePayload({
        kubeconfig: "apiVersion: v1\nclusters: []",
      })
    ).toEqual({ kubeconfig: "***REDACTED***" });
  });

  it("keeps normalized argv names while removing values from traces", () => {
    const secret = "must-not-be-persisted";
    const sanitized = sanitizeOperationTracePayload({
      extra_argv: [
        "--future-token",
        secret,
        "--override-generation-config={\"authorization\":\"hidden\"}",
        "--enable-prefix-caching",
      ],
      resolved_argv: ["vllm", "serve", "/models/private", "--api-key=hidden"],
      logs: `authorization: Bearer ${secret}`,
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).toContain("--future-token");
    expect(serialized).toContain("--override-generation-config");
    expect(serialized).toContain("--enable-prefix-caching");
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("/models/private");
    expect(serialized).not.toContain("hidden");
  });
});
