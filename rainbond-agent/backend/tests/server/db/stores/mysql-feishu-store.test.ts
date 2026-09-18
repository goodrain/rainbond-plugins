// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MysqlFeishuStore } from "../../../../src/server/db/stores/mysql-feishu-store.js";
import type { MysqlClient } from "../../../../src/server/db/mysql-client.js";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers.js";

describe.skipIf(!HAS_MYSQL)("MysqlFeishuStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlFeishuStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlFeishuStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("atomically consumes a binding hash only once", async () => {
    await store.createBindingCode({
      codeId: "code-mysql-1",
      codeHash: "b".repeat(64),
      tenantId: "test_tenant",
      userId: "user-1",
      username: "admin",
      enterpriseId: "enterprise-1",
      teamName: "team-1",
      rolesSnapshot: ["enterprise_admin"],
      expiresAt: "2026-07-21T08:10:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
    });

    const results = await Promise.all([
      store.consumeBindingCode("b".repeat(64), "2026-07-21T08:01:00.000Z"),
      store.consumeBindingCode("b".repeat(64), "2026-07-21T08:01:00.000Z"),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("rolls back code consumption when atomic binding creation conflicts", async () => {
    const code = {
      codeId: "code-mysql-atomic",
      codeHash: "c".repeat(64),
      tenantId: "test_tenant",
      userId: "user-atomic",
      username: "admin",
      enterpriseId: "enterprise-atomic",
      teamName: "team-1",
      rolesSnapshot: ["enterprise_admin"],
      expiresAt: "2026-07-21T08:10:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
    };
    await store.createBindingCode(code);
    await store.createUserBinding({
      bindingId: "binding-mysql-existing",
      tenantKey: "tenant-mysql-existing",
      openId: "ou_mysql_existing",
      userId: code.userId,
      username: code.username,
      enterpriseId: code.enterpriseId,
      teamName: code.teamName,
      rolesSnapshot: code.rolesSnapshot,
      status: "active",
      snapshotExpiresAt: "2026-07-22T08:00:00.000Z",
      boundAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });

    await expect(
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: code.codeHash,
        consumedAt: "2026-07-21T08:01:00.000Z",
        binding: {
          bindingId: "binding-mysql-conflict",
          tenantKey: "tenant-mysql-new",
          openId: "ou_mysql_new",
          snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
          boundAt: "2026-07-21T08:01:00.000Z",
          updatedAt: "2026-07-21T08:01:00.000Z",
        },
      })
    ).resolves.toBeNull();
    await expect(
      store.consumeBindingCode(code.codeHash, "2026-07-21T08:02:00.000Z")
    ).resolves.toMatchObject({ codeId: code.codeId });
  });

  it("reactivates a disabled binding for the same user and Feishu identity", async () => {
    const makeCode = (id: string, hash: string, username: string) => ({
      codeId: id,
      codeHash: hash.repeat(64),
      tenantId: "test_tenant",
      userId: "user-rebind",
      username,
      enterpriseId: "enterprise-rebind",
      teamName: username === "before" ? "team-before" : "team-after",
      rolesSnapshot: ["enterprise_admin"],
      regionName: username === "before" ? "region-before" : "region-after",
      expiresAt: "2026-07-21T08:10:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
    });
    const firstCode = makeCode("code-rebind-1", "e", "before");
    await store.createBindingCode(firstCode);
    const first = await store.consumeBindingCodeAndCreateUserBinding({
      codeHash: firstCode.codeHash,
      consumedAt: "2026-07-21T08:01:00.000Z",
      binding: {
        bindingId: "binding-rebind-before",
        tenantKey: "tenant-rebind",
        openId: "ou_rebind",
        snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
        boundAt: "2026-07-21T08:01:00.000Z",
        updatedAt: "2026-07-21T08:01:00.000Z",
      },
    });
    await store.disableUserBinding({
      bindingId: first!.bindingId,
      enterpriseId: firstCode.enterpriseId,
      userId: firstCode.userId,
      updatedAt: "2026-07-21T08:02:00.000Z",
    });

    const nextCode = makeCode("code-rebind-2", "f", "after");
    await store.createBindingCode(nextCode);
    const [one, two] = await Promise.all([
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: nextCode.codeHash,
        consumedAt: "2026-07-21T08:03:00.000Z",
        binding: {
          bindingId: "binding-rebind-after-1",
          tenantKey: "tenant-rebind",
          openId: "ou_rebind",
          snapshotExpiresAt: "2026-07-23T08:03:00.000Z",
          boundAt: "2026-07-21T08:03:00.000Z",
          updatedAt: "2026-07-21T08:03:00.000Z",
        },
      }),
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: nextCode.codeHash,
        consumedAt: "2026-07-21T08:03:00.000Z",
        binding: {
          bindingId: "binding-rebind-after-2",
          tenantKey: "tenant-rebind",
          openId: "ou_rebind",
          snapshotExpiresAt: "2026-07-23T08:03:00.000Z",
          boundAt: "2026-07-21T08:03:00.000Z",
          updatedAt: "2026-07-21T08:03:00.000Z",
        },
      }),
    ]);

    expect([one, two].filter(Boolean)).toHaveLength(1);
    expect([one, two].find(Boolean)).toMatchObject({
      username: "after",
      teamName: "team-after",
      regionName: "region-after",
      status: "active",
    });
    await expect(
      store.consumeBindingCode(firstCode.codeHash, "2026-07-21T08:04:00.000Z")
    ).resolves.toBeNull();
  });

  it("does not lease inbound events after maxAttempts", async () => {
    await store.enqueueInboundEvent({
      appId: "cli_app_mysql",
      eventId: "event-mysql-max-attempts",
      eventType: "im.message.receive_v1",
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
      messageId: "om_mysql_max",
      payload: { messageType: "text" },
      status: "failed",
      attempts: 3,
      availableAt: "2026-07-21T08:00:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await expect(
      store.leaseInboundEvents({
        now: "2026-07-21T08:01:00.000Z",
        leaseUntil: "2026-07-21T08:02:00.000Z",
        limit: 10,
        maxAttempts: 3,
      })
    ).resolves.toEqual([]);
  });

  it("terminally fails an expired processing event after maxAttempts", async () => {
    await store.enqueueInboundEvent({
      appId: "cli_app_mysql",
      eventId: "event-mysql-exhausted-processing",
      eventType: "im.message.receive_v1",
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
      messageId: "om_mysql_exhausted",
      payload: { messageType: "text" },
      status: "processing",
      attempts: 3,
      availableAt: "2026-07-21T08:00:00.000Z",
      leaseUntil: "2026-07-21T08:00:30.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });

    await expect(
      store.leaseInboundEvents({
        now: "2026-07-21T08:01:00.000Z",
        leaseUntil: "2026-07-21T08:02:00.000Z",
        limit: 10,
        maxAttempts: 3,
      })
    ).resolves.toEqual([]);
    await expect(
      store.getInboundEvent("event-mysql-exhausted-processing")
    ).resolves.toMatchObject({
      status: "failed",
      attempts: 3,
      leaseUntil: undefined,
      lastError: "feishu_inbox_attempts_exhausted",
      updatedAt: "2026-07-21T08:01:00.000Z",
    });
  });

  it("fences stale outbox workers after a lease is reassigned", async () => {
    await store.enqueueOutbox({
      outboxId: "outbox-mysql-fencing",
      dedupeKey: "reply:mysql:fencing",
      operation: "reply_text",
      target: { chatId: "oc_mysql", messageId: "om_mysql" },
      payload: { text: "safe" },
      sequence: 0,
      status: "pending",
      attempts: 0,
      availableAt: "2026-07-21T08:00:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    const first = (await store.leaseOutbox({
      now: "2026-07-21T08:01:00.000Z",
      leaseUntil: "2026-07-21T08:02:00.000Z",
      limit: 1,
    }))[0]!;
    const second = (await store.leaseOutbox({
      now: "2026-07-21T08:03:00.000Z",
      leaseUntil: "2026-07-21T08:04:00.000Z",
      limit: 1,
    }))[0]!;

    await expect(store.completeOutbox({
      outboxId: first.outboxId,
      attempts: first.attempts,
      leaseUntil: first.leaseUntil!,
    }, "2026-07-21T08:03:01.000Z")).resolves.toBe(false);
    await expect(store.failOutbox({
      outboxId: first.outboxId,
      attempts: first.attempts,
      leaseUntil: first.leaseUntil!,
      availableAt: "2026-07-21T08:05:00.000Z",
      lastError: "stale worker",
      updatedAt: "2026-07-21T08:03:01.000Z",
    })).resolves.toBe(false);
    await expect(store.completeOutbox({
      outboxId: second.outboxId,
      attempts: second.attempts,
      leaseUntil: second.leaseUntil!,
    }, "2026-07-21T08:03:02.000Z")).resolves.toBe(true);
  });

  it("keeps at most one consumable code after concurrent replacement", async () => {
    const records = Array.from({ length: 4 }, (_, index) => ({
      codeId: `code-mysql-replace-${index}`,
      codeHash: index.toString(16).padStart(64, "0"),
      tenantId: "test_tenant",
      userId: "user-replace",
      username: "admin",
      enterpriseId: "enterprise-replace",
      teamName: "team-1",
      rolesSnapshot: ["enterprise_admin"],
      expiresAt: "2026-07-21T08:10:00.000Z",
      createdAt: `2026-07-21T08:00:0${index}.000Z`,
    }));
    await Promise.all(records.map((record) => store.replaceBindingCode(record)));
    const consumed = await Promise.all(
      records.map((record) =>
        store.consumeBindingCode(record.codeHash, "2026-07-21T08:05:00.000Z")
      )
    );
    expect(consumed.filter(Boolean)).toHaveLength(1);
  });

  it("deduplicates events and allocates card sequences under concurrency", async () => {
    const event = {
      appId: "cli_app_mysql",
      eventId: "event-mysql-1",
      eventType: "im.message.receive_v1" as const,
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
      messageId: "om_mysql",
      payload: { messageType: "text" },
      status: "pending" as const,
      attempts: 0,
      availableAt: "2026-07-21T08:00:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    };
    expect(await store.enqueueInboundEvent(event)).toBe(true);
    expect(
      await store.enqueueInboundEvent({ ...event, appId: "cli_other" })
    ).toBe(false);

    await store.createConversation({
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
      sessionId: "session-mysql",
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    const key = {
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
    };
    const sequences = await Promise.all([
      store.allocateCardSequence(key, "2026-07-21T08:01:00.000Z"),
      store.allocateCardSequence(key, "2026-07-21T08:01:00.000Z"),
    ]);
    expect([...sequences].sort()).toEqual([1, 2]);
  });

  it("rejects sensitive persisted JSON and invalid retries", async () => {
    const unsafeEvent = {
      appId: "cli_app_mysql",
      eventId: "event-mysql-unsafe",
      eventType: "im.message.receive_v1" as const,
      tenantKey: "tenant-key",
      openId: "ou_mysql",
      chatId: "oc_mysql",
      messageId: "om_mysql",
      payload: { nested: { authorization: "sensitive-value" } },
      status: "pending" as const,
      attempts: 0,
      availableAt: "2026-07-21T08:00:00.000Z",
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    };
    await expect(store.enqueueInboundEvent(unsafeEvent)).rejects.toThrow(
      /not allowed in Feishu persistence/
    );
    await expect(
      store.failInboundEvent({
        appId: "cli_app_mysql",
        eventId: "event-mysql-unsafe",
        availableAt: "invalid-date",
        lastError: "x".repeat(2049),
        updatedAt: "2026-07-21T08:00:00.000Z",
      })
    ).rejects.toThrow();
  });
});
