// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { RequestActor } from "../../../shared/types.js";
import {
  createInMemoryFeishuStore,
  type FeishuStore,
} from "../../stores/feishu-store.js";
import type { FeishuConfig } from "../../config/feishu-config.js";
import {
  BindingService,
  FeishuBindingError,
} from "./binding-service.js";

const BASE_TIME = new Date("2026-07-21T08:00:00.000Z");
const config: FeishuConfig = {
  enabled: true,
  appId: "cli_test",
  appSecret: "secret-value",
  bindingCodeTtlMs: 10 * 60 * 1000,
  identitySnapshotTtlMs: 24 * 60 * 60 * 1000,
  cardUpdateIntervalMs: 500,
  inboxWorkerConcurrency: 2,
  outboxWorkerConcurrency: 2,
  maxAttempts: 8,
  bindingCodeRateLimitPerMinute: 3,
  bindAttemptLimitPerTenMinutes: 5,
  messageRateLimitPerMinute: 10,
};
const admin: RequestActor = {
  tenantId: "shared",
  userId: "user-1",
  username: "alice",
  enterpriseId: "enterprise-1",
  tenantName: "team-1",
  regionName: "region-1",
  sourceSystem: "rainbond-ui",
  authMode: "user_jwt",
  roles: ["enterprise_admin"],
};

function createService(
  store: FeishuStore = createInMemoryFeishuStore(),
  now: () => Date = () => new Date(BASE_TIME),
  onUnbound?: (binding: any) => Promise<void>
) {
  let randomCounter = 0;
  return new BindingService({
    store,
    config,
    now,
    randomBytes: () =>
      Buffer.from([0, 1, 2, 3, 4, 5, 6, (randomCounter += 1)]),
    randomId: (() => {
      let id = 0;
      return () => `generated-${++id}`;
    })(),
    ...(onUnbound ? { onUnbound } : {}),
  });
}

