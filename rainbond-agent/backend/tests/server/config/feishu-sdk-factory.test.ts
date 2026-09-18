// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import * as Lark from "@larksuiteoapi/node-sdk";
import { createFeishuSdk } from "../../../src/server/channels/feishu/sdk-factory.js";

describe("Feishu SDK factory", () => {
  it("creates official API and WebSocket clients without starting the connection", () => {
    const sdk = createFeishuSdk({
      enabled: true,
      appId: "cli_test",
      appSecret: "secret-value",
      bindingCodeTtlMs: 600_000,
      identitySnapshotTtlMs: 86_400_000,
      cardUpdateIntervalMs: 500,
      inboxWorkerConcurrency: 2,
      outboxWorkerConcurrency: 2,
      maxAttempts: 8,
      bindingCodeRateLimitPerMinute: 3,
      bindAttemptLimitPerTenMinutes: 5,
      messageRateLimitPerMinute: 10,
    });

    expect(sdk.client).toBeInstanceOf(Lark.Client);
    expect(sdk.wsClient).toBeInstanceOf(Lark.WSClient);
    expect(sdk.eventDispatcher).toBeInstanceOf(Lark.EventDispatcher);
    expect(sdk.wsClient.getConnectionStatus().state).toBe("idle");
  });

  it("does not construct clients while disabled", () => {
    expect(() =>
      createFeishuSdk({
        enabled: false,
        appId: "",
        appSecret: "",
        bindingCodeTtlMs: 600_000,
        identitySnapshotTtlMs: 86_400_000,
        cardUpdateIntervalMs: 500,
        inboxWorkerConcurrency: 2,
        outboxWorkerConcurrency: 2,
        maxAttempts: 8,
        bindingCodeRateLimitPerMinute: 3,
        bindAttemptLimitPerTenMinutes: 5,
        messageRateLimitPerMinute: 10,
      })
    ).toThrow(/disabled/);
  });

  it("never forwards SDK log payloads or application secrets", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const trace = vi.spyOn(console, "trace").mockImplementation(() => {});
    const secret = "super-secret-must-not-appear";
    const sdk = createFeishuSdk({
      enabled: true,
      appId: "cli_0123456789abcdef",
      appSecret: secret,
      bindingCodeTtlMs: 600_000,
      identitySnapshotTtlMs: 86_400_000,
      cardUpdateIntervalMs: 500,
      inboxWorkerConcurrency: 2,
      outboxWorkerConcurrency: 2,
      maxAttempts: 8,
      bindingCodeRateLimitPerMinute: 3,
      bindAttemptLimitPerTenMinutes: 5,
      messageRateLimitPerMinute: 10,
    });

    for (const component of [sdk.client, sdk.wsClient, sdk.eventDispatcher]) {
      const logger = (component as unknown as {
        logger: { error: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
      }).logger;
      logger.error("raw request", { app_secret: secret }, new Error(secret));
      logger.warn("raw response", secret);
    }

    const output = JSON.stringify(
      [error, warn, log, info, debug, trace].flatMap((spy) => spy.mock.calls)
    );
    expect(output).not.toContain(secret);
    expect(output).not.toContain("raw request");
    expect(output).not.toContain("raw response");
    expect(error).toHaveBeenCalledWith("[feishu-sdk] error");
    expect(warn).toHaveBeenCalledWith("[feishu-sdk] warning");
    for (const spy of [error, warn, log, info, debug, trace]) spy.mockRestore();
  });
});
