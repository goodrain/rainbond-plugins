// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { RequestActor } from "../../../shared/types.js";
import {
  createInMemoryFeishuStore,
  type FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import { GroupAuthorizationService } from "./group-authorization-service.js";

const admin: RequestActor = {
  tenantId: "shared",
  userId: "1",
  username: "admin",
  enterpriseId: "eid",
  sourceSystem: "rainbond-ui",
  authMode: "user_jwt",
  roles: ["enterprise_admin"],
};

const otherAdmin: RequestActor = {
  ...admin,
  userId: "2",
  username: "other-admin",
};

const adminBinding: FeishuUserBindingRecord = {
  bindingId: "binding-admin",
  tenantKey: "tenant",
  openId: "ou-admin",
  userId: "1",
  username: "admin",
  enterpriseId: "eid",
  rolesSnapshot: ["enterprise_admin"],
  status: "active",
  snapshotExpiresAt: "2026-07-29T00:00:00.000Z",
  boundAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};

describe("GroupAuthorizationService", () => {
  it("registers a group from an active Feishu enterprise-admin binding", async () => {
    const store = createInMemoryFeishuStore();
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => "group-from-binding",
    });

    await expect(service.registerPendingFromBinding(adminBinding, "chat")).resolves.toMatchObject({
      policyId: "group-from-binding",
      enterpriseId: "eid",
      tenantKey: "tenant",
      enabledByUserId: "1",
      status: "pending",
    });
  });

  it("rejects non-admin, expired, and disabled Feishu bindings", async () => {
    const store = createInMemoryFeishuStore();
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
    });
    const invalidBindings: FeishuUserBindingRecord[] = [
      { ...adminBinding, rolesSnapshot: [] },
      { ...adminBinding, snapshotExpiresAt: "2026-07-27T00:59:59.000Z" },
      { ...adminBinding, snapshotExpiresAt: "invalid-date" },
      { ...adminBinding, status: "disabled" },
    ];

    for (const binding of invalidBindings) {
      await expect(service.registerPendingFromBinding(binding, "chat")).rejects.toMatchObject({
        code: "group_forbidden",
        statusCode: 403,
      });
    }
  });

  it("allows only one non-revoked group per enterprise and frees the slot after revocation", async () => {
    const store = createInMemoryFeishuStore();
    let id = 0;
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => `group-${++id}`,
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid" }),
    });

    const first = await service.registerPending(admin, "tenant", "chat-1");
    await expect(service.registerPending(admin, "tenant", "chat-1")).resolves.toEqual(first);
    await expect(service.registerPending(admin, "tenant", "chat-2")).rejects.toMatchObject({
      code: "group_limit_reached",
      statusCode: 409,
    });

    await service.configure(admin, first.policyId, {
      status: "revoked",
      memberUserIds: [],
    });
    await expect(service.registerPending(admin, "tenant", "chat-2")).resolves.toMatchObject({
      enterpriseId: "eid",
      chatId: "chat-2",
      status: "pending",
    });
  });

  it("revokes a group without resolving employee identities", async () => {
    const store = createInMemoryFeishuStore();
    const resolveEmployee = vi.fn(async () => null);
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => "group-revoke",
      resolveEmployee,
    });
    const pending = await service.registerPending(admin, "tenant", "chat-revoke");

    await expect(
      service.configure(admin, pending.policyId, {
        status: "revoked",
        memberUserIds: [],
      })
    ).resolves.toMatchObject({ status: "revoked" });
    expect(resolveEmployee).not.toHaveBeenCalled();
  });

  it("reports notification readiness from the enterprise current group", async () => {
    const store = createInMemoryFeishuStore();
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => "group-ready",
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid" }),
    });

    await expect(service.getNotificationReadiness("eid")).resolves.toMatchObject({
      notification_ready: false,
      notification_reason: "feishu_group_missing",
    });
    const pending = await service.registerPending(admin, "tenant", "chat-ready");
    await expect(service.getNotificationReadiness("eid")).resolves.toMatchObject({
      notification_ready: false,
      notification_reason: "feishu_group_pending",
      group: { policyId: pending.policyId, chatId: "chat-ready", status: "pending" },
    });
    await service.configure(admin, pending.policyId, {
      status: "active",
      memberUserIds: ["1"],
    });
    await expect(
      service.getNotificationReadiness("eid", {
        policyId: pending.policyId,
        chatId: "chat-ready",
      })
    ).resolves.toMatchObject({
      notification_ready: true,
      notification_reason: null,
      group: { policyId: pending.policyId, chatId: "chat-ready", status: "active" },
    });
  });

  it("requires explicit admin configuration and activates only bound selected members", async () => {
    const store = createInMemoryFeishuStore();
    await store.createUserBinding({
      bindingId: "binding-7",
      tenantKey: "tenant",
      openId: "ou-7",
      userId: "7",
      username: "employee",
      enterpriseId: "eid",
      rolesSnapshot: [],
      status: "active",
      snapshotExpiresAt: "2026-07-29T00:00:00.000Z",
      boundAt: "2026-07-27T00:00:00.000Z",
      updatedAt: "2026-07-27T00:00:00.000Z",
    });
    let id = 0;
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => `group-id-${++id}`,
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid" }),
    });
    const pending = await service.registerPending(admin, "tenant", "chat");
    expect(pending.status).toBe("pending");
    await expect(service.resolveMember("tenant", "chat", (await store.getUserBindingByFeishu("tenant", "ou-7"))!))
      .resolves.toBeNull();

    const active = await service.configure(admin, pending.policyId, {
      status: "active",
      memberUserIds: ["7", "8"],
    });
    expect(active).toMatchObject({ status: "active", revision: 2, grantMode: "enterprise_admin_equivalent" });
    const grants = await store.listGroupMemberGrants(pending.policyId);
    expect(grants).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: "1", status: "pending_binding" }),
      expect.objectContaining({ userId: "7", status: "active", bindingId: "binding-7" }),
      expect.objectContaining({ userId: "8", status: "pending_binding" }),
    ]));
    await expect(service.resolveMember("tenant", "chat", (await store.getUserBindingByFeishu("tenant", "ou-7"))!))
      .resolves.toMatchObject({ policy: { policyId: pending.policyId }, grant: { userId: "7" } });
  });

  it("preserves and automatically grants the original registrar when another admin configures the group", async () => {
    const store = createInMemoryFeishuStore();
    await store.createUserBinding(adminBinding);
    let id = 0;
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => `stable-registrar-${++id}`,
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid" }),
    });
    const pending = await service.registerPending(admin, "tenant", "chat-stable");

    const active = await service.configure(otherAdmin, pending.policyId, {
      status: "active",
      memberUserIds: ["7"],
    });

    expect(active.enabledByUserId).toBe(admin.userId);
    expect(await store.listGroupMemberGrants(pending.policyId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: admin.userId,
          bindingId: adminBinding.bindingId,
          status: "active",
          grantedByUserId: otherAdmin.userId,
        }),
        expect.objectContaining({
          userId: "7",
          status: "pending_binding",
          grantedByUserId: otherAdmin.userId,
        }),
      ])
    );
  });

  it("repairs a legacy active group that omitted its bound administrator", async () => {
    const store = createInMemoryFeishuStore();
    await store.createUserBinding(adminBinding);
    const service = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-27T01:00:00.000Z"),
      randomId: () => "repaired-admin-grant",
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid" }),
    });
    const pending = await service.registerPending(admin, "tenant", "chat");
    await service.configure(admin, pending.policyId, {
      status: "active",
      memberUserIds: ["7"],
    });
    await store.replaceGroupMemberGrants(pending.policyId, []);

    await expect(service.resolveMember("tenant", "chat", adminBinding)).resolves.toMatchObject({
      grant: {
        grantId: `admin_${pending.policyId}`,
        userId: "1",
        bindingId: "binding-admin",
        status: "active",
      },
    });
  });
});
