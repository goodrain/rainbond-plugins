// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import { createInMemorySessionStore } from "../stores/session-store.js";
import { CopilotSessionService } from "./copilot-session-service.js";

const baseActor: RequestActor = {
  tenantId: "shared",
  userId: "7",
  username: "employee",
  enterpriseId: "eid",
  sourceSystem: "feishu",
  authMode: "internal",
  roles: [],
};

describe("CopilotSessionService Feishu group scope", () => {
  it("shares one synthetic session principal across authorized group members", async () => {
    const service = new CopilotSessionService(createInMemorySessionStore());
    const scope = { channel: "feishu" as const, conversationKey: "cli:tenant:chat" };
    const delegation = {
      groupPolicyId: "policy-1",
      memberGrantId: "grant-7",
      delegatedByUserId: "1",
      policyRevision: 2,
    };
    const first = await service.createSession({ actor: { ...baseActor, groupDelegation: delegation }, scope });
    const second = await service.createSession({
      actor: {
        ...baseActor,
        userId: "8",
        username: "other",
        groupDelegation: { ...delegation, memberGrantId: "grant-8" },
      },
      scope,
    });
    expect(second.sessionId).toBe(first.sessionId);
    expect(first.userId).toMatch(/^fg_[a-f0-9]{48}$/);
    await expect(service.getSession(first.sessionId, {
      tenantId: "shared",
      userId: "8",
      groupDelegation: { ...delegation, memberGrantId: "grant-8" },
    }, scope))
      .resolves.toMatchObject({ sessionId: first.sessionId });
    await expect(service.getSession(first.sessionId, {
      tenantId: "shared",
      userId: "8",
      groupDelegation: {
        ...delegation,
        groupPolicyId: "policy-2",
        memberGrantId: "grant-other",
      },
    }, scope)).rejects.toThrow("Session not found");
  });

  it("keeps normal web session ownership unchanged", async () => {
    const service = new CopilotSessionService(createInMemorySessionStore());
    const webActor = { ...baseActor, authMode: "user_jwt" as const, sourceSystem: "rainbond-ui" };
    const session = await service.createSession({ actor: webActor });
    expect(session.userId).toBe("7");
    await expect(service.getSession(session.sessionId, { tenantId: "shared", userId: "8" }))
      .rejects.toThrow("Session not found");
  });
});
