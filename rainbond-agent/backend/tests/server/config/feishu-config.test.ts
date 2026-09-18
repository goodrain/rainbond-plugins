// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFeishuConfig } from "../../../src/server/config/feishu-config.js";

describe("Feishu config", () => {
  it("is disabled by default without requiring credentials", () => {
    expect(createFeishuConfig({})).toEqual({
      enabled: false,
      appId: "",
      appSecret: "",
      bindingCodeTtlMs: 10 * 60 * 1000,
      identitySnapshotTtlMs: 24 * 60 * 60 * 1000,
      cardUpdateIntervalMs: 500,
      inboxWorkerConcurrency: 2,
      outboxWorkerConcurrency: 2,
      maxAttempts: 8,
      bindingCodeRateLimitPerMinute: 3,
      bindAttemptLimitPerTenMinutes: 5,
      messageRateLimitPerMinute: 10,
    });
  });

  it("requires both credentials only when enabled", () => {
    expect(() => createFeishuConfig({ FEISHU_ENABLED: "true" })).toThrow(
      /FEISHU_APP_ID/
    );
    expect(() =>
      createFeishuConfig({
        FEISHU_ENABLED: "true",
        FEISHU_APP_ID: "cli_test",
      })
    ).toThrow(/FEISHU_APP_SECRET/);

    expect(
      createFeishuConfig({
        FEISHU_ENABLED: "true",
        FEISHU_APP_ID: "cli_test",
        FEISHU_APP_SECRET: "secret-value",
      })
    ).toMatchObject({
      enabled: true,
      appId: "cli_test",
      appSecret: "secret-value",
    });
  });

  it.each([
    ["FEISHU_BINDING_CODE_TTL_SECONDS", "59"],
    ["FEISHU_BINDING_CODE_TTL_SECONDS", "1801"],
    ["FEISHU_IDENTITY_SNAPSHOT_TTL_SECONDS", "59"],
    ["FEISHU_IDENTITY_SNAPSHOT_TTL_SECONDS", "2592001"],
    ["FEISHU_CARD_UPDATE_INTERVAL_MS", "99"],
    ["FEISHU_CARD_UPDATE_INTERVAL_MS", "5001"],
    ["FEISHU_INBOX_WORKER_CONCURRENCY", "0"],
    ["FEISHU_INBOX_WORKER_CONCURRENCY", "33"],
    ["FEISHU_OUTBOX_WORKER_CONCURRENCY", "0"],
    ["FEISHU_OUTBOX_WORKER_CONCURRENCY", "33"],
    ["FEISHU_MAX_ATTEMPTS", "0"],
    ["FEISHU_MAX_ATTEMPTS", "21"],
    ["FEISHU_BINDING_CODE_RATE_LIMIT_PER_MINUTE", "0"],
    ["FEISHU_BINDING_CODE_RATE_LIMIT_PER_MINUTE", "11"],
    ["FEISHU_BIND_ATTEMPT_LIMIT_PER_10_MINUTES", "0"],
    ["FEISHU_BIND_ATTEMPT_LIMIT_PER_10_MINUTES", "21"],
    ["FEISHU_MESSAGE_RATE_LIMIT_PER_MINUTE", "0"],
    ["FEISHU_MESSAGE_RATE_LIMIT_PER_MINUTE", "121"],
  ])("rejects out-of-range %s", (name, value) => {
    expect(() => createFeishuConfig({ [name]: value })).toThrow(name);
  });

  it("rejects malformed booleans and numbers", () => {
    expect(() => createFeishuConfig({ FEISHU_ENABLED: "sometimes" })).toThrow(
      /FEISHU_ENABLED/
    );
    expect(() =>
      createFeishuConfig({ FEISHU_BINDING_CODE_TTL_SECONDS: "10.5" })
    ).toThrow(/FEISHU_BINDING_CODE_TTL_SECONDS/);
  });

  it("never includes the secret value in configuration errors", () => {
    const secret = "do-not-leak-this-app-secret";
    let message = "";
    try {
      createFeishuConfig({
        FEISHU_ENABLED: "true",
        FEISHU_APP_ID: "cli_test",
        FEISHU_APP_SECRET: secret,
        FEISHU_MESSAGE_RATE_LIMIT_PER_MINUTE: "999",
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toContain(secret);
  });
});
