import * as Lark from "@larksuiteoapi/node-sdk";
import type { FeishuConfig } from "../../config/feishu-config.js";

export interface FeishuSdk {
  client: Lark.Client;
  wsClient: Lark.WSClient;
  eventDispatcher: Lark.EventDispatcher;
}

const safeLogger: Lark.Logger = Object.freeze({
  error: () => console.error("[feishu-sdk] error"),
  warn: () => console.warn("[feishu-sdk] warning"),
  info: () => {},
  debug: () => {},
  trace: () => {},
});

export function createFeishuSdk(config: FeishuConfig): FeishuSdk {
  if (!config.enabled) throw new Error("Feishu integration is disabled");
  const common = {
    appId: config.appId,
    appSecret: config.appSecret,
    logger: safeLogger,
    loggerLevel: Lark.LoggerLevel.warn,
  };
  return {
    client: new Lark.Client(common),
    wsClient: new Lark.WSClient(common),
    eventDispatcher: new Lark.EventDispatcher({
      logger: safeLogger,
      loggerLevel: Lark.LoggerLevel.warn,
    }),
  };
}
