// @vitest-environment node
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryFeishuStore } from "../../stores/feishu-store.js";
import type { FeishuConfig } from "../../config/feishu-config.js";
import {
  attachFeishuClientLifecycle,
  FeishuClientRuntime,
  type FeishuClientSdk,
} from "./client.js";
import { createCopilotApiServer } from "../../http.js";

function config(enabled: boolean): FeishuConfig {
  return {
    enabled,
    appId: enabled ? "cli_0123456789abcdef" : "",
    appSecret: enabled ? "super-secret" : "",
    bindingCodeTtlMs: 600_000,
    identitySnapshotTtlMs: 86_400_000,
    cardUpdateIntervalMs: 500,
    inboxWorkerConcurrency: 2,
    outboxWorkerConcurrency: 2,
    maxAttempts: 8,
    bindingCodeRateLimitPerMinute: 3,
    bindAttemptLimitPerTenMinutes: 5,
    messageRateLimitPerMinute: 10,
  };
}

function fakeSdk(): FeishuClientSdk & {
  start: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  register: ReturnType<typeof vi.fn>;
} {
  const start = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn();
  const register = vi.fn().mockReturnThis();
  return {
    client: {} as never,
    wsClient: {
      start,
      close,
      getConnectionStatus: () => ({
        state: "connected" as const,
        reconnectAttempts: 0,
      }),
    },
    eventDispatcher: { register } as never,
    start,
    close,
    register,
  };
}

describe("Feishu client runtime", () => {
  it("does not create SDK clients, network work, or timers while disabled", async () => {
    const sdkFactory = vi.fn();
    const runtime = new FeishuClientRuntime({
      config: config(false),
      store: createInMemoryFeishuStore(),
      sdkFactory,
    });

    await runtime.start();
    runtime.close();

    expect(sdkFactory).not.toHaveBeenCalled();
    expect(runtime.getStatus()).toEqual({ enabled: false, state: "disabled" });
  });

  it("lazily starts WSClient with the registered dispatcher and closes it", async () => {
    const sdk = fakeSdk();
    const runtime = new FeishuClientRuntime({
      config: config(true),
      store: createInMemoryFeishuStore(),
      sdkFactory: () => sdk,
    });

    expect(sdk.start).not.toHaveBeenCalled();
    await runtime.start();

    expect(sdk.register).toHaveBeenCalledOnce();
    expect(sdk.start).toHaveBeenCalledWith({
      eventDispatcher: sdk.eventDispatcher,
    });
    expect(runtime.getStatus()).toEqual({
      enabled: true,
      state: "connected",
      reconnectAttempts: 0,
    });

    runtime.close();
    expect(sdk.close).toHaveBeenCalledWith({ force: true });
    expect(runtime.getStatus()).toEqual({ enabled: true, state: "stopped" });
  });

  it("starts only after HTTP listening and closes with the server", async () => {
    const sdk = fakeSdk();
    const runtime = new FeishuClientRuntime({
      config: config(true),
      store: createInMemoryFeishuStore(),
      sdkFactory: () => sdk,
    });
    const server = new EventEmitter();

    attachFeishuClientLifecycle(server, runtime);
    expect(sdk.start).not.toHaveBeenCalled();

    server.emit("listening");
    await vi.waitFor(() => expect(sdk.start).toHaveBeenCalledOnce());
    server.emit("close");
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("stays stopped when close races with an in-flight start", async () => {
    const sdk = fakeSdk();
    let resolveStart!: () => void;
    sdk.start.mockImplementationOnce(
      () => new Promise<void>((resolve) => (resolveStart = resolve))
    );
    const runtime = new FeishuClientRuntime({
      config: config(true),
      store: createInMemoryFeishuStore(),
      sdkFactory: () => sdk,
    });

    const starting = runtime.start();
    runtime.close();
    resolveStart();
    await starting;

    expect(runtime.getStatus()).toEqual({ enabled: true, state: "stopped" });
    expect(sdk.close).toHaveBeenCalledOnce();
    await runtime.start();
    expect(sdk.start).toHaveBeenCalledOnce();
  });

  it("does not start from a late listening event after server close", async () => {
    const sdk = fakeSdk();
    const runtime = new FeishuClientRuntime({
      config: config(true),
      store: createInMemoryFeishuStore(),
      sdkFactory: () => sdk,
    });
    const server = new EventEmitter();

    attachFeishuClientLifecycle(server, runtime);
    server.emit("close");
    server.emit("listening");
    await Promise.resolve();

    expect(sdk.start).not.toHaveBeenCalled();
    expect(runtime.getStatus()).toEqual({ enabled: true, state: "stopped" });
  });

  it("exposes only sanitized failure state when startup rejects", async () => {
    const sdk = fakeSdk();
    sdk.start.mockRejectedValueOnce(new Error("secret=super-secret"));
    const runtime = new FeishuClientRuntime({
      config: config(true),
      store: createInMemoryFeishuStore(),
      sdkFactory: () => sdk,
    });

    await expect(runtime.start()).rejects.toThrow(/secret=/);
    expect(JSON.stringify(runtime.getStatus())).not.toContain("super-secret");
    expect(runtime.getStatus()).toEqual({ enabled: true, state: "failed" });
  });

  it("restarts with a changed in-place configuration without closing permanently", async () => {
    const first = fakeSdk();
    const second = fakeSdk();
    const mutableConfig = config(true);
    const sdkFactory = vi.fn()
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const runtime = new FeishuClientRuntime({
      config: mutableConfig,
      store: createInMemoryFeishuStore(),
      sdkFactory,
    });

    await runtime.start();
    Object.assign(mutableConfig, {
      appId: "cli_reconfigured",
      appSecret: "rotated-secret",
    });
    await runtime.reconfigure();

    expect(first.close).toHaveBeenCalledWith({ force: true });
    expect(second.start).toHaveBeenCalledOnce();
    expect(sdkFactory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        appId: "cli_reconfigured",
        appSecret: "rotated-secret",
      })
    );
  });

  it("refuses an enabled production runtime without durable MySQL stores", () => {
    expect(() =>
      createCopilotApiServer({
        env: {
          NODE_ENV: "test",
          FEISHU_ENABLED: "true",
          FEISHU_APP_ID: "cli_0123456789abcdef",
          FEISHU_APP_SECRET: "super-secret",
          COPILOT_STORE_MODE: "memory",
          COPILOT_DISABLE_RECOVERY_CRON: "1",
          TELEMETRY_ENABLED: "false",
        },
        enableFeishuClientLifecycle: true,
        feishuSdkFactory: () => fakeSdk(),
      })
    ).toThrow("Feishu runtime requires COPILOT_STORE_MODE=mysql or file+mysql");
  });
});
