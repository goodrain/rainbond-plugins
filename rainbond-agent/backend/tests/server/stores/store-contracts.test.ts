// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApprovalRecord } from "../../../src/server/stores/approval-store";
import { createEventRecord } from "../../../src/server/stores/event-store";
import {
  createInMemoryRunStore,
  createRunRecord,
} from "../../../src/server/stores/run-store";
import {
  createInMemorySessionStore,
  createSessionRecord,
  normalizeSessionRecord,
  normalizeSessionScope,
  SessionUniqueConstraintViolation,
  WEB_SESSION_SCOPE,
  type SessionRecord,
  type SessionStore,
} from "../../../src/server/stores/session-store";
import { FileSessionStore } from "../../../src/server/stores/file-stores";

describe("server store contracts", () => {
  describe("session scope normalization", () => {
    it("defaults new and legacy sessions to web/default", () => {
      const created = createSessionRecord({
        sessionId: "cs_default_scope",
        tenantId: "t_123",
        userId: "u_456",
        sourceSystem: "ops-console",
      });
      const legacy = normalizeSessionRecord({
        ...created,
        channel: undefined,
        conversationKey: undefined,
      } as unknown as SessionRecord);

      expect(created).toMatchObject(WEB_SESSION_SCOPE);
      expect(legacy).toMatchObject(WEB_SESSION_SCOPE);
    });

    it("forces every web scope to the default conversation", () => {
      expect(
        normalizeSessionScope({
          channel: "web",
          conversationKey: "client-controlled-value",
        })
      ).toEqual(WEB_SESSION_SCOPE);
    });

    it.each([
      "",
      "contains whitespace",
      "contains/slash",
      "contains-unicode-飞书",
      "x".repeat(192),
    ])("rejects unsafe Feishu conversation key %j", (conversationKey) => {
      expect(() =>
        normalizeSessionScope({ channel: "feishu", conversationKey })
      ).toThrow(/conversation key/i);
    });

    it("accepts a safe Feishu conversation key", () => {
      expect(
        normalizeSessionScope({
          channel: "feishu",
          conversationKey: "cli_a1:tenant-2:oc_chat_3",
        })
      ).toEqual({
        channel: "feishu",
        conversationKey: "cli_a1:tenant-2:oc_chat_3",
      });
    });
  });

  it("creates a tenant-scoped session record", () => {
    const session = createSessionRecord({
      sessionId: "cs_123",
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      authMode: "user_jwt",
      teamName: "team-a",
      contextSignature: "team-a|region-a|app-a|component-a|candidate",
    });

    expect(session.sessionId).toBe("cs_123");
    expect(session.tenantId).toBe("t_123");
    expect(session.userId).toBe("u_456");
    expect(session.username).toBe("alice");
    expect(session.authMode).toBe("user_jwt");
    expect(session.teamName).toBe("team-a");
    expect(session.contextSignature).toBe(
      "team-a|region-a|app-a|component-a|candidate"
    );
    expect(session.status).toBe("active");
  });

  it("creates a run and event record linked to the same tenant and session", () => {
    const run = createRunRecord({
      runId: "run_123",
      tenantId: "t_123",
      sessionId: "cs_123",
      messageText: "check frontend-ui",
    });
    const event = createEventRecord({
      tenantId: "t_123",
      sessionId: "cs_123",
      runId: "run_123",
      sequence: 1,
      eventType: "run.status",
      payload: { status: "thinking" },
    });

    expect(run.status).toBe("pending");
    expect(event.runId).toBe("run_123");
    expect(event.sequence).toBe(1);
    expect(event.payload).toEqual({ status: "thinking" });
  });

  it("atomically creates a deterministic run only once in memory", async () => {
    const store = createInMemoryRunStore();
    const run = createRunRecord({
      runId: `run_fs_${"a".repeat(48)}`,
      tenantId: "t_123",
      sessionId: "cs_123",
      messageText: "status",
    });

    const results = await Promise.all([
      store.createIfAbsent(run),
      store.createIfAbsent(run),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.listBySession("cs_123", "t_123")).toHaveLength(1);
  });

  it("creates an approval record with a pending status by default", () => {
    const approval = createApprovalRecord({
      approvalId: "ap_123",
      tenantId: "t_123",
      sessionId: "cs_123",
      runId: "run_123",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui",
      requestedBy: "u_456",
      risk: "high",
    });

    expect(approval.status).toBe("pending");
    expect(approval.requestedBy).toBe("u_456");
    expect(approval.resolvedBy).toBeUndefined();
  });
});

interface StoreFactory {
  name: string;
  create: () => Promise<SessionStore>;
}

describe("file store cleanup", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  const factories: StoreFactory[] = [
    {
      name: "InMemorySessionStore",
      create: async () => createInMemorySessionStore(),
    },
    {
      name: "FileSessionStore",
      create: async () => {
        const dir = await mkdtemp(join(tmpdir(), "copilot-store-contracts-"));
        tempDirs.push(dir);
        return new FileSessionStore(dir);
      },
    },
  ];

  for (const factory of factories) {
    describe(`SessionStore listByUser/delete contract (${factory.name})`, () => {
    async function seedFour(store: SessionStore) {
      // Different updatedAt timestamps so ordering is deterministic.
      await store.create(
        createSessionRecord({
          sessionId: "s_tu_old",
          tenantId: "T",
          userId: "U",
          channel: "feishu",
          conversationKey: "app:tenant:chat-new",
          sourceSystem: "ops",
          createdAt: "2025-01-01T00:00:00.000Z",
          updatedAt: "2025-01-01T00:00:00.000Z",
        })
      );
      await store.create(
        createSessionRecord({
          sessionId: "s_tu_new",
          tenantId: "T",
          userId: "U",
          sourceSystem: "ops",
          createdAt: "2025-01-02T00:00:00.000Z",
          updatedAt: "2025-01-05T00:00:00.000Z",
        })
      );
      await store.create(
        createSessionRecord({
          sessionId: "s_t_other",
          tenantId: "T",
          userId: "OTHER",
          sourceSystem: "ops",
          createdAt: "2025-01-03T00:00:00.000Z",
          updatedAt: "2025-01-03T00:00:00.000Z",
        })
      );
      await store.create(
        createSessionRecord({
          sessionId: "s_other_u",
          tenantId: "OTHER",
          userId: "U",
          sourceSystem: "ops",
          createdAt: "2025-01-04T00:00:00.000Z",
          updatedAt: "2025-01-04T00:00:00.000Z",
        })
      );
    }

    it("returns only sessions where tenantId AND userId both match", async () => {
      const store = await factory.create();
      await seedFour(store);

      const results = await store.listByUser("T", "U");
      const ids = results.map((s) => s.sessionId).sort();
      expect(ids).toEqual(["s_tu_new", "s_tu_old"]);
    });

    it("orders by updatedAt desc", async () => {
      const store = await factory.create();
      await seedFour(store);

      const results = await store.listByUser("T", "U");
      expect(results.map((s) => s.sessionId)).toEqual(["s_tu_new", "s_tu_old"]);
    });

    it("respects limit and offset", async () => {
      const store = await factory.create();
      // Seed 5 sessions for T/U with increasing updatedAt
      for (let i = 0; i < 5; i++) {
        await store.create(
          createSessionRecord({
            sessionId: `s_${i}`,
            tenantId: "T",
            userId: "U",
            channel: i === 0 ? "web" : "feishu",
            conversationKey: i === 0 ? "default" : `app:tenant:chat-${i}`,
            sourceSystem: "ops",
            createdAt: `2025-01-0${i + 1}T00:00:00.000Z`,
            updatedAt: `2025-01-0${i + 1}T00:00:00.000Z`,
          })
        );
      }

      const limited = await store.listByUser("T", "U", { limit: 2 });
      expect(limited.map((s) => s.sessionId)).toEqual(["s_4", "s_3"]);

      const offset = await store.listByUser("T", "U", { limit: 2, offset: 2 });
      expect(offset.map((s) => s.sessionId)).toEqual(["s_2", "s_1"]);
    });

    it("delete returns true and removes when tenant+user match", async () => {
      const store = await factory.create();
      await seedFour(store);

      const removed = await store.delete("s_tu_old", "T", "U");
      expect(removed).toBe(true);
      expect(await store.getById("s_tu_old", "T")).toBeNull();
    });

    it("delete returns false on tenant mismatch and does not remove", async () => {
      const store = await factory.create();
      await seedFour(store);

      const removed = await store.delete("s_tu_old", "WRONG", "U");
      expect(removed).toBe(false);
      expect(await store.getById("s_tu_old", "T")).not.toBeNull();
    });

    it("delete returns false on userId mismatch and does not remove", async () => {
      const store = await factory.create();
      await seedFour(store);

      const removed = await store.delete("s_tu_old", "T", "WRONG");
      expect(removed).toBe(false);
      expect(await store.getById("s_tu_old", "T")).not.toBeNull();
    });

    it("after delete, listByUser no longer includes that session", async () => {
      const store = await factory.create();
      await seedFour(store);

      await store.delete("s_tu_new", "T", "U");
      const results = await store.listByUser("T", "U");
      expect(results.map((s) => s.sessionId)).toEqual(["s_tu_old"]);
    });

    it("keeps web and Feishu chats in separate singleton scopes", async () => {
      const store = await factory.create();
      const records = [
        createSessionRecord({
          sessionId: "web-1",
          tenantId: "T",
          userId: "U",
          sourceSystem: "ops",
        }),
        createSessionRecord({
          sessionId: "feishu-1",
          tenantId: "T",
          userId: "U",
          channel: "feishu",
          conversationKey: "app:tenant:chat-1",
          sourceSystem: "feishu",
        }),
        createSessionRecord({
          sessionId: "feishu-2",
          tenantId: "T",
          userId: "U",
          channel: "feishu",
          conversationKey: "app:tenant:chat-2",
          sourceSystem: "feishu",
        }),
      ];

      for (const record of records) await store.create(record);

      await expect(
        store.getByUserScope("T", "U", WEB_SESSION_SCOPE)
      ).resolves.toMatchObject({ sessionId: "web-1" });
      await expect(
        store.getByUserScope("T", "U", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-2",
        })
      ).resolves.toMatchObject({ sessionId: "feishu-2" });
      await expect(
        store.listByUser("T", "U", { channel: "web" })
      ).resolves.toEqual([expect.objectContaining({ sessionId: "web-1" })]);
      await expect(
        store.listByUser("T", "U", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-1",
        })
      ).resolves.toEqual([expect.objectContaining({ sessionId: "feishu-1" })]);
    });

    it("rejects another row in an occupied scope without leaking scope values", async () => {
      const store = await factory.create();
      const first = createSessionRecord({
        sessionId: "feishu-1",
        tenantId: "tenant-secret",
        userId: "user-secret",
        channel: "feishu",
        conversationKey: "app:tenant:chat-secret",
        sourceSystem: "feishu",
      });
      await store.create(first);

      const error = await store
        .create({ ...first, sessionId: "feishu-2" })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(SessionUniqueConstraintViolation);
      expect(error).toMatchObject({
        tenantId: "tenant-secret",
        userId: "user-secret",
        channel: "feishu",
        conversationKey: "app:tenant:chat-secret",
      });
      expect((error as Error).message).not.toContain("tenant-secret");
      expect((error as Error).message).not.toContain("chat-secret");
    });

    it("keeps tombstone lookup and uniqueness isolated by exact scope", async () => {
      const store = await factory.create();
      const web = createSessionRecord({
        sessionId: "web-cleared",
        tenantId: "T",
        userId: "U",
        sourceSystem: "ops",
      });
      const feishu = createSessionRecord({
        sessionId: "feishu-active",
        tenantId: "T",
        userId: "U",
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
        sourceSystem: "feishu",
      });
      await store.create(web);
      await store.markCleared(web.sessionId, web.tenantId);
      await store.create(feishu);

      await expect(
        store.findClearedByUserScope("T", "U", WEB_SESSION_SCOPE)
      ).resolves.toEqual([
        expect.objectContaining({ sessionId: "web-cleared" }),
      ]);
      await expect(
        store.findClearedByUserScope("T", "U", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-1",
        })
      ).resolves.toEqual([]);
      await expect(
        store.create({ ...web, sessionId: "web-blocked", clearedAt: null })
      ).rejects.toBeInstanceOf(SessionUniqueConstraintViolation);
      await expect(
        store.getByUserScope("T", "U", {
          channel: "feishu",
          conversationKey: "app:tenant:chat-1",
        })
      ).resolves.toMatchObject({ sessionId: "feishu-active" });
    });
  });
  }
});
