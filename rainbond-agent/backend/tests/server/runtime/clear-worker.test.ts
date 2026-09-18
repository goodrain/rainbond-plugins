// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performAsyncHardDelete } from "../../../src/server/runtime/clear-worker";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import { createInMemoryApprovalPolicyStore } from "../../../src/server/stores/approval-policy-store";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";
import {
  createInMemorySessionStore,
  createSessionRecord,
} from "../../../src/server/stores/session-store";
import { createStores } from "../../../src/server/stores/store-factory";
import {
  HAS_MYSQL,
  cleanTestRows,
  createTestMysqlClient,
  setupMysqlTestDb,
  teardownMysqlTestDb,
} from "../db/mysql-test-helpers";
import type { MysqlClient } from "../../../src/server/db/mysql-client";

function buildDeps() {
  return {
    sessionStore: createInMemorySessionStore(),
    runStore: createInMemoryRunStore(),
    approvalStore: createInMemoryApprovalStore(),
    approvalPolicyStore: createInMemoryApprovalPolicyStore(),
    eventStore: createInMemoryEventStore(),
  };
}

async function seedClearedSession(
  deps: ReturnType<typeof buildDeps>,
  sessionId: string,
  tenantId: string
) {
  const session = createSessionRecord({
    sessionId,
    tenantId,
    userId: "u_1",
    sourceSystem: "ops-console",
  });
  await deps.sessionStore.create(session);
  await deps.sessionStore.markCleared(sessionId, tenantId);
}

