import { describe, expect, it } from "vitest";
import { runStartupRecovery } from "./recovery-cron.js";
import {
  createInMemoryRunStore,
  createRunRecord,
  type RunStore,
} from "../stores/run-store.js";
import {
  createInMemorySessionStore,
  createSessionRecord,
  type SessionStore,
} from "../stores/session-store.js";
import {
  createInMemoryEventStore,
  createEventRecord,
  type EventStore,
} from "../stores/event-store.js";
import { createInMemoryApprovalStore } from "../stores/approval-store.js";
import { createInMemoryApprovalPolicyStore } from "../stores/approval-policy-store.js";

interface Harness {
  runStore: RunStore;
  sessionStore: SessionStore;
  eventStore: EventStore;
  approvalStore: ReturnType<typeof createInMemoryApprovalStore>;
  approvalPolicyStore: ReturnType<typeof createInMemoryApprovalPolicyStore>;
}

function makeHarness(): Harness {
  return {
    runStore: createInMemoryRunStore(),
    sessionStore: createInMemorySessionStore(),
    eventStore: createInMemoryEventStore(),
    approvalStore: createInMemoryApprovalStore(),
    approvalPolicyStore: createInMemoryApprovalPolicyStore(),
  };
}

async function seedSession(h: Harness, sessionId: string): Promise<void> {
  await h.sessionStore.create(
    createSessionRecord({
      sessionId,
      tenantId: "shared",
      userId: "1",
      sourceSystem: "test",
    })
  );
}

describe("runStartupRecovery", () => {
  it("reaps a run left in 'running' by a crashed process", async () => {
    const h = makeHarness();
    await seedSession(h, "cs_1");
    await h.runStore.create(
      createRunRecord({
        runId: "run_orphan",
        tenantId: "shared",
        sessionId: "cs_1",
        messageText: "hi",
        status: "running",
        // An hour ago so it is unambiguously not a brand-new run.
        startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      })
    );

    const reaped = await runStartupRecovery(h);

    expect(reaped).toBe(1);
    const after = await h.runStore.getById("run_orphan", "shared");
    expect(after?.status).toBe("cancelled");
    expect(after?.finishedAt).toBeTruthy();
  });

  it("reaps even when cancel was requested (the stuck-abort case)", async () => {
    const h = makeHarness();
    await seedSession(h, "cs_2");
    await h.runStore.create(
      createRunRecord({
        runId: "run_cancel",
        tenantId: "shared",
        sessionId: "cs_2",
        messageText: "hi",
        status: "running",
        cancelRequested: true,
        startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      })
    );

    const reaped = await runStartupRecovery(h);

    expect(reaped).toBe(1);
    const after = await h.runStore.getById("run_cancel", "shared");
    expect(after?.status).toBe("cancelled");
  });

  it("backfills the persisted terminal status instead of cancelling", async () => {
    const h = makeHarness();
    await seedSession(h, "cs_3");
    await h.runStore.create(
      createRunRecord({
        runId: "run_done",
        tenantId: "shared",
        sessionId: "cs_3",
        messageText: "hi",
        status: "running",
        startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      })
    );
    await h.eventStore.append(
      createEventRecord({
        tenantId: "shared",
        sessionId: "cs_3",
        runId: "run_done",
        sequence: 1,
        eventType: "run.status",
        payload: { type: "run.status", data: { status: "done" } },
        createdAt: new Date(Date.now() - 59 * 60_000).toISOString(),
      })
    );

    await runStartupRecovery(h);

    const after = await h.runStore.getById("run_done", "shared");
    expect(after?.status).toBe("completed");
  });

  it("leaves terminal runs untouched", async () => {
    const h = makeHarness();
    await seedSession(h, "cs_4");
    await h.runStore.create(
      createRunRecord({
        runId: "run_ok",
        tenantId: "shared",
        sessionId: "cs_4",
        messageText: "hi",
        status: "completed",
        startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 59 * 60_000).toISOString(),
      })
    );

    const reaped = await runStartupRecovery(h);

    expect(reaped).toBe(0);
    const after = await h.runStore.getById("run_ok", "shared");
    expect(after?.status).toBe("completed");
  });

  it("does not throw when the run store is unavailable", async () => {
    const failing = {
      sessionStore: createInMemorySessionStore(),
      eventStore: createInMemoryEventStore(),
      approvalStore: createInMemoryApprovalStore(),
      approvalPolicyStore: createInMemoryApprovalPolicyStore(),
      runStore: {
        findByStatusOlderThan: async () => {
          throw new Error("connect ECONNREFUSED 10.43.244.73:3306");
        },
      } as unknown as RunStore,
    };

    await expect(runStartupRecovery(failing)).resolves.toBe(0);
  });
});
