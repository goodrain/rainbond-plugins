import { describe, expect, it } from "vitest";
import { hashValue, redactSecrets, truncateText } from "./sanitize.js";

describe("agent telemetry sanitize", () => {
  it("redacts secret-like keys recursively", () => {
    expect(
      redactSecrets({
        token: "abc",
        nested: { Authorization: "Bearer abc", keep: "ok" },
      })
    ).toEqual({
      token: "[REDACTED]",
      nested: { Authorization: "[REDACTED]", keep: "ok" },
    });
  });

  it("removes raw session conversation identifiers recursively", () => {
    expect(
      redactSecrets({
        team_name: "team-a",
        chat_id: "oc_sensitive",
        open_id: "ou_sensitive",
        union_id: "on_sensitive",
        nested: {
          conversationKey: "app:tenant:chat-1",
          safe: true,
        },
      })
    ).toEqual({
      team_name: "team-a",
      nested: { safe: true },
    });
  });

  it("redacts Feishu configuration and shared Kubernetes credential material", () => {
    expect(
      redactSecrets({
        app_secret: "feishu-secret",
        kubeconfig: "apiVersion: v1",
        callback_token: "callback-secret",
        cookie: "session=secret",
      })
    ).toEqual({
      app_secret: "[REDACTED]",
      kubeconfig: "[REDACTED]",
      callback_token: "[REDACTED]",
      cookie: "[REDACTED]",
    });
  });

  it("truncates long text", () => {
    expect(truncateText("x".repeat(20), 8)).toBe("xxxxxxxx");
  });

  it("hashes values with stable salt", () => {
    expect(hashValue("user-1", "salt")).toBe(hashValue("user-1", "salt"));
    expect(hashValue("user-1", "salt")).not.toBe("user-1");
  });
});
