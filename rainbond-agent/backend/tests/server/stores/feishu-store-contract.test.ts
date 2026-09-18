// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createInMemoryFeishuStore,
  type FeishuBindingCodeRecord,
  type FeishuConversationRecord,
  type FeishuInboundEventRecord,
  type FeishuOutboxRecord,
  type FeishuStore,
  type FeishuUserBindingRecord,
} from "../../../src/server/stores/feishu-store.js";
import { MysqlFeishuStore } from "../../../src/server/db/stores/mysql-feishu-store.js";

const BASE_TIME = "2026-07-21T08:00:00.000Z";

function bindingCode(
  overrides: Partial<FeishuBindingCodeRecord> = {}
): FeishuBindingCodeRecord {
  return {
    codeId: "code-1",
    codeHash: "a".repeat(64),
    tenantId: "tenant-1",
    userId: "user-1",
    username: "admin",
    enterpriseId: "enterprise-1",
    teamName: "team-1",
    rolesSnapshot: ["enterprise_admin"],
    regionName: "region-1",
    expiresAt: "2026-07-21T08:10:00.000Z",
    createdAt: BASE_TIME,
    ...overrides,
  };
}

function userBinding(
  overrides: Partial<FeishuUserBindingRecord> = {}
): FeishuUserBindingRecord {
  return {
    bindingId: "binding-1",
    tenantKey: "feishu-tenant-1",
    openId: "ou_1",
    userId: "user-1",
    username: "admin",
    enterpriseId: "enterprise-1",
    teamName: "team-1",
    rolesSnapshot: ["enterprise_admin"],
    regionName: "region-1",
    status: "active",
    snapshotExpiresAt: "2026-07-22T08:00:00.000Z",
    boundAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

function inboundEvent(
  overrides: Partial<FeishuInboundEventRecord> = {}
): FeishuInboundEventRecord {
  return {
    appId: "cli_app_1",
    eventId: "event-1",
    eventType: "im.message.receive_v1",
    tenantKey: "feishu-tenant-1",
    openId: "ou_1",
    chatId: "oc_1",
    messageId: "om_1",
    payload: { messageType: "text" },
    status: "pending",
    attempts: 0,
    availableAt: BASE_TIME,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

function conversation(
  overrides: Partial<FeishuConversationRecord> = {}
): FeishuConversationRecord {
  return {
    tenantKey: "feishu-tenant-1",
    openId: "ou_1",
    chatId: "oc_1",
    sessionId: "session-1",
    cardSequence: 0,
    lastEventSequence: 0,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

function outbox(
  overrides: Partial<FeishuOutboxRecord> = {}
): FeishuOutboxRecord {
  return {
    outboxId: "outbox-1",
    dedupeKey: "card-1:sequence:1",
    operation: "update_card",
    target: { cardId: "card-1" },
    payload: { content: "safe answer" },
    sequence: 1,
    status: "pending",
    attempts: 0,
    availableAt: BASE_TIME,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...overrides,
  };
}

describe("Feishu migration contract", () => {
  it("creates only the five Feishu tables without altering sessions", () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), "migrations/013_feishu_channel.sql"),
      "utf8"
    );

    expect(sql.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(5);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+copilot_session/i);
    expect(sql).not.toMatch(/\bcode\s+VARCHAR/i);
    expect(sql).toMatch(/code_hash CHAR\(64\) NOT NULL/i);
    expect(sql).toMatch(/UNIQUE KEY uk_feishu_event_id \(event_id\)/i);
    expect(sql).toMatch(/UNIQUE KEY uk_feishu_outbox_dedupe \(dedupe_key\)/i);
  });

  it("adds a durable operation for /clear confirmation cards", () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), "migrations/021_feishu_clear_session.sql"),
      "utf8"
    );
    expect(sql).toMatch(/ALTER TABLE copilot_feishu_outbox/i);
    expect(sql).toMatch(/'reply_card'/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE\s+copilot_session/i);
  });
});

