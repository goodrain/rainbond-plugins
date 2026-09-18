export interface FeishuConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  bindingCodeTtlMs: number;
  identitySnapshotTtlMs: number;
  cardUpdateIntervalMs: number;
  inboxWorkerConcurrency: number;
  outboxWorkerConcurrency: number;
  maxAttempts: number;
  bindingCodeRateLimitPerMinute: number;
  bindAttemptLimitPerTenMinutes: number;
  messageRateLimitPerMinute: number;
}

function parseBoolean(name: string, raw: string | undefined, fallback: boolean): boolean {
  if (raw == null || raw.trim() === "") return fallback;
  if (/^(1|true|yes|on)$/i.test(raw.trim())) return true;
  if (/^(0|false|no|off)$/i.test(raw.trim())) return false;
  throw new Error(`${name} must be a boolean`);
}

function parseInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = env[name];
  if (raw == null || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

export function createFeishuConfig(
  env: Record<string, string | undefined> = process.env
): FeishuConfig {
  const enabled = parseBoolean("FEISHU_ENABLED", env.FEISHU_ENABLED, false);
  const appId = (env.FEISHU_APP_ID || "").trim();
  const appSecret = (env.FEISHU_APP_SECRET || "").trim();
  if (enabled && !appId) throw new Error("FEISHU_APP_ID is required when Feishu is enabled");
  if (enabled && !appSecret) {
    throw new Error("FEISHU_APP_SECRET is required when Feishu is enabled");
  }

  return {
    enabled,
    appId,
    appSecret,
    bindingCodeTtlMs:
      parseInteger(env, "FEISHU_BINDING_CODE_TTL_SECONDS", 600, 60, 1800) * 1000,
    identitySnapshotTtlMs:
      parseInteger(env, "FEISHU_IDENTITY_SNAPSHOT_TTL_SECONDS", 86400, 60, 2592000) * 1000,
    cardUpdateIntervalMs: parseInteger(
      env,
      "FEISHU_CARD_UPDATE_INTERVAL_MS",
      500,
      100,
      5000
    ),
    inboxWorkerConcurrency: parseInteger(
      env,
      "FEISHU_INBOX_WORKER_CONCURRENCY",
      2,
      1,
      32
    ),
    outboxWorkerConcurrency: parseInteger(
      env,
      "FEISHU_OUTBOX_WORKER_CONCURRENCY",
      2,
      1,
      32
    ),
    maxAttempts: parseInteger(env, "FEISHU_MAX_ATTEMPTS", 8, 1, 20),
    bindingCodeRateLimitPerMinute: parseInteger(
      env,
      "FEISHU_BINDING_CODE_RATE_LIMIT_PER_MINUTE",
      3,
      1,
      10
    ),
    bindAttemptLimitPerTenMinutes: parseInteger(
      env,
      "FEISHU_BIND_ATTEMPT_LIMIT_PER_10_MINUTES",
      5,
      1,
      20
    ),
    messageRateLimitPerMinute: parseInteger(
      env,
      "FEISHU_MESSAGE_RATE_LIMIT_PER_MINUTE",
      10,
      1,
      120
    ),
  };
}
