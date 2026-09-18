import { describe, expect, it } from "vitest";
import {
  createApprovalRecord,
  createInMemoryApprovalStore,
} from "./approval-store.js";

describe("approval resume leases", () => {
  it("allows only one owner to claim and complete a ready approval", async () => {
    const store = createInMemoryApprovalStore();
    await store.create(
      createApprovalRecord({
        approvalId: "ap-ready",
        tenantId: "shared",
        sessionId: "cs-1",
        runId: "run-1",
        skillId: "rainbond_update_component",
        description: "update",
        risk: "low",
        requestedBy: "u-1",
        status: "approved",
        resumeState: "ready",
        resumeAttempts: 0,
      })
    );

    await expect(
      store.claimResume("shared", "ap-ready", {
        owner: "worker-1",
        now: "2026-07-22T00:00:00.000Z",
        leaseUntil: "2026-07-22T00:01:00.000Z",
        maxAttempts: 3,
      })
    ).resolves.toMatchObject({
      resumeState: "leased",
      resumeOwner: "worker-1",
      resumeAttempts: 1,
    });
    await expect(
      store.claimResume("shared", "ap-ready", {
        owner: "worker-2",
        now: "2026-07-22T00:00:30.000Z",
        leaseUntil: "2026-07-22T00:01:30.000Z",
        maxAttempts: 3,
      })
    ).resolves.toBeNull();
    await expect(
      store.completeResume(
        "shared",
        "ap-ready",
        "worker-1",
        "2026-07-22T00:00:40.000Z"
      )
    ).resolves.toBe(true);
    await expect(store.listResumable("2026-07-22T00:02:00.000Z", 10, 3)).resolves.toEqual([]);
  });

  it("reclaims an expired lease and stops after the attempt limit", async () => {
    const store = createInMemoryApprovalStore();
    await store.create(
      createApprovalRecord({
        approvalId: "ap-expired",
        tenantId: "shared",
        sessionId: "cs-1",
        runId: "run-1",
        skillId: "rainbond_update_component",
        description: "update",
        risk: "low",
        requestedBy: "u-1",
        status: "approved",
        resumeState: "leased",
        resumeOwner: "dead-worker",
        resumeLeaseUntil: "2026-07-21T23:59:00.000Z",
        resumeAttempts: 2,
      })
    );

    const claimed = await store.claimResume("shared", "ap-expired", {
      owner: "worker-2",
      now: "2026-07-22T00:00:00.000Z",
      leaseUntil: "2026-07-22T00:01:00.000Z",
      maxAttempts: 3,
    });
    expect(claimed).toMatchObject({ resumeOwner: "worker-2", resumeAttempts: 3 });
    await expect(
      store.failResume("shared", "ap-expired", "worker-2", "boom", 3)
    ).resolves.toEqual({ updated: true, terminal: true });
    await expect(store.listResumable("2026-07-22T00:02:00.000Z", 10, 3)).resolves.toEqual([]);
  });

  it("renews an active lease only for its current owner", async () => {
    const store = createInMemoryApprovalStore();
    await store.create(
      createApprovalRecord({
        approvalId: "ap-running",
        tenantId: "shared",
        sessionId: "cs-1",
        runId: "run-1",
        skillId: "rainbond_kube_wait_condition",
        description: "wait for rollout",
        risk: "low",
        requestedBy: "u-1",
        status: "approved",
        resumeState: "ready",
        resumeAttempts: 0,
      })
    );

    await store.claimResume("shared", "ap-running", {
      owner: "worker-1",
      now: "2026-07-22T00:00:00.000Z",
      leaseUntil: "2026-07-22T00:01:00.000Z",
      maxAttempts: 3,
    });

    await expect(
      store.renewResumeLease(
        "shared",
        "ap-running",
        "worker-2",
        "2026-07-22T00:03:00.000Z"
      )
    ).resolves.toBe(false);
    await expect(
      store.renewResumeLease(
        "shared",
        "ap-running",
        "worker-1",
        "2026-07-22T00:03:00.000Z"
      )
    ).resolves.toBe(true);
    await expect(
      store.listResumable("2026-07-22T00:02:00.000Z", 10, 3)
    ).resolves.toEqual([]);
  });
});
