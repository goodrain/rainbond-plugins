import type * as Lark from "@larksuiteoapi/node-sdk";
import type { FeishuConfig } from "../../config/feishu-config.js";
import type { FeishuStore } from "../../stores/feishu-store.js";
import {
  registerFeishuEventDispatcher,
  type ApprovalActionPreflight,
} from "./event-dispatcher.js";
import {
  createFeishuSdk,
  type FeishuSdk,
} from "./sdk-factory.js";

export interface FeishuWsClientLike {
  start(params: { eventDispatcher: Lark.EventDispatcher }): Promise<void>;
  close(params?: { force?: boolean }): void;
  getConnectionStatus(): {
    state: Lark.WSConnectionState;
    lastConnectTime?: number;
    nextConnectTime?: number;
    reconnectAttempts: number;
  };
}

export interface FeishuClientSdk extends Omit<FeishuSdk, "wsClient"> {
  wsClient: FeishuWsClientLike;
}

export interface FeishuClientStatus {
  enabled: boolean;
  state: "disabled" | "stopped" | "starting" | Lark.WSConnectionState;
  reconnectAttempts?: number;
  lastConnectTime?: number;
  nextConnectTime?: number;
}

export interface FeishuClientRuntimeOptions {
  config: FeishuConfig;
  store: FeishuStore;
  approvalActionPreflight?: ApprovalActionPreflight;
  sdkFactory?: (config: FeishuConfig) => FeishuClientSdk;
}

export class FeishuClientRuntime {
  private readonly config: FeishuConfig;
  private readonly store: FeishuStore;
  private readonly sdkFactory: (config: FeishuConfig) => FeishuClientSdk;
  private readonly approvalActionPreflight?: ApprovalActionPreflight;
  private sdk?: FeishuClientSdk;
  private startPromise?: Promise<void>;
  private started = false;
  private failed = false;
  private generation = 0;
  private closed = false;

  constructor(options: FeishuClientRuntimeOptions) {
    this.config = options.config;
    this.store = options.store;
    this.approvalActionPreflight = options.approvalActionPreflight;
    this.sdkFactory = options.sdkFactory ?? createFeishuSdk;
  }

  async start(): Promise<void> {
    if (!this.config.enabled || this.closed || this.started) return;
    if (this.startPromise) return this.startPromise;

    const generation = this.generation;
    this.failed = false;
    const startPromise = this.startClient();
    this.startPromise = startPromise;
    try {
      await startPromise;
      if (generation !== this.generation) return;
      this.started = true;
    } catch (error) {
      if (generation !== this.generation) return;
      this.failed = true;
      this.sdk?.wsClient.close({ force: true });
      this.sdk = undefined;
      throw error;
    } finally {
      if (this.startPromise === startPromise) this.startPromise = undefined;
    }
  }

  close(): void {
    this.closed = true;
    this.stopClient();
  }

  async reconfigure(): Promise<void> {
    if (this.closed) return;
    this.stopClient();
    await this.start();
  }

  private stopClient(): void {
    this.generation += 1;
    this.started = false;
    this.startPromise = undefined;
    this.failed = false;
    this.sdk?.wsClient.close({ force: true });
    this.sdk = undefined;
  }

  getStatus(): FeishuClientStatus {
    if (!this.config.enabled) return { enabled: false, state: "disabled" };
    if (this.failed) return { enabled: true, state: "failed" };
    if (!this.sdk) return { enabled: true, state: "stopped" };
    if (this.startPromise && !this.started) {
      return { enabled: true, state: "starting" };
    }

    const status = this.sdk.wsClient.getConnectionStatus();
    return {
      enabled: true,
      state: status.state,
      reconnectAttempts: status.reconnectAttempts,
      ...(status.lastConnectTime === undefined
        ? {}
        : { lastConnectTime: status.lastConnectTime }),
      ...(status.nextConnectTime === undefined
        ? {}
        : { nextConnectTime: status.nextConnectTime }),
    };
  }

  getRestClient(): Lark.Client | undefined {
    return this.sdk?.client;
  }

  private async startClient(): Promise<void> {
    const sdk = this.sdkFactory(this.config);
    this.sdk = sdk;
    registerFeishuEventDispatcher({
      appId: this.config.appId,
      store: this.store,
      eventDispatcher: sdk.eventDispatcher,
      approvalActionPreflight: this.approvalActionPreflight,
    });
    await sdk.wsClient.start({ eventDispatcher: sdk.eventDispatcher });
  }
}

interface LifecycleServer {
  listening?: boolean;
  once(event: "listening" | "close", listener: () => void): unknown;
}

export function attachFeishuClientLifecycle(
  server: LifecycleServer,
  runtime: FeishuClientRuntime,
  onStartError: () => void = () => {
    // Keep errors credential-safe: SDK/request details can contain secrets.
    console.warn("[feishu] websocket client failed to start");
  }
): void {
  const start = () => {
    void runtime.start().catch(() => onStartError());
  };
  if (server.listening) start();
  else server.once("listening", start);
  server.once("close", () => runtime.close());
}