describe("performAsyncHardDelete", () => {
  it("waits for the in-flight run to settle before deleting", async () => {
    const deps = buildDeps();
    await seedClearedSession(deps, "cs_1", "t_1");
    await deps.runStore.create({
      runId: "run_1",
      tenantId: "t_1",
      sessionId: "cs_1",
      messageText: "hi",
      status: "running",
      startedAt: new Date().toISOString(),
    });

    const sleepCalls: number[] = [];
    let nowMs = 0;
    const sleep = async (ms: number) => {
      sleepCalls.push(ms);
      nowMs += ms;
      // After the second poll, settle the run.
      if (sleepCalls.length === 2) {
        const run = await deps.runStore.getById("run_1", "t_1");
        if (run) {
          await deps.runStore.update({ ...run, status: "cancelled" });
        }
      }
    };

    await performAsyncHardDelete("cs_1", "t_1", deps, {
      maxWaitMs: 10_000,
      pollIntervalMs: 100,
      now: () => nowMs,
      sleep,
    });

    // Polled twice, then proceeded once the run settled.
    expect(sleepCalls.length).toBeGreaterThanOrEqual(2);
    // Hard-delete actually happened.
    const sessionAfter = await deps.sessionStore
      // bypass clearedAt filter via list:
      .findStaleCleared({ olderThanMs: -1_000 });
    expect(sessionAfter).toEqual([]);
  });

  it("proceeds with hard-delete even if the run never settles", async () => {
    const deps = buildDeps();
    await seedClearedSession(deps, "cs_2", "t_1");
    await deps.runStore.create({
      runId: "run_2",
      tenantId: "t_1",
      sessionId: "cs_2",
      messageText: "stuck",
      status: "running",
      startedAt: new Date().toISOString(),
    });

    let nowMs = 0;
    const sleep = async (ms: number) => {
      nowMs += ms;
    };

    await performAsyncHardDelete("cs_2", "t_1", deps, {
      maxWaitMs: 1_000,
      pollIntervalMs: 200,
      now: () => nowMs,
      sleep,
    });

    // The run is still 'running' (orphan) — design accepts this.
    // Session row, however, must be gone.
    const survivors = await deps.sessionStore.findStaleCleared({
      olderThanMs: -1_000,
    });
    expect(survivors).toEqual([]);
    // Runs were also wiped.
    const runs = await deps.runStore.listBySession("cs_2", "t_1");
    expect(runs).toEqual([]);
  });

  it("is idempotent — running twice on a missing session is a no-op", async () => {
    const deps = buildDeps();
    await performAsyncHardDelete("cs_missing", "t_1", deps, {
      maxWaitMs: 0,
      sleep: async () => {},
    });
    await performAsyncHardDelete("cs_missing", "t_1", deps, {
      maxWaitMs: 0,
      sleep: async () => {},
    });
    // No throw is the test.
    expect(true).toBe(true);
  });

  it("deletes events first, then approvals, runs, finally session", async () => {
    const deps = buildDeps();
    await seedClearedSession(deps, "cs_3", "t_1");
    await deps.eventStore.append({
      tenantId: "t_1",
      sessionId: "cs_3",
      runId: "run_3",
      sequence: 1,
      eventType: "run.status",
      payload: { status: "thinking" },
      createdAt: new Date().toISOString(),
    });
    await deps.approvalStore.create({
      approvalId: "ap_3",
      tenantId: "t_1",
      sessionId: "cs_3",
      runId: "run_3",
      skillId: "x",
      description: "x",
      risk: "high",
      status: "pending",
      requestedBy: "u_1",
      requestedAt: new Date().toISOString(),
    });
    await deps.approvalPolicyStore.create({
      policyId: "policy-3",
      tenantId: "t_1",
      enterpriseId: "ent-1",
      userId: "u_1",
      sessionId: "cs_3",
      kind: "session_all",
      maxRisk: "low",
      source: "web",
      createdBy: "u_1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });
    await deps.runStore.create({
      runId: "run_3",
      tenantId: "t_1",
      sessionId: "cs_3",
      messageText: "x",
      status: "completed",
      startedAt: new Date().toISOString(),
    });

    const order: string[] = [];
    const wrap = <T extends Record<string, any>>(label: string, store: T): T => {
      const original = store.deleteBySession?.bind(store);
      if (!original) return store;
      (store as any).deleteBySession = async (...args: unknown[]) => {
        order.push(label);
        return original(...args);
      };
      return store;
    };
    wrap("events", deps.eventStore);
    wrap("approvals", deps.approvalStore);
    wrap("runs", deps.runStore);
    const sessionHardDeleteOriginal = deps.sessionStore.hardDelete.bind(
      deps.sessionStore
    );
    deps.sessionStore.hardDelete = async (...args) => {
      order.push("session");
      return sessionHardDeleteOriginal(...args);
    };

    await performAsyncHardDelete("cs_3", "t_1", deps, {
      maxWaitMs: 0,
      sleep: async () => {},
    });
    expect(order).toEqual(["events", "approvals", "runs", "session"]);

    // Verify everything is gone.
    expect(
      await deps.eventStore.listByRun("run_3", "t_1")
    ).toEqual([]);
    expect(
      await deps.approvalStore.listPendingBySession("cs_3", "t_1")
    ).toEqual([]);
    expect(await deps.runStore.listBySession("cs_3", "t_1")).toEqual([]);
    expect(
      await deps.approvalPolicyStore.list("t_1", { sessionId: "cs_3" })
    ).toEqual([]);
  });
});

describe.skipIf(!HAS_MYSQL)(
  "performAsyncHardDelete in file+mysql double-write mode",
  () => {
    let client: MysqlClient;

    beforeAll(async () => {
      await setupMysqlTestDb();
      client = createTestMysqlClient();
      await client.ready;
    });

    afterAll(async () => {
      if (client) await client.destroy();
      await teardownMysqlTestDb();
    });

    it(
      "removes session, runs, approvals, events from BOTH file and mysql",
      async () => {
        await cleanTestRows(client);
        const dir = await mkdtemp(path.join(tmpdir(), "copilot-clear-dw-"));
        try {
          const stores = createStores({
            mode: "file+mysql",
            dataDir: dir,
            mysqlClient: client,
            // Quiet shadow logs so accidental shadow no-ops don't pollute output.
            logger: () => {},
          });

          const sessionId = "cs_dw_clear";
          const tenantId = "test_clear_dw";
          const runId = "run_dw_clear";

          // Seed via the WRAPPED stores so both file (primary) and mysql
          // (shadow) get rows.
          const session = createSessionRecord({
            sessionId,
            tenantId,
            userId: "u_clear",
            sourceSystem: "test",
          });
          await stores.sessionStore.create(session);
          await stores.runStore.create({
            runId,
            tenantId,
            sessionId,
            messageText: "hi",
            status: "completed",
            startedAt: new Date().toISOString(),
          });
          await stores.approvalStore.create({
            approvalId: "ap_dw_clear",
            tenantId,
            sessionId,
            runId,
            skillId: "x",
            description: "x",
            risk: "high",
            status: "pending",
            requestedBy: "u_clear",
            requestedAt: new Date().toISOString(),
          });
          await stores.eventStore.append({
            tenantId,
            sessionId,
            runId,
            sequence: 1,
            eventType: "run.status",
            payload: { status: "thinking" },
            createdAt: new Date().toISOString(),
          });

          // Soft-delete via wrapper — file & mysql both get clearedAt.
          await stores.sessionStore.markCleared(sessionId, tenantId);

          // Sanity: file still has the cleared session row.
          const fileBefore = await stores.sessionStore.findStaleCleared({
            olderThanMs: -1_000,
          });
          expect(
            fileBefore.some(
              (s) => s.sessionId === sessionId && s.tenantId === tenantId
            )
          ).toBe(true);

          // Sanity: mysql has the cleared session row too.
          const mysqlBefore = await client.db
            .selectFrom("copilot_session")
            .selectAll()
            .where("session_id", "=", sessionId)
            .where("tenant_id", "=", tenantId)
            .executeTakeFirst();
          expect(mysqlBefore).toBeDefined();

          // Act: hard-delete with the txRunner (mysql-only, exactly the
          // production wiring in copilot-controller.ts:1490-1503).
          await performAsyncHardDelete(
            sessionId,
            tenantId,
            {
              sessionStore: stores.sessionStore,
              runStore: stores.runStore,
              approvalStore: stores.approvalStore,
              approvalPolicyStore: stores.approvalPolicyStore,
              eventStore: stores.eventStore,
              txRunner: stores.txRunner,
            },
            { maxWaitMs: 0, sleep: async () => {} }
          );

          // Mysql side: every row gone.
          const mysqlSessionAfter = await client.db
            .selectFrom("copilot_session")
            .selectAll()
            .where("session_id", "=", sessionId)
            .executeTakeFirst();
          expect(mysqlSessionAfter).toBeUndefined();
          const mysqlRunAfter = await client.db
            .selectFrom("copilot_run")
            .selectAll()
            .where("session_id", "=", sessionId)
            .executeTakeFirst();
          expect(mysqlRunAfter).toBeUndefined();
          const mysqlApprovalAfter = await client.db
            .selectFrom("copilot_approval")
            .selectAll()
            .where("session_id", "=", sessionId)
            .executeTakeFirst();
          expect(mysqlApprovalAfter).toBeUndefined();
          const mysqlEventAfter = await client.db
            .selectFrom("copilot_event")
            .selectAll()
            .where("session_id", "=", sessionId)
            .executeTakeFirst();
          expect(mysqlEventAfter).toBeUndefined();

          // File (primary) side: the orphan row must also be gone. This is
          // the bug the fix addresses — pre-fix, only mysql is cleaned.
          const fileAfter = await stores.sessionStore.findStaleCleared({
            olderThanMs: -1_000,
          });
          expect(
            fileAfter.find(
              (s) => s.sessionId === sessionId && s.tenantId === tenantId
            )
          ).toBeUndefined();
          expect(await stores.runStore.listBySession(sessionId, tenantId)).toEqual(
            []
          );
          expect(
            await stores.approvalStore.listPendingBySession(sessionId, tenantId)
          ).toEqual([]);
          expect(
            await stores.eventStore.listByRun(runId, tenantId)
          ).toEqual([]);

          for (const c of stores.cleanup) await c();
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
    );
  }
);
