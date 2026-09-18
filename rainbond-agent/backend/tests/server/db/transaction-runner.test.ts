// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "./mysql-test-helpers";
import { MysqlTransactionRunner } from "../../../src/server/db/transaction-runner";
import { MysqlSessionStore } from "../../../src/server/db/stores/mysql-session-store";
import { createSessionRecord } from "../../../src/server/stores/session-store";
import type { MysqlClient } from "../../../src/server/db/mysql-client";

describe.skipIf(!HAS_MYSQL)("MysqlTransactionRunner (real MySQL)", () => {
  let client: MysqlClient;
  let runner: MysqlTransactionRunner;
  let outerStore: MysqlSessionStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    runner = new MysqlTransactionRunner(client.db);
    outerStore = new MysqlSessionStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("commits all writes when the callback resolves", async () => {
    await runner.run(async (tx) => {
      await tx.session.create(
        createSessionRecord({
          sessionId: "cs_a",
          tenantId: "test_tenant",
          userId: "u_a",
          sourceSystem: "test",
        })
      );
    });
    expect(await outerStore.getById("cs_a", "test_tenant")).not.toBeNull();
  });

  it("rolls back when the callback throws", async () => {
    await expect(
      runner.run(async (tx) => {
        await tx.session.create(
          createSessionRecord({
            sessionId: "cs_b",
            tenantId: "test_tenant",
            userId: "u_b",
            sourceSystem: "test",
          })
        );
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(await outerStore.getById("cs_b", "test_tenant")).toBeNull();
  });
});