describe("Feishu binding code replacement", () => {
  it("invalidates previous unconsumed codes for the same user", async () => {
    const store = createInMemoryFeishuStore();
    const first = bindingCode();
    const second = bindingCode({
      codeId: "code-2",
      codeHash: "b".repeat(64),
      createdAt: "2026-07-21T08:01:00.000Z",
    });
    expect(await store.replaceBindingCode(first)).toBe(true);
    expect(await store.replaceBindingCode(second)).toBe(true);
    expect(
      await store.consumeBindingCode(first.codeHash, "2026-07-21T08:02:00.000Z")
    ).toBeNull();
    expect(
      await store.consumeBindingCode(second.codeHash, "2026-07-21T08:02:00.000Z")
    ).toMatchObject({ codeId: "code-2" });
  });

  it("leaves at most one consumable code after concurrent replacement", async () => {
    const store = createInMemoryFeishuStore();
    const records = Array.from({ length: 8 }, (_, index) =>
      bindingCode({
        codeId: `code-${index}`,
        codeHash: index.toString(16).padStart(64, "0"),
        createdAt: `2026-07-21T08:00:0${index}.000Z`,
      })
    );
    await Promise.all(records.map((record) => store.replaceBindingCode(record)));
    const consumed = await Promise.all(
      records.map((record) =>
        store.consumeBindingCode(record.codeHash, "2026-07-21T08:02:00.000Z")
      )
    );
    expect(consumed.filter(Boolean)).toHaveLength(1);
  });

  it("does not invalidate a different user's code", async () => {
    const store = createInMemoryFeishuStore();
    const first = bindingCode();
    const second = bindingCode({
      codeId: "code-2",
      codeHash: "b".repeat(64),
      userId: "user-2",
      createdAt: "2026-07-21T08:01:00.000Z",
    });
    await store.replaceBindingCode(first);
    await store.replaceBindingCode(second);
    await expect(
      store.consumeBindingCode(first.codeHash, "2026-07-21T08:02:00.000Z")
    ).resolves.toMatchObject({ codeId: "code-1" });
  });
});

describe.each([
  ["memory", () => createInMemoryFeishuStore()],
  ["mysql", () => new MysqlFeishuStore({} as never)],
])("Feishu input safety contract (%s)", (_name, createStore) => {
  it.each(["secret", "token", "cookie", "authorization"])(
    "rejects inbound payload containing %s",
    async (sensitiveKey) => {
      const store = createStore();
      await expect(
        store.enqueueInboundEvent(
          inboundEvent({ payload: { nested: { [sensitiveKey]: "sensitive-value" } } })
        )
      ).rejects.toThrow(/not allowed in Feishu persistence/);
    }
  );

  it("rejects oversized binding identity snapshots", async () => {
    const store = createStore();
    await expect(
      store.createBindingCode(bindingCode({
        rolesSnapshot: Array.from({ length: 33 }, (_, index) => `role-${index}`),
      }))
    ).rejects.toThrow();
  });

  it("rejects sensitive outbox targets", async () => {
    const store = createStore();
    await expect(
      store.enqueueOutbox(outbox({ target: { cookie: "sensitive-value" } }))
    ).rejects.toThrow(/not allowed in Feishu persistence/);
  });

  it("rejects credential-shaped values disguised as standard icon tokens", async () => {
    const store = createStore();
    await expect(
      store.enqueueOutbox(
        outbox({
          payload: {
            card: {
              icon: { tag: "standard_icon", token: "tenant-access-token" },
            },
          },
        })
      )
    ).rejects.toThrow(/not allowed in Feishu persistence/);
  });

  it("rejects invalid lease dates and ordering", async () => {
    const store = createStore();
    await expect(
      store.leaseInboundEvents({
        now: "not-a-date",
        leaseUntil: "2026-07-21T08:02:00.000Z",
        limit: 1,
      })
    ).rejects.toThrow();
    await expect(
      store.leaseOutbox({
        now: "2026-07-21T08:02:00.000Z",
        leaseUntil: "2026-07-21T08:01:00.000Z",
        limit: 1,
      })
    ).rejects.toThrow(/leaseUntil must be later than now/);
  });

  it("rejects overlong errors before mutating state", async () => {
    const store = createStore();
    await expect(
      store.failOutbox({
        outboxId: "outbox-1",
        attempts: 1,
        leaseUntil: "2026-07-21T08:02:00.000Z",
        availableAt: BASE_TIME,
        lastError: "x".repeat(2049),
        updatedAt: BASE_TIME,
      })
    ).rejects.toThrow();
  });

  it("validates query key lengths before reading", async () => {
    const store = createStore();
    await expect(store.getInboundEvent("e".repeat(129))).rejects.toThrow();
    await expect(
      store.getUserBindingByFeishu("t".repeat(65), "ou_1")
    ).rejects.toThrow();
  });
});

