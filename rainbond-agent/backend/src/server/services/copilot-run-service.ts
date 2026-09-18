import type { RequestActor } from "../../shared/types.js";
import { createServerId } from "../utils/id.js";
import {
  createRunRecord,
  type RunRecord,
  type RunStore,
} from "../stores/run-store.js";
import type { SessionStore } from "../stores/session-store.js";
import { isSessionOwnedByActor } from "./copilot-session-service.js";

export interface CreateRunInput {
  actor: RequestActor;
  sessionId: string;
  message: string;
}

export interface CreateIdempotentRunInput extends CreateRunInput {
  runId: string;
}

export class CopilotRunService {
  constructor(
    private readonly runStore: RunStore,
    private readonly sessionStore: SessionStore
  ) {}

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const session = await this.sessionStore.getById(
      input.sessionId,
      input.actor.tenantId
    );

    if (!session || !isSessionOwnedByActor(session, input.actor)) {
      throw new Error("Session not found");
    }

    const run = createRunRecord({
      runId: createServerId("run"),
      tenantId: input.actor.tenantId,
      sessionId: input.sessionId,
      messageText: input.message,
    });

    await this.runStore.create(run);
    await this.sessionStore.update({
      ...session,
      latestRunId: run.runId,
      updatedAt: new Date().toISOString(),
    });

    return run;
  }

  async createRunIfAbsent(
    input: CreateIdempotentRunInput
  ): Promise<{ run: RunRecord; created: boolean }> {
    const session = await this.sessionStore.getById(
      input.sessionId,
      input.actor.tenantId
    );

    if (!session || !isSessionOwnedByActor(session, input.actor)) {
      throw new Error("Session not found");
    }

    const candidate = createRunRecord({
      runId: input.runId,
      tenantId: input.actor.tenantId,
      sessionId: input.sessionId,
      messageText: input.message,
    });
    const created = await this.runStore.createIfAbsent(candidate);
    if (!created) {
      const existing = await this.runStore.getById(
        input.runId,
        input.actor.tenantId
      );
      if (
        !existing ||
        existing.sessionId !== input.sessionId ||
        existing.messageText !== input.message
      ) {
        throw new Error("Idempotent run conflict");
      }
      return { run: existing, created: false };
    }

    await this.sessionStore.update({
      ...session,
      latestRunId: candidate.runId,
      updatedAt: new Date().toISOString(),
    });
    return { run: candidate, created: true };
  }
}
