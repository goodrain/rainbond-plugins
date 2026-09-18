// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../mysql-test-helpers";
import { MysqlApprovalStore } from "../../../../src/server/db/stores/mysql-approval-store";
import { createApprovalRecord } from "../../../../src/server/stores/approval-store";
import type { MysqlClient } from "../../../../src/server/db/mysql-client";

describe.skipIf(!HAS_MYSQL)("MysqlApprovalStore (real MySQL)", () => {
  let client: MysqlClient;
  let store: MysqlApprovalStore;

  beforeAll(async () => {
    await setupMysqlTestDb();
    client = createTestMysqlClient();
    await client.ready;
    store = new MysqlApprovalStore(client.db);
  });

  afterAll(async () => {
    await client.destroy();
    await teardownMysqlTestDb();
  });

  beforeEach(async () => {
    await cleanTestRows(client);
  });

  it("create / getById / update round-trip with JSON scope", async () => {
    const approval = createApprovalRecord({
      approvalId: "ap1",
      tenantId: "test_tenant",
      sessionId: "cs_1",
      runId: "r1",
      skillId: "skill_x",
      description: "do thing",
      risk: "high",
      requestedBy: "user_a",
      scope: { tenantName: "t", regionName: "r" },
    });
    await store.create(approval);

    const got = await store.getById("ap1", "test_tenant");
    expect(got).not.toBeNull();
    expect(got!.risk).toBe("high");
    expect(got!.scope).toEqual({ tenantName: "t", regionName: "r" });

    await store.update({ ...got!, status: "approved", resolvedBy: "user_b" });
    const after = await store.getById("ap1", "test_tenant");
    expect(after!.status).toBe("approved");
    expect(after!.resolvedBy).toBe("user_b");
  });

  it("listPendingBySession returns only pending", async () => {
    const base = {
      tenantId: "test_tenant",
      sessionId: "cs_1",
      runId: "r1",
      skillId: "skill",
      description: "x",
      risk: "low" as const,
      requestedBy: "u",
    };
    await store.create(
      createApprovalRecord({ approvalId: "ap1", ...base, status: "pending" })
    );
    await store.create(
      createApprovalRecord({ approvalId: "ap2", ...base, status: "approved" })
    );

    const pending = await store.listPendingBySession("cs_1", "test_tenant");
    expect(pending.map((a) => a.approvalId)).toEqual(["ap1"]);
  });

  it("deleteBySession removes all approvals (any status)", async () => {
    const base = {
      tenantId: "test_tenant",
      sessionId: "cs_1",
      runId: "r1",
      skillId: "skill",
      description: "x",
      risk: "low" as const,
      requestedBy: "u",
    };
    await store.create(
      createApprovalRecord({ approvalId: "ap1", ...base, status: "pending" })
    );
    await store.create(
      createApprovalRecord({ approvalId: "ap2", ...base, status: "rejected" })
    );
    const removed = await store.deleteBySession("cs_1", "test_tenant");
    expect(removed).toBe(2);
  });
});
