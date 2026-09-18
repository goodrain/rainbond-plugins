import { describe, expect, it } from "vitest";
import { createInMemoryFeishuRuntimeConfigStore } from "./feishu-runtime-config-store.js";

describe("InMemoryFeishuRuntimeConfigStore", () => {
  it("creates, compare-and-set updates, and deletes a config", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const created = await store.upsert({
      enterpriseId: "ent-1",
      enabled: true,
      appId: "cli_one",
      appSecretEncrypted: "cipher-one",
      expectedRevision: 0,
      updatedBy: "u-1",
    });
    expect(created).toMatchObject({ configRevision: 1, appId: "cli_one" });

    await expect(
      store.upsert({
        enterpriseId: "ent-1",
        enabled: false,
        appId: "cli_two",
        appSecretEncrypted: "cipher-two",
        expectedRevision: 0,
        updatedBy: "u-2",
      })
    ).resolves.toBeNull();

    const updated = await store.upsert({
      enterpriseId: "ent-1",
      enabled: false,
      appId: "cli_two",
      appSecretEncrypted: "cipher-two",
      expectedRevision: 1,
      updatedBy: "u-2",
    });
    expect(updated).toMatchObject({ configRevision: 2, enabled: false });
    expect(await store.getLatest()).toMatchObject({ enterpriseId: "ent-1" });
    await expect(store.delete("ent-1", 1)).resolves.toBe(false);
    await expect(store.delete("ent-1", 2)).resolves.toBe(true);
    await expect(store.get("ent-1")).resolves.toBeNull();
  });

  it("does not expose mutable references", async () => {
    const store = createInMemoryFeishuRuntimeConfigStore();
    const created = await store.upsert({
      enterpriseId: "ent-1",
      enabled: true,
      appId: "cli_one",
      appSecretEncrypted: "cipher-one",
      expectedRevision: 0,
      updatedBy: "u-1",
    });
    created!.appId = "mutated";
    await expect(store.get("ent-1")).resolves.toMatchObject({ appId: "cli_one" });
  });
});
