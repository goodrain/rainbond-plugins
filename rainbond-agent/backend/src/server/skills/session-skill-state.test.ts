import { expect, it, vi } from "vitest";
import { persistActiveSkills } from "./session-skill-state.js";
it("patches only skill state and retries version conflicts without overwriting history", async () => {
  let session: any = {
    sessionId: "s",
    tenantId: "t",
    latestRunId: "r",
    updatedAt: "v1",
    contextSignature: "scope",
    priorTurnMessages: [{ role: "user", content: "old" }],
    pendingWorkflowContinuation: { workflowId: "w", summary: "" },
  };
  const updateWithVersion = vi.fn(async (_s, _t, _v, patch) => {
    if (updateWithVersion.mock.calls.length === 1) {
      session = {
        ...session,
        updatedAt: "v2",
        priorTurnMessages: [{ role: "user", content: "new" }],
      };
      return false;
    }
    session = { ...session, ...patch };
    return true;
  });
  await persistActiveSkills(
    { getById: async () => session, updateWithVersion } as any,
    { sessionId: "s", tenantId: "t", runId: "r", activeSkillIds: ["ai"] }
  );
  expect(session.priorTurnMessages[0].content).toBe("new");
  expect(session.pendingWorkflowContinuation.activeSkillIds).toEqual(["ai"]);
  expect(Object.keys(updateWithVersion.mock.calls[1][3])).toEqual([
    "pendingWorkflowContinuation",
  ]);
});
it("rejects skill persistence after a run has been superseded", async () => {
  const write = vi.fn();
  await expect(
    persistActiveSkills(
      {
        getById: async () => ({ latestRunId: "new" }),
        updateWithVersion: write,
      } as any,
      { sessionId: "s", tenantId: "t", runId: "old", activeSkillIds: ["ai"] }
    )
  ).rejects.toThrow(/changed/);
  expect(write).not.toHaveBeenCalled();
});

it("does not revive skills when context changes during a version conflict", async () => {
  let session: any = {
    updatedAt: "1",
    contextSignature: "old",
    latestRunId: "r",
  };
  const store: any = {
    getById: async () => session,
    updateWithVersion: vi.fn(async () => {
      session = { ...session, contextSignature: "new" };
      return false;
    }),
  };
  await expect(
    persistActiveSkills(store, {
      sessionId: "s",
      tenantId: "t",
      runId: "r",
      activeSkillIds: ["ai"],
    })
  ).rejects.toThrow(/context changed/);
  expect(store.updateWithVersion).toHaveBeenCalledTimes(1);
});
it("initializes legacy continuation fields without replacing unrelated session data", async () => {
  let session: any = {
    sessionId: "s",
    tenantId: "t",
    updatedAt: "1",
    context: { teamName: "default" },
  };
  const store: any = {
    getById: async () => session,
    update: async (next: any) => {
      session = next;
    },
  };
  await persistActiveSkills(store, {
    sessionId: "s",
    tenantId: "t",
    activeSkillIds: ["ai"],
  });
  expect(session.pendingWorkflowContinuation).toMatchObject({
    workflowId: "deep-dive-only",
    selectedWorkflow: "ai",
    activeSkillIds: ["ai"],
  });
  expect(session.context.teamName).toBe("default");
});
it("fails after bounded concurrent writes instead of overwriting another update", async () => {
  const store: any = {
    getById: async () => ({ updatedAt: "1" }),
    updateWithVersion: vi.fn(async () => false),
  };
  await expect(
    persistActiveSkills(store, {
      sessionId: "s",
      tenantId: "t",
      activeSkillIds: ["ai"],
    })
  ).rejects.toThrow(/repeatedly/);
  expect(store.updateWithVersion).toHaveBeenCalledTimes(3);
});
