import { describe, expect, it, vi } from "vitest";
import { createFeishuConfig } from "../config/feishu-config.js";
import { createKubeSecretCrypto } from "../integrations/kubernetes/kube-secret-crypto.js";
import { createInMemoryFeishuRuntimeConfigStore } from "../stores/feishu-runtime-config-store.js";
import {
  FeishuRuntimeConfigError,
  FeishuRuntimeConfigService,
} from "./feishu-runtime-config-service.js";

const crypto = createKubeSecretCrypto({
  COPILOT_CREDENTIAL_ENCRYPTION_KEY: "test-only-shared-secret-key",
});

describe("FeishuRuntimeConfigService", () => {
  it("encrypts secrets, masks reads, and keeps the old secret when omitted", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const service = new FeishuRuntimeConfigService({
      store,
      crypto,
      defaults: createFeishuConfig({}),
    });

    const created = await service.update("ent-1", "u-1", {
      enabled: true,
      app_id: "cli_app_one",
      app_secret: "plain-secret-never-return",
      expected_revision: 0,
    });
    expect(created).toEqual({
      enterprise_id: "ent-1",
      enabled: true,
      app_id: "cli_app_one",
      identity_snapshot_ttl_days: 1,
      has_app_secret: true,
      app_secret_masked: "********",
      config_revision: 1,
    });
    const persisted = await store.get("ent-1");
    expect(persisted?.appSecretEncrypted).not.toContain("plain-secret-never-return");
    expect(crypto.decrypt(persisted?.appSecretEncrypted)).toBe(
      "plain-secret-never-return"
    );

    await service.update("ent-1", "u-1", {
      enabled: false,
      app_id: "cli_app_one",
      app_secret: "",
      expected_revision: 1,
    });
    expect(crypto.decrypt((await store.get("ent-1"))?.appSecretEncrypted)).toBe(
      "plain-secret-never-return"
    );
  });

  it("persists a 1-30 day binding authorization duration", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const onChanged = vi.fn();
    const service = new FeishuRuntimeConfigService({
      store,
      crypto,
      defaults: createFeishuConfig({}),
      onChanged,
    });

    await expect(
      service.update("ent-1", "u-1", {
        enabled: false,
        app_id: "cli_app",
        app_secret: "secret",
        identity_snapshot_ttl_days: 7,
        expected_revision: 0,
      })
    ).resolves.toMatchObject({ identity_snapshot_ttl_days: 7 });
    await expect(service.getRuntimeConfig("ent-1")).resolves.toMatchObject({
      identitySnapshotTtlMs: 7 * 24 * 60 * 60 * 1000,
    });
    await expect(service.getIdentitySnapshotTtlMs("ent-1")).resolves.toBe(
      7 * 24 * 60 * 60 * 1000
    );
    expect(await store.get("ent-1")).toMatchObject({
      identitySnapshotTtlDays: 7,
    });
    expect(onChanged).toHaveBeenCalledWith(
      expect.objectContaining({ identitySnapshotTtlMs: 7 * 24 * 60 * 60 * 1000 }),
      expect.objectContaining({ identitySnapshotTtlDays: 7 })
    );

    for (const invalidDays of [0, 31]) {
      await expect(
        service.update("ent-1", "u-1", {
          enabled: false,
          app_id: "cli_app",
          identity_snapshot_ttl_days: invalidDays,
          expected_revision: 1,
        })
      ).rejects.toMatchObject({ code: "invalid_feishu_config", statusCode: 400 });
    }
  });

  it("rejects stale revisions and enabling incomplete configuration", async () => {
    const service = new FeishuRuntimeConfigService({
      store: createInMemoryFeishuRuntimeConfigStore(),
      crypto,
      defaults: createFeishuConfig({}),
    });
    await expect(
      service.update("ent-1", "u-1", {
        enabled: true,
        app_id: "cli_app",
        expected_revision: 0,
      })
    ).rejects.toMatchObject({ code: "feishu_secret_required", statusCode: 400 });

    await service.update("ent-1", "u-1", {
      enabled: false,
      app_id: "cli_app",
      app_secret: "secret",
      expected_revision: 0,
    });
    await expect(
      service.update("ent-1", "u-1", {
        enabled: true,
        app_id: "cli_app",
        expected_revision: 0,
      })
    ).rejects.toBeInstanceOf(FeishuRuntimeConfigError);
  });

  it("imports legacy environment configuration only when the database is empty", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const onChanged = vi.fn();
    const service = new FeishuRuntimeConfigService({
      store,
      crypto,
      defaults: createFeishuConfig({
        FEISHU_ENABLED: "true",
        FEISHU_APP_ID: "cli_legacy",
        FEISHU_APP_SECRET: "legacy-secret",
      }),
      onChanged,
    });

    await expect(service.getPublicConfig("ent-1", "legacy-import")).resolves.toMatchObject({
      app_id: "cli_legacy",
      config_revision: 1,
    });
    await service.getPublicConfig("ent-1", "legacy-import");
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(crypto.decrypt((await store.get("ent-1"))?.appSecretEncrypted)).toBe(
      "legacy-secret"
    );
  });

  it("requires confirmation and invalidates bindings when App ID changes or config is deleted", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const resetBindings = vi.fn();
    const service = new FeishuRuntimeConfigService({
      store,
      crypto,
      defaults: createFeishuConfig({}),
      hasActiveBindings: async () => true,
      resetBindings,
    });
    await service.update("ent-1", "u-1", {
      enabled: true,
      app_id: "cli_old",
      app_secret: "secret",
      expected_revision: 0,
    });

    await expect(service.update("ent-1", "u-1", {
      enabled: true,
      app_id: "cli_new",
      expected_revision: 1,
    })).rejects.toMatchObject({ code: "app_id_change_requires_confirmation" });
    expect(resetBindings).not.toHaveBeenCalled();

    await service.update("ent-1", "u-1", {
      enabled: true,
      app_id: "cli_new",
      expected_revision: 1,
      reset_bindings: true,
    });
    expect(resetBindings).toHaveBeenCalledWith("ent-1");

    await service.delete("ent-1", 2);
    expect(resetBindings).toHaveBeenCalledTimes(2);
  });
});
