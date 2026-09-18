// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import { createInMemoryRunStore } from "../stores/run-store.js";
import { createInMemorySessionStore } from "../stores/session-store.js";
import { CopilotRunService } from "./copilot-run-service.js";
import { CopilotSessionService } from "./copilot-session-service.js";

const groupActor: RequestActor = {
  tenantId: "shared",
  userId: "7",
  username: "employee",
  enterpriseId: "eid",
  sourceSystem: "feishu",
  authMode: "internal",
  roles: [],
  groupDelegation: {
    groupPolicyId: "policy-1",
    memberGrantId: "grant-7",
    delegatedByUserId: "1",
    policyRevision: 2,
  },
};

describe("CopilotRunService Feishu group ownership", () => {
  it("creates a run for the matching synthetic group session owner", async () => {
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const session = await new CopilotSessionService(sessionStore).createSession({
      actor: groupActor,
      scope: { channel: "feishu", conversationKey: "cli:tenant:chat" },
    });

    const run = await new CopilotRunService(runStore, sessionStore).createRunIfAbsent({
      actor: groupActor,
      sessionId: session.sessionId,
      message: "status",
      runId: `run_fs_${"a".repeat(48)}`,
    });

    expect(run.created).toBe(true);
    expect(run.run.sessionId).toBe(session.sessionId);
  });

  it("rejects an actor delegated by another group policy", async () => {
    const sessionStore = createInMemorySessionStore();
    const session = await new CopilotSessionService(sessionStore).createSession({
      actor: groupActor,
      scope: { channel: "feishu", conversationKey: "cli:tenant:chat" },
    });
    const otherActor: RequestActor = {
      ...groupActor,
      groupDelegation: {
        ...groupActor.groupDelegation!,
        groupPolicyId: "policy-2",
      },
    };

    await expect(new CopilotRunService(
      createInMemoryRunStore(),
      sessionStore
    ).createRun({
      actor: otherActor,
      sessionId: session.sessionId,
      message: "status",
    })).rejects.toThrow("Session not found");
  });
});
