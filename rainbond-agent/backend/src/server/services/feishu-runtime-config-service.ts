import { z } from "zod";
import type { FeishuConfig } from "../config/feishu-config.js";
import type { KubeSecretCrypto } from "../integrations/kubernetes/kube-secret-crypto.js";
import type {
  FeishuRuntimeConfigRecord,
  FeishuRuntimeConfigStore,
} from "../stores/feishu-runtime-config-store.js";

const updateSchema = z
  .object({
    enabled: z.boolean(),
    app_id: z.string().trim().min(1).max(128),
    app_secret: z.string().max(512).optional(),
    identity_snapshot_ttl_days: z.number().int().min(1).max(30).optional(),
    expected_revision: z.number().int().min(0),
    reset_bindings: z.boolean().optional(),
  })
  .strict();

export interface FeishuRuntimePublicConfig {
  enterprise_id: string;
  enabled: boolean;
  app_id: string;
  identity_snapshot_ttl_days: number;
  has_app_secret: boolean;
  app_secret_masked?: string;
  config_revision: number;
}

export interface FeishuRuntimeConfigServiceOptions {
  store: FeishuRuntimeConfigStore;
  crypto: KubeSecretCrypto;
  defaults: FeishuConfig;
  onChanged?: (config: FeishuConfig, record: FeishuRuntimeConfigRecord) => Promise<void> | void;
  hasActiveBindings?: (enterpriseId: string) => Promise<boolean>;
  resetBindings?: (enterpriseId: string) => Promise<void>;
}

export class FeishuRuntimeConfigError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number
  ) {
    super(message);
    this.name = "FeishuRuntimeConfigError";
  }
}

export class FeishuRuntimeConfigService {
  private readonly store: FeishuRuntimeConfigStore;
  private readonly crypto: KubeSecretCrypto;
  private readonly defaults: FeishuConfig;
  private readonly onChanged?: FeishuRuntimeConfigServiceOptions["onChanged"];
  private readonly hasActiveBindings?: FeishuRuntimeConfigServiceOptions["hasActiveBindings"];
  private readonly resetBindings?: FeishuRuntimeConfigServiceOptions["resetBindings"];

  constructor(options: FeishuRuntimeConfigServiceOptions) {
    this.store = options.store;
    this.crypto = options.crypto;
    this.defaults = options.defaults;
    this.onChanged = options.onChanged;
    this.hasActiveBindings = options.hasActiveBindings;
    this.resetBindings = options.resetBindings;
  }

  async getPublicConfig(
    enterpriseId: string,
    importedBy: string
  ): Promise<FeishuRuntimePublicConfig> {
    const record = await this.getOrImportLegacy(enterpriseId, importedBy);
    return record ? toPublicConfig(record) : emptyPublicConfig(enterpriseId);
  }

  async getRuntimeConfig(enterpriseId: string): Promise<FeishuConfig | null> {
    const record = await this.store.get(enterpriseId);
    return record ? this.toRuntimeConfig(record) : null;
  }

  async getIdentitySnapshotTtlMs(enterpriseId: string): Promise<number> {
    const record = await this.store.get(enterpriseId);
    return record
      ? record.identitySnapshotTtlDays * 24 * 60 * 60 * 1000
      : this.defaults.identitySnapshotTtlMs;
  }

  async getLatestRuntimeConfig(): Promise<FeishuConfig | null> {
    const record = await this.store.getLatest();
    return record ? this.toRuntimeConfig(record) : null;
  }