describe("InMemoryFeishuStore persistence contract", () => {
  let store: FeishuStore;

  beforeEach(() => {
    store = createInMemoryFeishuStore();
  });

  it("persists only the binding-code hash and atomically consumes it once", async () => {
    const record = bindingCode();
    expect("code" in record).toBe(false);
    expect(await store.createBindingCode(record)).toBe(true);

    const results = await Promise.all([
      store.consumeBindingCode(record.codeHash, "2026-07-21T08:01:00.000Z"),
      store.consumeBindingCode(record.codeHash, "2026-07-21T08:01:00.000Z"),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)).toMatchObject({
      codeHash: record.codeHash,
      consumedAt: "2026-07-21T08:01:00.000Z",
    });
    expect(
      await store.consumeBindingCode(record.codeHash, "2026-07-21T08:02:00.000Z")
    ).toBeNull();
  });

  it("atomically consumes a valid code and creates its user binding", async () => {
    const record = bindingCode();
    await store.createBindingCode(record);

    const results = await Promise.all([
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: record.codeHash,
        consumedAt: "2026-07-21T08:01:00.000Z",
        binding: {
          bindingId: "binding-atomic-1",
          tenantKey: "feishu-tenant-atomic",
          openId: "ou_atomic",
          snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
          boundAt: "2026-07-21T08:01:00.000Z",
          updatedAt: "2026-07-21T08:01:00.000Z",
        },
      }),
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: record.codeHash,
        consumedAt: "2026-07-21T08:01:00.000Z",
        binding: {
          bindingId: "binding-atomic-2",
          tenantKey: "feishu-tenant-atomic",
          openId: "ou_atomic",
          snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
          boundAt: "2026-07-21T08:01:00.000Z",
          updatedAt: "2026-07-21T08:01:00.000Z",
        },
      }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.find(Boolean)).toMatchObject({
      userId: record.userId,
      enterpriseId: record.enterpriseId,
      tenantKey: "feishu-tenant-atomic",
      openId: "ou_atomic",
    });
  });

  it("does not consume the code when atomic binding creation conflicts", async () => {
    const record = bindingCode();
    await store.createBindingCode(record);
    await store.createUserBinding(userBinding());

    await expect(
      store.consumeBindingCodeAndCreateUserBinding({
        codeHash: record.codeHash,
        consumedAt: "2026-07-21T08:01:00.000Z",
        binding: {
          bindingId: "binding-conflict",
          tenantKey: "feishu-tenant-1",
          openId: "ou_1",
          snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
          boundAt: "2026-07-21T08:01:00.000Z",
          updatedAt: "2026-07-21T08:01:00.000Z",
        },
      })
    ).resolves.toBeNull();
    await expect(
      store.consumeBindingCode(record.codeHash, "2026-07-21T08:02:00.000Z")
    ).resolves.toMatchObject({ codeId: record.codeId });
  });

  it("reactivates the same disabled identity with a fresh code exactly once", async () => {
    const firstCode = bindingCode();
    await store.createBindingCode(firstCode);
    const first = await store.consumeBindingCodeAndCreateUserBinding({
      codeHash: firstCode.codeHash,
      consumedAt: "2026-07-21T08:01:00.000Z",
      binding: {
        bindingId: "binding-before-disable",
        tenantKey: "feishu-tenant-rebind",
        openId: "ou_rebind",
        snapshotExpiresAt: "2026-07-22T08:01:00.000Z",
        boundAt: "2026-07-21T08:01:00.000Z",
        updatedAt: "2026-07-21T08:01:00.000Z",
      },
    });
    expect(first).not.toBeNull();
    await store.disableUserBinding({
      bindingId: first!.bindingId,
      enterpriseId: firstCode.enterpriseId,
      userId: firstCode.userId,
      updatedAt: "2026-07-21T08:02:00.000Z",
    });

    const nextCode = bindingCode({
      codeId: "code-rebind",
      codeHash: "d".repeat(64),
      username: "admin-renamed",
      teamName: "team-renamed",
      rolesSnapshot: ["enterprise_admin", "app_admin"],
      regionName: "region-2",
      createdAt: "2026-07-21T08:03:00.000Z",
    });
    await store.createBindingCode(nextCode);
    const rebound = await store.consumeBindingCodeAndCreateUserBinding({
      codeHash: nextCode.codeHash,
      consumedAt: "2026-07-21T08:04:00.000Z",
      binding: {
        bindingId: "binding-after-disable",
        tenantKey: "feishu-tenant-rebind",
        openId: "ou_rebind",
        snapshotExpiresAt: "2026-07-23T08:04:00.000Z",
        boundAt: "2026-07-21T08:04:00.000Z",
        updatedAt: "2026-07-21T08:04:00.000Z",
      },
    });

    expect(rebound).toMatchObject({
      bindingId: "binding-after-disable",
      status: "active",
      username: "admin-renamed",
      teamName: "team-renamed",
      rolesSnapshot: ["enterprise_admin", "app_admin"],
      regionName: "region-2",
      boundAt: "2026-07-21T08:04:00.000Z",
    });
    await expect(
      store.consumeBindingCode(firstCode.codeHash, "2026-07-21T08:05:00.000Z")
    ).resolves.toBeNull();
    await expect(
      store.consumeBindingCode(nextCode.codeHash, "2026-07-21T08:05:00.000Z")
    ).resolves.toBeNull();
  });

  it("does not consume expired binding codes", async () => {
    await store.createBindingCode(
      bindingCode({ expiresAt: "2026-07-21T07:59:59.999Z" })
    );
    expect(
      await store.consumeBindingCode("a".repeat(64), BASE_TIME)
    ).toBeNull();
  });

  it("enforces both binding identities and disables only the owning binding", async () => {
    expect(await store.createUserBinding(userBinding())).toBe(true);
    expect(
      await store.createUserBinding(
        userBinding({ bindingId: "binding-2", enterpriseId: "enterprise-2", userId: "user-2" })
      )
    ).toBe(false);
    expect(
      await store.createUserBinding(
        userBinding({ bindingId: "binding-3", tenantKey: "feishu-tenant-2", openId: "ou_2" })
      )
    ).toBe(false);

    expect(
      await store.disableUserBinding({
        bindingId: "binding-1",
        enterpriseId: "enterprise-other",
        userId: "user-1",
        updatedAt: "2026-07-21T08:05:00.000Z",
      })
    ).toBe(false);
    expect(
      await store.disableUserBinding({
        bindingId: "binding-1",
        enterpriseId: "enterprise-1",
        userId: "user-1",
        updatedAt: "2026-07-21T08:05:00.000Z",
      })
    ).toBe(true);
    expect(
      await store.disableUserBinding({
        bindingId: "binding-1",
        enterpriseId: "enterprise-1",
        userId: "user-1",
        updatedAt: "2026-07-21T08:05:00.000Z",
      })
    ).toBe(true);
    await expect(
      store.getUserBindingByFeishu("feishu-tenant-1", "ou_1")
    ).resolves.toMatchObject({ status: "disabled" });
  });

  it("deduplicates inbound events globally by event_id", async () => {
    expect(await store.enqueueInboundEvent(inboundEvent())).toBe(true);
    expect(
      await store.enqueueInboundEvent(
        inboundEvent({ appId: "cli_app_2", messageId: "om_2" })
      )
    ).toBe(false);
  });

  it("atomically starts a run with its initial card and resolves the conversation by session", async () => {
    await store.createConversation(conversation());
    const started = await store.startConversationRun({
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: outbox({
        operation: "create_card",
        outboxId: "outbox-create",
        dedupeKey: "card:session-1:run-1:create",
        sequence: 0,
      }),
    });

    expect(started).toBe(true);
    await expect(store.getConversationBySessionId("session-1")).resolves.toMatchObject({
      activeRunId: "run-1",
      cardSequence: 0,
      lastEventSequence: 0,
    });
    await expect(store.getOutbox("outbox-create")).resolves.toMatchObject({ operation: "create_card" });
    expect(await store.startConversationRun({
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: outbox({
        operation: "create_card",
        outboxId: "outbox-create",
        dedupeKey: "card:session-1:run-1:create",
        sequence: 0,
      }),
    })).toBe(true);
  });

  it("deletes a conversation only when its current session matches", async () => {
    await store.createConversation(conversation());
    const key = {
      tenantKey: "feishu-tenant-1",
      openId: "ou_1",
      chatId: "oc_1",
    };

    expect(await store.deleteConversation(key, "session-stale")).toBe(false);
    await expect(store.getConversation(key)).resolves.toMatchObject({
      sessionId: "session-1",
    });
    expect(await store.deleteConversation(key, "session-1")).toBe(true);
    await expect(store.getConversation(key)).resolves.toBeNull();
    await expect(store.getConversationBySessionId("session-1")).resolves.toBeNull();
  });

  it("atomically sequences card updates and supersedes older pending snapshots", async () => {
    await store.createConversation(conversation());
    await store.startConversationRun({
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: outbox({
        outboxId: "create-card",
        dedupeKey: "card:session-1:run-1:create",
        operation: "create_card",
        sequence: 0,
      }),
    });
    const input = {
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      sessionId: "session-1",
      runId: "run-1",
      eventSequence: 1,
      terminal: false,
      intervalMs: 500,
      now: BASE_TIME,
      record: outbox({ outboxId: "update-1", dedupeKey: "card:session-1:run-1:event:1", sequence: 0 }),
    };
    expect(await store.enqueueConversationCardUpdate(input)).toBe(1);
    expect(await store.enqueueConversationCardUpdate(input)).toBeNull();
    expect(await store.enqueueConversationCardUpdate({
      ...input,
      eventSequence: 2,
      terminal: true,
      now: "2026-07-21T08:00:00.100Z",
      record: outbox({ outboxId: "update-2", dedupeKey: "card:session-1:run-1:event:2", sequence: 0 }),
    })).toBe(2);
    expect(await store.getOutbox("update-1")).toMatchObject({
      status: "sent",
      lastError: "feishu_outbox_superseded",
    });
    expect(await store.getOutbox("update-2")).toMatchObject({
      sequence: 2,
      availableAt: "2026-07-21T08:00:00.100Z",
    });
  });

  it("preserves an urgent card rotation when a later snapshot supersedes it", async () => {
    await store.createConversation(conversation());
    await store.startConversationRun({
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: outbox({
        outboxId: "create-card",
        dedupeKey: "card:session-1:run-1:create",
        operation: "create_card",
        sequence: 0,
      }),
    });
    const input = {
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      sessionId: "session-1",
      runId: "run-1",
      terminal: false,
      intervalMs: 500,
      now: BASE_TIME,
      eventSequence: 1,
      record: outbox({
        outboxId: "rotate-1",
        dedupeKey: "card:session-1:run-1:event:1",
        sequence: 0,
        payload: { content: "继续执行", rotate_card: true },
      }),
    };
    expect(await store.enqueueConversationCardUpdate(input)).toBe(1);
    expect(await store.getOutbox("rotate-1")).toMatchObject({
      availableAt: BASE_TIME,
      payload: { rotate_card: true },
    });

    expect(await store.enqueueConversationCardUpdate({
      ...input,
      eventSequence: 2,
      now: "2026-07-21T08:00:00.050Z",
      record: outbox({
        outboxId: "update-2",
        dedupeKey: "card:session-1:run-1:event:2",
        sequence: 0,
        payload: { content: "工具执行中" },
      }),
    })).toBe(2);
    expect(await store.getOutbox("update-2")).toMatchObject({
      availableAt: "2026-07-21T08:00:00.050Z",
      payload: { rotate_card: true },
    });
  });

  it("does not lease a terminal update ahead of a lower in-flight sequence", async () => {
    await store.createConversation(conversation());
    await store.startConversationRun({
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: outbox({
        outboxId: "create-card",
        dedupeKey: "card:session-1:run-1:create",
        operation: "create_card",
        sequence: 0,
        status: "sent",
      }),
    });
    const updateInput = {
      key: { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
      sessionId: "session-1", runId: "run-1", terminal: false, intervalMs: 500,
      now: BASE_TIME,
      eventSequence: 1,
      record: outbox({ outboxId: "update-low", dedupeKey: "card:session-1:run-1:event:1", sequence: 0 }),
    };
    await store.enqueueConversationCardUpdate(updateInput);
    const low = await store.leaseOutbox({
      now: "2026-07-21T08:00:01.000Z",
      leaseUntil: "2026-07-21T08:01:01.000Z",
      limit: 1,
      maxAttempts: 3,
    });
    expect(low[0]?.outboxId).toBe("update-low");
    await store.enqueueConversationCardUpdate({
      ...updateInput,
      eventSequence: 2,
      terminal: true,
      now: "2026-07-21T08:00:02.000Z",
      record: outbox({ outboxId: "update-terminal", dedupeKey: "card:session-1:run-1:event:2", sequence: 0 }),
    });

    await expect(store.leaseOutbox({
      now: "2026-07-21T08:00:03.000Z",
      leaseUntil: "2026-07-21T08:01:03.000Z",
      limit: 1,
      maxAttempts: 3,
    })).resolves.toHaveLength(0);
    await store.completeOutbox({
      outboxId: "update-low",
      attempts: low[0]!.attempts,
      leaseUntil: low[0]!.leaseUntil!,
    }, "2026-07-21T08:00:04.000Z");
    await expect(store.leaseOutbox({
      now: "2026-07-21T08:00:05.000Z",
      leaseUntil: "2026-07-21T08:01:05.000Z",
      limit: 1,
      maxAttempts: 3,
    })).resolves.toEqual([expect.objectContaining({ outboxId: "update-terminal", sequence: 2 })]);
  });

  it("leases pending and expired processing events and records retry state", async () => {
    await store.enqueueInboundEvent(inboundEvent());
    const first = await store.leaseInboundEvents({
      now: "2026-07-21T08:01:00.000Z",
      leaseUntil: "2026-07-21T08:02:00.000Z",
      limit: 10,
    });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ status: "processing", attempts: 1 });

    await expect(
      store.leaseInboundEvents({
        now: "2026-07-21T08:01:30.000Z",
        leaseUntil: "2026-07-21T08:02:30.000Z",
        limit: 10,
      })
    ).resolves.toHaveLength(0);

    const recovered = await store.leaseInboundEvents({
      now: "2026-07-21T08:02:00.001Z",
      leaseUntil: "2026-07-21T08:03:00.000Z",
      limit: 10,
    });
    expect(recovered[0]).toMatchObject({ status: "processing", attempts: 2 });

    expect(
      await store.failInboundEvent({
        appId: "cli_app_1",
        eventId: "event-1",
        availableAt: "2026-07-21T08:04:00.000Z",
        lastError: "sanitized timeout",
        updatedAt: "2026-07-21T08:03:01.000Z",
      })
    ).toBe(true);
    await expect(store.getInboundEvent("event-1")).resolves.toMatchObject({
      status: "failed",
      attempts: 2,
      availableAt: "2026-07-21T08:04:00.000Z",
      lastError: "sanitized timeout",
      leaseUntil: undefined,
    });
  });

  it("does not lease inbound events that reached maxAttempts", async () => {
    await store.enqueueInboundEvent(inboundEvent({ attempts: 3, status: "failed" }));
    await expect(
      store.leaseInboundEvents({
        now: "2026-07-21T08:01:00.000Z",
        leaseUntil: "2026-07-21T08:02:00.000Z",
        limit: 10,
        maxAttempts: 3,
      })
    ).resolves.toEqual([]);
  });

  it("terminally fails expired processing events that exhausted maxAttempts", async () => {
    await store.enqueueInboundEvent(
      inboundEvent({
        attempts: 3,
        status: "processing",
        leaseUntil: "2026-07-21T08:00:30.000Z",
      })
    );

    await expect(
      store.leaseInboundEvents({
        now: "2026-07-21T08:01:00.000Z",
        leaseUntil: "2026-07-21T08:02:00.000Z",
        limit: 10,
        maxAttempts: 3,
      })
    ).resolves.toEqual([]);
    await expect(store.getInboundEvent("event-1")).resolves.toMatchObject({
      status: "failed",
      attempts: 3,
      leaseUntil: undefined,
      lastError: "feishu_inbox_attempts_exhausted",
      updatedAt: "2026-07-21T08:01:00.000Z",
    });
  });

  it("allocates card sequences and advances projected event sequences monotonically", async () => {
    expect(await store.createConversation(conversation())).toBe(true);

    const allocated = await Promise.all([
      store.allocateCardSequence(
        { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
        "2026-07-21T08:01:00.000Z"
      ),
      store.allocateCardSequence(
        { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
        "2026-07-21T08:01:00.000Z"
      ),
    ]);
    expect([...allocated].sort()).toEqual([1, 2]);
    expect(
      await store.advanceLastEventSequence(
        { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
        5,
        "2026-07-21T08:02:00.000Z"
      )
    ).toBe(true);
    expect(
      await store.advanceLastEventSequence(
        { tenantKey: "feishu-tenant-1", openId: "ou_1", chatId: "oc_1" },
        4,
        "2026-07-21T08:03:00.000Z"
      )
    ).toBe(false);
    await expect(
      store.getConversation({
        tenantKey: "feishu-tenant-1",
        openId: "ou_1",
        chatId: "oc_1",
      })
    ).resolves.toMatchObject({ cardSequence: 2, lastEventSequence: 5 });
  });

  it("deduplicates outbox work and retries failed sends", async () => {
    expect(await store.enqueueOutbox(outbox())).toBe(true);
    expect(
      await store.enqueueOutbox(outbox({ outboxId: "outbox-2" }))
    ).toBe(false);

    const leased = await store.leaseOutbox({
      now: "2026-07-21T08:01:00.000Z",
      leaseUntil: "2026-07-21T08:02:00.000Z",
      limit: 1,
    });
    expect(leased[0]).toMatchObject({ status: "sending", attempts: 1 });
    expect(
      await store.failOutbox({
        outboxId: "outbox-1",
        attempts: leased[0]!.attempts,
        leaseUntil: leased[0]!.leaseUntil!,
        availableAt: "2026-07-21T08:05:00.000Z",
        lastError: "sanitized rate limit",
        updatedAt: "2026-07-21T08:02:01.000Z",
      })
    ).toBe(true);
    await expect(store.getOutbox("outbox-1")).resolves.toMatchObject({
      status: "failed",
      attempts: 1,
      availableAt: "2026-07-21T08:05:00.000Z",
      lastError: "sanitized rate limit",
    });
  });

  it("rejects completion and failure from an expired outbox lease", async () => {
    await store.enqueueOutbox(outbox({ operation: "reply_text" }));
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
    const staleLease = {
      outboxId: first.outboxId,
      attempts: first.attempts,
      leaseUntil: first.leaseUntil!,
    };

    await expect(store.completeOutbox(staleLease, "2026-07-21T08:03:01.000Z"))
      .resolves.toBe(false);
    await expect(store.failOutbox({
      ...staleLease,
      availableAt: "2026-07-21T08:05:00.000Z",
      lastError: "stale worker",
      updatedAt: "2026-07-21T08:03:01.000Z",
    })).resolves.toBe(false);
    await expect(store.getOutbox(first.outboxId)).resolves.toMatchObject({
      status: "sending",
      attempts: 2,
      leaseUntil: second.leaseUntil,
    });
    await expect(store.completeOutbox({
      outboxId: second.outboxId,
      attempts: second.attempts,
      leaseUntil: second.leaseUntil!,
    }, "2026-07-21T08:03:02.000Z")).resolves.toBe(true);
  });
});
