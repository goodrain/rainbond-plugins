import { describe, expect, it } from "vitest";
import { redactKubeSensitiveValue, sanitizeKubeObject } from "./kube-sanitize.js";

describe("kube sanitize", () => {
  it("redacts kubeconfig and secret-like fields recursively", () => {
    const sanitized = sanitizeKubeObject({
      metadata: { name: "demo" },
      token: "plain-token",
      kubeconfig: "apiVersion: v1\nusers: []",
      nested: {
        clientCertificateData: "cert",
        password: "pw",
        value: "visible",
      },
    });

    expect(sanitized).toEqual({
      metadata: { name: "demo" },
      token: "[REDACTED]",
      kubeconfig: "[REDACTED]",
      nested: {
        clientCertificateData: "[REDACTED]",
        password: "[REDACTED]",
        value: "visible",
      },
    });
  });

  it("redacts bearer tokens inside strings", () => {
    expect(redactKubeSensitiveValue("Authorization: Bearer abc.def.ghi")).toBe(
      "Authorization: Bearer [REDACTED]"
    );
  });

  it("redacts Secret data and stringData even when their keys look harmless", () => {
    expect(sanitizeKubeObject({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db" },
      data: { username: "cm9vdA==", api: "c2VjcmV0" },
      stringData: { username: "root" },
    })).toEqual({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db" },
      data: "[REDACTED]",
      stringData: "[REDACTED]",
    });
  });
});
