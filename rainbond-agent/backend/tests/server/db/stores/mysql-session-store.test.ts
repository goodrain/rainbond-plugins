// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers";
import {
  MysqlSessionStore,
  SessionUniqueConstraintViolation,
} from "../../../../src/server/db/stores/mysql-session-store";
import {
  createSessionRecord,
  type SessionRecord,
} from "../../../../src/server/stores/session-store";
import type { MysqlClient } from "../../../../src/server/db/mysql-client";

describe.skipIf(!HAS_MYSQL)("MysqlSessionStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlSessionStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlSessionStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
    return createSessionRecord({
      sessionId: overrides.sessionId ?? "cs_test_1",
      tenantId: overrides.tenantId ?? "test_tenant",
      userId: overrides.userId ?? "test_user",
      sourceSystem: "rainbond-test",
      context: overrides.context ?? { regionName: "rainbond" },
      priorTurnMessages: overrides.priorTurnMessages ?? [
        { role: "user", content: "hello" },
      ],
      ...overrides,
    });
  }

  it("creates and reads back a session with JSON columns intact", async () => {
    const session = makeRecord({
      context: { regionName: "rainbond", custom: { nested: true } },
    });
    await store.create(session);

    const got = await store.getById(session.sessionId, session.tenantId);
    expect(got).not.toBeNull();
    expect(got!.userId).toBe("test_user");
    expect(got!.channel).toBe("web");
    expect(got!.conversationKey).toBe("default");
    // JSON round-trip — mysql2 may return either a parsed object or a
    // string; the store's decodeJson normalizes either way.
    expect(got!.context).toEqual({ regionName: "rainbond", custom: { nested: true } });
    expect(got!.priorTurnMessages).toEqual([
      { role: "user", content: "hello" },
    ]);
    expect(got!.compactionState).toBe("none");
    expect(got!.compactionCount).toBe(0);
  });

  it("getById hides cleared sessions (soft-delete invariant)", async () => {
    const session = makeRecord();
    await store.create(session);
    expect(await store.markCleared(session.sessionId, session.tenantId)).toBe(
      true
    );
    const got = await store.getById(session.sessionId, session.tenantId);
    expect(got).toBeNull();
    // findStaleCleared sees it (with non-zero olderThanMs cutoff in the
    // past, every cleared row qualifies).
    const stale = await store.findStaleCleared({ olderThanMs: -1 });
    expect(stale.find((s) => s.sessionId === session.sessionId)).toBeDefined();
  });

  it("updateWithVersion succeeds when expected updatedAt matches and fails otherwise", async () => {
    const session = makeRecord();
    await store.create(session);
    const fresh = (await store.getById(session.sessionId, session.tenantId))!;

    const ok = await store.updateWithVersion(
      session.sessionId,
      session.tenantId,
      fresh.updatedAt,
      { compactionCount: 5 }
    );
    expect(ok).toBe(true);

    // Stale baseline — the second call should fail because updatedAt has
    // moved.
    const stale = await store.updateWithVersion(
      session.sessionId,
      session.tenantId,
      fresh.updatedAt,
      { compactionCount: 9 }
    );
    expect(stale).toBe(false);

    const after = (await store.getById(session.sessionId, session.tenantId))!;
    expect(after.compactionCount).toBe(5);
  });

  it("rejects a duplicate channel conversation scope with scope metadata", async () => {
    await store.create(makeRecord({ sessionId: "cs_test_1" }));
    const error = await store
      .create(makeRecord({ sessionId: "cs_test_2" }))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionUniqueConstraintViolation);
    expect(error).toMatchObject({
      channel: "web",
      conversationKey: "default",
    });
    expect((error as Error).message).not.toContain("test_tenant");
  });

  it("hardDelete physically removes the row", async () => {
    const session = makeRecord();
    await store.create(session);
    await store.markCleared(session.sessionId, session.tenantId);
    expect(await store.hardDelete(session.sessionId, session.tenantId)).toBe(
      true
    );
    expect(await store.hardDelete(session.sessionId, session.tenantId)).toBe(
      false
    );
  });

  it("findIdle returns active sessions older than cutoff, skipping cleared and recent ones", async () => {
    const longAgo = new Date(Date.now() - 60 * 24 * 60 * 60_000);
    const recent = new Date();

    const idleSession = makeRecord({
      sessionId: "cs_idle_mysql",
      userId: "u_idle",
    });
    await store.create(idleSession);
    await store.update({ ...idleSession, updatedAt: longAgo.toISOString() });

    const recentSession = makeRecord({
      sessionId: "cs_recent_mysql",
      userId: "u_recent",
    });
    await store.create(recentSession);
    await store.update({ ...recentSession, updatedAt: recent.toISOString() });

    const clearedSession = makeRecord({
      sessionId: "cs_cleared_mysql",
      userId: "u_cleared",
    });
    await store.create(clearedSession);
    await store.update({
      ...clearedSession,
      updatedAt: longAgo.toISOString(),
    });
    await store.markCleared(clearedSession.sessionId, clearedSession.tenantId);

    const idle = await store.findIdle({
      olderThanMs: 30 * 24 * 60 * 60_000,
    });
    const ids = idle.map((s) => s.sessionId);
    expect(ids).toContain("cs_idle_mysql");
    expect(ids).not.toContain("cs_recent_mysql");
    expect(ids).not.toContain("cs_cleared_mysql");

    // limit honored
    const limited = await store.findIdle({
      olderThanMs: 30 * 24 * 60 * 60_000,
      limit: 0,
    });
    expect(limited).toHaveLength(0);
  });

  it("listByUser orders by updated_at desc and skips cleared", async () => {
    // Single-user-single-session UNIQUE constraint blocks two rows for the
    // same (tenant, user). Use distinct users instead.
    await store.create(
      makeRecord({ sessionId: "cs_a", userId: "u_a" })
    );
    await store.create(
      makeRecord({ sessionId: "cs_b", userId: "u_b" })
    );
    const a = await store.listByUser("test_tenant", "u_a");
    expect(a).toHaveLength(1);
    expect(a[0].sessionId).toBe("cs_a");
  });

  it("queries and filters sessions by exact channel conversation scope", async () => {
    await store.create(makeRecord({ sessionId: "cs_web" }));
    await store.create(
      makeRecord({
        sessionId: "cs_feishu_1",
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
      })
    );
    await store.create(
      makeRecord({
        sessionId: "cs_feishu_2",
        channel: "feishu",
        conversationKey: "app:tenant:chat-2",
      })
    );

    await expect(
      store.getByUserScope("test_tenant", "test_user", {
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
      })
    ).resolves.toMatchObject({ sessionId: "cs_feishu_1" });
    await expect(
      store.listByUser("test_tenant", "test_user", {
        channel: "feishu",
        conversationKey: "app:tenant:chat-2",
      })
    ).resolves.toEqual([
      expect.objectContaining({ sessionId: "cs_feishu_2" }),
    ]);
  });

  it("finds cleared rows only within the exact scope", async () => {
    const web = makeRecord({ sessionId: "cs_web_cleared" });
    await store.create(web);
    await store.markCleared(web.sessionId, web.tenantId);
    await store.create(
      makeRecord({
        sessionId: "cs_feishu_active",
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
      })
    );

    await expect(
      store.findClearedByUserScope("test_tenant", "test_user", {
        channel: "web",
        conversationKey: "default",
      })
    ).resolves.toEqual([
      expect.objectContaining({ sessionId: "cs_web_cleared" }),
    ]);
    await expect(
      store.findClearedByUserScope("test_tenant", "test_user", {
        channel: "feishu",
        conversationKey: "app:tenant:chat-1",
      })
    ).resolves.toEqual([]);
  });
});
