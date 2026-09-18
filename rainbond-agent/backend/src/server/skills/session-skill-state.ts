import type { SessionStore } from "../stores/session-store.js";

/** Update only skill state; concurrent history/compaction writes must survive. */
export async function persistActiveSkills(
  store: SessionStore,
  input: {
    tenantId: string;
    sessionId: string;
    runId?: string;
    activeSkillIds: string[];
  }
): Promise<void> {
  let initialContext: string | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await store.getById(input.sessionId, input.tenantId);
    if (
      !session ||
      session.clearedAt ||
      (input.runId &&
        session.latestRunId &&
        session.latestRunId !== input.runId)
    ) {
      throw new Error(
        "Session changed before skill selection could be persisted."
      );
    }
    if (attempt === 0) initialContext = session.contextSignature;
    if (session.contextSignature !== initialContext)
      throw new Error("Session context changed during skill selection.");
    const patch = {
      pendingWorkflowContinuation: {
        ...(session.pendingWorkflowContinuation || {
          workflowId: "deep-dive-only",
          summary: "",
          selectedWorkflow: input.activeSkillIds[0],
        }),
        activeSkillIds: [...input.activeSkillIds],
      },
    };
    if (store.updateWithVersion) {
      if (
        await store.updateWithVersion(
          input.sessionId,
          input.tenantId,
          session.updatedAt,
          patch
        )
      )
        return;
    } else {
      await store.update({ ...session, ...patch });
      return;
    }
  }
  throw new Error(
    "Session changed repeatedly during skill selection; no stale snapshot was written."
  );
}
