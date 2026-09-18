import { describe, expect, it } from "vitest";
import { createInMemoryApprovalPolicyStore } from "./approval-policy-store.js";

describe("InMemoryApprovalPolicyStore", () => {
  it("matches the narrowest active session policy", async () => {
    const store = createInMemoryApprovalPolicyStore();
    const base = {
      tenantId: "shared",
      enterpriseId: "ent-1",
      userId: "u-1",
      sessionId: "cs-1",
      source: "web" as const,
      maxRisk: "medium" as const,
      createdBy: "u-1",
      expiresAt: "2026-07-22T00:00:00.000Z",
      createdAt: "2026-07-21T00:00:00.000Z",
    };
    await store.create({
      ...base,
      policyId: "policy-all",
      kind: "session_all",
    });
    await store.create({
      ...base,
      policyId: "policy-specific",
      kind: "session_target_operation",
      targetKey: "service:svc-1",
      operationKey: "rainbond_update_component",
    });

    await expect(
      store.findMatching({
        tenantId: "shared",
        enterpriseId: "ent-1",
        userId: "u-1",
        sessionId: "cs-1",
        targetKey: "service:svc-1",
        operationKey: "rainbond_update_component",
        risk: "low",
        now: "2026-07-21T01:00:00.000Z",
      })
    ).resolves.toMatchObject({ policyId: "policy-specific" });
  });

  it("keeps legacy Web policies valid for medium risk but never high risk", async () => {
    const store = createInMemoryApprovalPolicyStore();
    await store.create({
      policyId: "policy-low",
      tenantId: "shared",
      enterpriseId: "ent-1",
      userId: "u-1",
      sessionId: "cs-1",
      kind: "session_all",
      source: "web",
      maxRisk: "low",
      createdBy: "u-1",
      expiresAt: "2026-07-22T00:00:00.000Z",
      createdAt: "2026-07-21T00:00:00.000Z",
    });
    await expect(
      store.findMatching({
        tenantId: "shared",
        enterpriseId: "ent-1",
        userId: "u-1",
        sessionId: "cs-1",
        operationKey: "rainbond_update_component",
        risk: "medium",
        now: "2026-07-21T01:00:00.000Z",
      })
    ).resolves.toMatchObject({ policyId: "policy-low" });
    await expect(
      store.findMatching({
        tenantId: "shared",
        enterpriseId: "ent-1",
        userId: "u-1",
        sessionId: "cs-1",
        operationKey: "rainbond_delete_component",
        risk: "high",
        now: "2026-07-21T01:00:00.000Z",
      })
    ).resolves.toBeNull();
    await store.revoke("shared", "policy-low", "2026-07-21T02:00:00.000Z");
    await expect(
      store.list("shared", { sessionId: "cs-1", userId: "u-1" })
    ).resolves.toEqual([]);
  });
});