  async update(
    enterpriseId: string,
    updatedBy: string,
    input: unknown
  ): Promise<FeishuRuntimePublicConfig> {
    const parsed = updateSchema.safeParse(input);
    if (!parsed.success) {
      throw new FeishuRuntimeConfigError(
        "Invalid Feishu configuration",
        "invalid_feishu_config",
        400
      );
    }
    const existing = await this.store.get(enterpriseId);
    const identitySnapshotTtlDays =
      parsed.data.identity_snapshot_ttl_days ??
      existing?.identitySnapshotTtlDays ??
      toIdentitySnapshotTtlDays(this.defaults.identitySnapshotTtlMs);
    const appSecret = parsed.data.app_secret?.trim() || "";
    const encryptedSecret = appSecret
      ? this.crypto.encrypt(appSecret)
      : existing?.appSecretEncrypted;
    if (parsed.data.enabled && !encryptedSecret) {
      throw new FeishuRuntimeConfigError(
        "App Secret is required when Feishu is enabled",
        "feishu_secret_required",
        400
      );
    }

    if (existing && existing.appId !== parsed.data.app_id) {
      const hasBindings = await this.hasActiveBindings?.(enterpriseId);
      if (hasBindings && !parsed.data.reset_bindings) {
        throw new FeishuRuntimeConfigError(
          "Changing App ID requires binding reset confirmation",
          "app_id_change_requires_confirmation",
          409
        );
      }
    }

    const saved = await this.store.upsert({
      enterpriseId,
      enabled: parsed.data.enabled,
      appId: parsed.data.app_id,
      appSecretEncrypted: encryptedSecret ?? "",
      identitySnapshotTtlDays,
      expectedRevision: parsed.data.expected_revision,
      updatedBy,
    });
    if (!saved) {
      throw new FeishuRuntimeConfigError(
        "Feishu configuration was updated by another request",
        "config_revision_conflict",
        409
      );
    }
    if (existing && existing.appId !== parsed.data.app_id) {
      await this.resetBindings?.(enterpriseId);
    }
    await this.onChanged?.(this.toRuntimeConfig(saved), saved);
    return toPublicConfig(saved);
  }

  async delete(
    enterpriseId: string,
    expectedRevision: number
  ): Promise<void> {
    const deleted = await this.store.delete(enterpriseId, expectedRevision);
    if (!deleted) {
      throw new FeishuRuntimeConfigError(
        "Feishu configuration was updated by another request",
        "config_revision_conflict",
        409
      );
    }
    await this.resetBindings?.(enterpriseId);
  }

  private async getOrImportLegacy(
    enterpriseId: string,
    importedBy: string
  ): Promise<FeishuRuntimeConfigRecord | null> {
    const existing = await this.store.get(enterpriseId);
    if (existing) return existing;
    if (!this.defaults.appId || !this.defaults.appSecret) return null;
    const encrypted = this.crypto.encrypt(this.defaults.appSecret);
    if (!encrypted) return null;
    const imported = await this.store.upsert({
      enterpriseId,
      enabled: this.defaults.enabled,
      appId: this.defaults.appId,
      appSecretEncrypted: encrypted,
      identitySnapshotTtlDays: toIdentitySnapshotTtlDays(
        this.defaults.identitySnapshotTtlMs
      ),
      expectedRevision: 0,
      updatedBy: importedBy,
    });
    if (!imported) return this.store.get(enterpriseId);
    await this.onChanged?.(this.toRuntimeConfig(imported), imported);
    return imported;
  }

  private toRuntimeConfig(record: FeishuRuntimeConfigRecord): FeishuConfig {
    const appSecret = this.crypto.decrypt(record.appSecretEncrypted);
    if (!appSecret) {
      throw new FeishuRuntimeConfigError(
        "Stored App Secret cannot be decrypted",
        "feishu_secret_unavailable",
        503
      );
    }
    return {
      ...this.defaults,
      enabled: record.enabled,
      appId: record.appId,
      appSecret,
      identitySnapshotTtlMs:
        record.identitySnapshotTtlDays * 24 * 60 * 60 * 1000,
    };
  }
}

function toPublicConfig(record: FeishuRuntimeConfigRecord): FeishuRuntimePublicConfig {
  return {
    enterprise_id: record.enterpriseId,
    enabled: record.enabled,
    app_id: record.appId,
    identity_snapshot_ttl_days: record.identitySnapshotTtlDays,
    has_app_secret: Boolean(record.appSecretEncrypted),
    ...(record.appSecretEncrypted ? { app_secret_masked: "********" } : {}),
    config_revision: record.configRevision,
  };
}

function emptyPublicConfig(enterpriseId: string): FeishuRuntimePublicConfig {
  return {
    enterprise_id: enterpriseId,
    enabled: false,
    app_id: "",
    identity_snapshot_ttl_days: 1,
    has_app_secret: false,
    config_revision: 0,
  };
}

function toIdentitySnapshotTtlDays(ttlMs: number): number {
  const days = Math.round(ttlMs / (24 * 60 * 60 * 1000));
  return Math.max(1, Math.min(days, 30));
}
