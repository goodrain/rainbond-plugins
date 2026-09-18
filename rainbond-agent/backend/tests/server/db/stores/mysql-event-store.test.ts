// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers";
import { MysqlEventStore } from "../../../../src/server/db/stores/mysql-event-store";
import { createEventRecord } from "../../../../src/server/stores/event-store";
import type { MysqlClient } from "../../../../src/server/db/mysql-client";

describe.skipIf(!HAS_MYSQL)("MysqlEventStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlEventStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlEventStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("nextSequence returns 1, 2, 3, ... per (tenant, run)", async () => {
    expect(await store.nextSequence("r1", "test_tenant")).toBe(1);
    expect(await store.nextSequence("r1", "test_tenant")).toBe(2);
    expect(await store.nextSequence("r1", "test_tenant")).toBe(3);
    // Different run starts back at 1 (independent counter).
    expect(await store.nextSequence("r2", "test_tenant")).toBe(1);
  });

  it("reserveSequences atomically reserves a contiguous block", async () => {
    await expect(store.reserveSequences("r1", "test_tenant", 3)).resolves.toEqual({
      start: 1,
      end: 3,
    });
    await expect(store.reserveSequences("r1", "test_tenant", 2)).resolves.toEqual({
      start: 4,
      end: 5,
    });
  });

  it("append + listByRun honours afterSequence/limit/order", async () => {
    for (let i = 1; i <= 5; i++) {
      await store.append(
        createEventRecord({
          tenantId: "test_tenant",
          sessionId: "cs_1",
          runId: "r1",
          sequence: i,
          eventType: "log",
          payload: { i },
        })
      );
    }

    const all = await store.listByRun("r1", "test_tenant");
    expect(all.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5]);

    const after = await store.listByRun("r1", "test_tenant", { afterSequence: 2 });
    expect(after.map((e) => e.sequence)).toEqual([3, 4, 5]);

    const desc = await store.listByRun("r1", "test_tenant", {
      order: "desc",
      limit: 2,
    });
    expect(desc.map((e) => e.sequence)).toEqual([5, 4]);

    // JSON payload round-trips. mysql2 may return parsed object OR raw
    // string; the store normalizes both via decodeJson.
    expect(all[0].payload).toEqual({ i: 1 });
  });

  it("deleteBySession removes only matching session", async () => {
    await store.append(
      createEventRecord({
        tenantId: "test_tenant",
        sessionId: "cs_a",
        runId: "r_a",
        sequence: 1,
        eventType: "log",
        payload: {},
      })
    );
    await store.append(
      createEventRecord({
        tenantId: "test_tenant",
        sessionId: "cs_b",
        runId: "r_b",
        sequence: 1,
        eventType: "log",
        payload: {},
      })
    );
    const removed = await store.deleteBySession("cs_a", "test_tenant");
    expect(removed).toBe(1);
    expect(
      (await store.listByRun("r_b", "test_tenant")).map((e) => e.sequence)
    ).toEqual([1]);
  });
});