describe("BindingService", () => {
  it("creates an invitation from Console-validated ordinary employee identity", async () => {
    const store = createInMemoryFeishuStore();
    const service = new BindingService({
      store,
      config,
      now: () => new Date(BASE_TIME),
      randomBytes: () => Buffer.from("12345678"),
      randomId: (() => { let id = 0; return () => `employee-${++id}`; })(),
      resolveEmployee: async (_actor, userId) => ({
        userId,
        username: "ordinary-user",
        enterpriseId: "enterprise-1",
        roles: [],
      }),
    });
    const invitation = await service.createBindingCode(admin, "user-7");
    expect(invitation).toMatchObject({ user_id: "user-7", username: "ordinary-user" });
    await service.consumeBindingCode({ code: invitation.code, tenantKey: "tenant", openId: "ou-user-7" });
    await expect(store.getUserBindingByFeishu("tenant", "ou-user-7")).resolves.toMatchObject({
      userId: "user-7",
      rolesSnapshot: [],
    });
  });
  it("applies the configured duration only to bindings created afterward", async () => {
    const mutableConfig = { ...config };
    const store = createInMemoryFeishuStore();
    let randomSeed = 0;
    const service = new BindingService({
      store,
      config: mutableConfig,
      now: () => new Date(BASE_TIME),
      randomBytes: () => Buffer.from(`1234567${randomSeed++}`),
      randomId: (() => {
        let id = 0;
        return () => `duration-${++id}`;
      })(),
    });

    const firstCode = await service.createBindingCode(admin);
    const first = await service.consumeBindingCode({
      code: firstCode.code,
      tenantKey: "tenant-one",
      openId: "ou_one",
    });
    expect(first.snapshot_expires_at).toBe("2026-07-22T08:00:00.000Z");

    await service.unbind(admin, first.binding_id);
    mutableConfig.identitySnapshotTtlMs = 3 * 24 * 60 * 60 * 1000;
    const secondCode = await service.createBindingCode(admin);
    const second = await service.consumeBindingCode({
      code: secondCode.code,
      tenantKey: "tenant-one",
      openId: "ou_one",
    });
    expect(second.snapshot_expires_at).toBe("2026-07-24T08:00:00.000Z");
    expect(first.snapshot_expires_at).toBe("2026-07-22T08:00:00.000Z");
  });

  it("persists only a SHA-256 digest and replaces the previous active code", async () => {
    const store = createInMemoryFeishuStore();
    const createSpy = vi.spyOn(store, "replaceBindingCode");
    const service = createService(store);

    const first = await service.createBindingCode(admin);
    const second = await service.createBindingCode(admin);

    expect(first.code).toMatch(/^RB-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(createSpy).toHaveBeenCalledTimes(2);
    const persisted = createSpy.mock.calls[0][0];
    expect(persisted.codeHash).toBe(
      createHash("sha256").update(first.code).digest("hex")
    );
    expect(JSON.stringify(persisted)).not.toContain(first.code);
    await expect(
      service.consumeBindingCode({
        code: first.code,
        tenantKey: "tenant-key",
        openId: "ou_first",
      })
    ).rejects.toMatchObject({ code: "invalid_binding_code" });
    await expect(
      service.consumeBindingCode({
        code: second.code,
        tenantKey: "tenant-key",
        openId: "ou_second",
      })
    ).resolves.toMatchObject({ status: "active" });
  });

  it("creates enterprise-scoped bindings without team or region defaults", async () => {
    const store = createInMemoryFeishuStore();
    const replaceSpy = vi.spyOn(store, "replaceBindingCode");
    const service = createService(store);
    const enterpriseAdmin = {
      ...admin,
      tenantName: undefined,
      regionName: undefined,
    };

    const created = await service.createBindingCode(enterpriseAdmin);
    expect(created).toMatchObject({
      enterprise_id: "enterprise-1",
      region_name: null,
    });
    expect(replaceSpy.mock.calls[0][0]).not.toHaveProperty("teamName");
    expect(replaceSpy.mock.calls[0][0]).not.toHaveProperty("regionName");

    const binding = await service.consumeBindingCode({
      code: created.code,
      tenantKey: "tenant-key",
      openId: "ou_platform",
    });
    expect(binding.status).toBe("active");
    const persisted = await store.getUserBindingByFeishu(
      "tenant-key",
      "ou_platform"
    );
    expect(persisted).not.toHaveProperty("teamName");
    expect(persisted).not.toHaveProperty("regionName");
  });

  it("consumes an unexpired code atomically only once", async () => {
    const service = createService();
    const created = await service.createBindingCode(admin);
    const input = {
      code: created.code,
      tenantKey: "tenant-key",
      openId: "ou_1",
    };

    const results = await Promise.allSettled([
      service.consumeBindingCode(input),
      service.consumeBindingCode(input),
    ]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((item) => item.status === "rejected")).toHaveLength(1);
  });

  it("uses one store operation and returns the same error for code and binding conflicts", async () => {
    const store = createInMemoryFeishuStore();
    const atomicSpy = vi.spyOn(store, "consumeBindingCodeAndCreateUserBinding");
    const service = createService(store);
    const created = await service.createBindingCode(admin);

    await store.createUserBinding({
      bindingId: "existing-binding",
      tenantKey: "tenant-key",
      openId: "ou_existing",
      userId: admin.userId,
      username: admin.username,
      enterpriseId: admin.enterpriseId!,
      teamName: admin.tenantName!,
      rolesSnapshot: ["enterprise_admin"],
      status: "active",
      snapshotExpiresAt: "2026-07-22T08:00:00.000Z",
      boundAt: BASE_TIME.toISOString(),
      updatedAt: BASE_TIME.toISOString(),
    });

    for (const input of [
      { code: created.code, tenantKey: "tenant-key", openId: "ou_new" },
      { code: "RB-2222-2222", tenantKey: "tenant-key", openId: "ou_new" },
    ]) {
      await expect(service.consumeBindingCode(input)).rejects.toMatchObject({
        code: "invalid_binding_code",
        statusCode: 400,
      });
    }
    expect(atomicSpy).toHaveBeenCalledTimes(2);
  });

  it("rejects expired codes with the same generic error as unknown codes", async () => {
    let current = new Date(BASE_TIME);
    const service = createService(createInMemoryFeishuStore(), () => current);
    const created = await service.createBindingCode(admin);
    current = new Date(BASE_TIME.getTime() + config.bindingCodeTtlMs + 1);

    for (const code of [created.code, "RB-2222-2222"]) {
      await expect(
        service.consumeBindingCode({ code, tenantKey: "tenant-key", openId: "ou_1" })
      ).rejects.toMatchObject({
        code: "invalid_binding_code",
        statusCode: 400,
      });
    }
  });

  it("limits binding code creation per canonical user and minute", async () => {
    const service = createService();
    await service.createBindingCode(admin);
    await service.createBindingCode(admin);
    await service.createBindingCode(admin);
    await expect(service.createBindingCode(admin)).rejects.toMatchObject({
      code: "rate_limit_exceeded",
      statusCode: 429,
    });
  });

  it.each<[RequestActor, string]>([
    [{ ...admin, authMode: "trusted_headers" }, "canonical user authentication"],
    [{ ...admin, roles: [] }, "enterprise administrators"],
    [{ ...admin, enterpriseId: undefined }, "enterprise context"],
  ])("rejects unauthorized actor variants", async (actor, message) => {
    await expect(createService().createBindingCode(actor)).rejects.toThrow(message);
  });

  it("returns masked bindings without roles, tenant keys, or raw open ids", async () => {
    const service = createService();
    const created = await service.createBindingCode(admin);
    await service.consumeBindingCode({
      code: created.code,
      tenantKey: "tenant-key-sensitive",
      openId: "ou_1234567890",
    });

    const [binding] = await service.listBindings(admin);
    expect(binding.open_id_masked).toBe("ou_1******890");
    expect(binding).toMatchObject({
      binding_id: expect.any(String),
      status: "active",
      bound_at: expect.any(String),
      snapshot_expires_at: expect.any(String),
    });
    expect(JSON.stringify(binding)).not.toContain("tenant-key-sensitive");
    expect(JSON.stringify(binding)).not.toContain("enterprise_admin");
  });

  it("allows an enterprise administrator to unbind any enterprise binding", async () => {
    const store = createInMemoryFeishuStore();
    const onUnbound = vi.fn(async () => {});
    const service = createService(store, () => new Date(BASE_TIME), onUnbound);
    const created = await service.createBindingCode(admin);
    const binding = await service.consumeBindingCode({
      code: created.code,
      tenantKey: "tenant-key",
      openId: "ou_owner",
    });

    await expect(
      service.listBindings({ ...admin, userId: "other-admin" })
    ).resolves.toEqual([
      expect.objectContaining({ binding_id: binding.binding_id }),
    ]);

    await expect(service.unbind(admin, binding.binding_id)).resolves.toBeUndefined();
    await expect(service.unbind(admin, binding.binding_id)).resolves.toBeUndefined();
    await expect(
      service.unbind({ ...admin, userId: "other-admin" }, binding.binding_id)
    ).resolves.toBeUndefined();
    expect(onUnbound).toHaveBeenCalledWith(
      expect.objectContaining({ bindingId: binding.binding_id, userId: admin.userId })
    );
  });

  it("returns a safe disabled status without requiring SDK credentials", async () => {
    const disabledService = new BindingService({
      store: createInMemoryFeishuStore(),
      config: { ...config, enabled: false, appId: "", appSecret: "" },
      now: () => new Date(BASE_TIME),
    });
    expect(await disabledService.getStatus(admin)).toEqual({
      enabled: false,
      configured: false,
      bound: false,
      notification_ready: false,
      notification_reason: "feishu_disabled",
      handoff_ready: false,
      handoff_reason: "feishu_disabled",
    });
    await expect(disabledService.createBindingCode(admin)).rejects.toBeInstanceOf(
      FeishuBindingError
    );
  });

  it("keeps proactive notification ready when only the callback connection is down", async () => {
    const store = createInMemoryFeishuStore();
    const service = new BindingService({
      store,
      config,
      now: () => new Date(BASE_TIME),
      connectionStatus: () => ({ state: "stopped" }),
    });
    await store.createUserBinding({
      bindingId: "binding-ready",
      tenantKey: "tenant-key",
      openId: "ou_ready",
      userId: admin.userId,
      username: admin.username,
      enterpriseId: admin.enterpriseId!,
      rolesSnapshot: ["enterprise_admin"],
      status: "active",
      snapshotExpiresAt: "2026-07-22T08:00:00.000Z",
      boundAt: BASE_TIME.toISOString(),
      updatedAt: BASE_TIME.toISOString(),
    });

    await expect(service.getStatus(admin)).resolves.toMatchObject({
      notification_ready: true,
      notification_reason: null,
      handoff_ready: false,
      handoff_reason: "feishu_connection_unavailable",
    });
  });

  it("reports an expired task-owner binding with a stable readiness reason", async () => {
    const store = createInMemoryFeishuStore();
    const service = createService(store);
    await store.createUserBinding({
      bindingId: "binding-expired",
      tenantKey: "tenant-key",
      openId: "ou_expired",
      userId: admin.userId,
      username: admin.username,
      enterpriseId: admin.enterpriseId!,
      rolesSnapshot: ["enterprise_admin"],
      status: "active",
      snapshotExpiresAt: "2026-07-21T07:59:59.000Z",
      boundAt: "2026-07-20T08:00:00.000Z",
      updatedAt: "2026-07-20T08:00:00.000Z",
    });

    await expect(
      service.getNotificationReadiness(admin.enterpriseId!, admin.userId)
    ).resolves.toMatchObject({
      notification_ready: false,
      notification_reason: "feishu_binding_expired",
      handoff_ready: false,
      handoff_reason: "feishu_binding_expired",
    });
  });

  it("uses the configured snapshot TTL when creating a binding", async () => {
    const store = createInMemoryFeishuStore();
    const createSpy = vi.spyOn(store, "consumeBindingCodeAndCreateUserBinding");
    const service = createService(store);
    const created = await service.createBindingCode(admin);
    await service.consumeBindingCode({
      code: created.code,
      tenantKey: "tenant-key",
      openId: "ou_1",
    });
    const input = createSpy.mock.calls[0][0];
    expect(input.binding.snapshotExpiresAt).toBe("2026-07-22T08:00:00.000Z");
  });
});
