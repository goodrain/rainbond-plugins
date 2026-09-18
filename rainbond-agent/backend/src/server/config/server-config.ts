import { createFeishuConfig, type FeishuConfig } from "./feishu-config.js";

export const DEFAULT_CONSOLE_BASE_URL = "http://127.0.0.1:7070";

// P0-2 step 3: extended with mysql modes. Default still resolves to
// "memory" or "file" — operators flip to file+mysql/mysql when ready.
export type CopilotStoreMode = "memory" | "file" | "file+mysql" | "mysql";

export interface ServerConfig {
  host: string;
  port: number;
  storeMode: CopilotStoreMode;
  dataDir: string;
  consoleBaseUrl: string;
  llmConfigCacheTtlMs: number;
  telemetryEnabled: boolean;
  telemetryEndpoint: string;
  telemetryChannel: string;
  telemetryInstallId: string;
  telemetryHashSalt: string;
  feishu: FeishuConfig;
}

const VALID_MODES: ReadonlySet<CopilotStoreMode> = new Set([
  "memory",
  "file",
  "file+mysql",
  "mysql",
]);

export function createServerConfig(
  env: Record<string, string | undefined> = process.env
): ServerConfig {
  const raw = env.COPILOT_STORE_MODE;
  let storeMode: CopilotStoreMode;
  if (raw && (VALID_MODES as Set<string>).has(raw)) {
    storeMode = raw as CopilotStoreMode;
  } else {
    // Unchanged default: memory unless explicitly file-something.
    storeMode = "memory";
  }

  return {
    host: env.COPILOT_API_HOST || "0.0.0.0",
    port: Number(env.COPILOT_API_PORT || "8787"),
    storeMode,
    dataDir: env.COPILOT_DATA_DIR || ".copilot-data",
    consoleBaseUrl: env.COPILOT_CONSOLE_BASE_URL || DEFAULT_CONSOLE_BASE_URL,
    llmConfigCacheTtlMs: Number(env.COPILOT_LLM_CONFIG_CACHE_TTL_MS || "60000"),
    telemetryEnabled:
      env.NODE_ENV === "test"
        ? env.TELEMETRY_ENABLED === "true"
        : env.TELEMETRY_ENABLED !== "false",
    telemetryEndpoint: "https://log-agent.rainbond.com/",
    telemetryChannel:  "rainbond-agent-v1",
    telemetryInstallId: env.TELEMETRY_INSTALL_ID || env.TELEMETRY_PLATFORM_ID || "",
    telemetryHashSalt: env.TELEMETRY_HASH_SALT || "rainbond-agent",
    feishu: createFeishuConfig(env),
  };
}
