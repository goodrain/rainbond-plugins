// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers";
import { MysqlRunStore } from "../../../../src/server/db/stores/mysql-run-store";
import { createRunRecord } from "../../../../src/server/stores/run-store";
import type { MysqlClient } from "../../../../src/server/db/mysql-client";

describe.skipIf(!HAS_MYSQL)("MysqlRunStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlRunStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlRunStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("create / getById / update round-trip", async () => {
    const run = createRunRecord({
      runId: "r1",
      tenantId: "test_tenant",
      sessionId: "cs_1",
      messageText: "hello world",
    });
    await store.create(run);

    const got = await store.getById("r1", "test_tenant");
    expect(got).not.toBeNull();
    expect(got!.messageText).toBe("hello world");
    expect(got!.cancelRequested).toBe(false);
    expect(got!.status).toBe("pending");

    await store.update({ ...got!, status: "running" });
    expect((await store.getById("r1", "test_tenant"))!.status).toBe("running");
  });

  it("atomically creates a deterministic run only once", async () => {
    const run = createRunRecord({
      runId: `run_fs_${"a".repeat(48)}`,
      tenantId: "test_tenant",
      sessionId: "cs_1",
      messageText: "status",
    });

    const results = await Promise.all([
      store.createIfAbsent(run),
      store.createIfAbsent(run),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.listBySession("cs_1", "test_tenant")).toHaveLength(1);
  });

  it("setCancelRequested and getCancelRequested round-trip TINYINT->boolean", async () => {
    await store.create(
      createRunRecord({
        runId: "r1",
        tenantId: "test_tenant",
        sessionId: "cs_1",
        messageText: "x",
      })
    );
    expect(await store.getCancelRequested("r1", "test_tenant")).toBe(false);
    expect(await store.setCancelRequested("r1", "test_tenant", true)).toBe(true);
    expect(await store.getCancelRequested("r1", "test_tenant")).toBe(true);

    // missing run
    expect(await store.setCancelRequested("nope", "test_tenant", true)).toBe(
      false
    );
  });

  it("deleteBySession removes only matching session", async () => {
    await store.create(
      createRunRecord({
        runId: "r1",
        tenantId: "test_tenant",
        sessionId: "cs_a",
        messageText: "a",
      })
    );
    await store.create(
      createRunRecord({
        runId: "r2",
        tenantId: "test_tenant",
        sessionId: "cs_b",
        messageText: "b",
      })
    );
    const removed = await store.deleteBySession("cs_a", "test_tenant");
    expect(removed).toBe(1);
    expect(await store.getById("r2", "test_tenant")).not.toBeNull();
  });

  it("findStaleAbortRequested filters by cancel_requested + status + start time", async () => {
    const longAgo = new Date(Date.now() - 60_000).toISOString();
    await store.create(
      createRunRecord({
        runId: "r1",
        tenantId: "test_tenant",
        sessionId: "cs_1",
        messageText: "x",
        status: "running",
        cancelRequested: true,
        startedAt: longAgo,
      })
    );
    // Status that should be excluded.
    await store.create(
      createRunRecord({
        runId: "r2",
        tenantId: "test_tenant",
        sessionId: "cs_2",
        messageText: "y",
        status: "completed",
        cancelRequested: true,
        startedAt: longAgo,
      })
    );

    const stale = await store.findStaleAbortRequested({
      olderThanMs: 30_000,
      statusIn: ["running", "waiting_approval"],
    });
    expect(stale.map((r) => r.runId)).toEqual(["r1"]);
  });
});
