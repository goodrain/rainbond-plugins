// F7 — persistTurnHistory used to do read-modify-write without a version
// check, so a concurrent compaction (or an aberrant second run leaking past
// 409) could be silently overwritten. This helper threads the write through
// updateWithVersion + retries once, and on persistent contention falls back
// to a raw update so the run's appended history is never dropped.
import { describe, expect, it, vi } from "vitest";
import { persistPriorTurnWithLock } from "../../../src/server/stores/persist-prior-turn-with-lock.js";
import type {
  SessionRecord,
  SessionStore,
} from "../../../src/server/stores/session-store.js";
import type { ChatMessage } from "../../../src/llm/types.js";

function makeSession(overrides?: Partial<SessionRecord>): SessionRecord {
  const now = new Date().toISOString();
  return {
    sessionId: "s1",
    tenantId: "t1",
    userId: "u1",
    sourceSystem: "test",
    teamName: "team-a",
    context: {},
    contextSignature: "",
    verifiedScope: undefined,
    lastVerifiedScopeSignature: "",
    priorTurnMessages: [],
    priorTurnMessagesRaw: null,
    priorTurnChars: 0,
    priorTurnTokenEstimate: null,
    compactionState: "none",
    compactionCount: 0,
    pendingLlmContinuation: undefined,
    pendingWorkflowAction: undefined,
    pendingWorkflowContinuation: undefined,
    latestRunId: undefined,
    clearedAt: undefined,
    createdAt: now,
    updatedAt: now,
    ...(overrides ?? {}),
  } as SessionRecord;
}

interface FakeStoreOptions {
  conflictsRemaining?: number;
}

function fakeStore(
  initial: SessionRecord,
  options: FakeStoreOptions = {}
): SessionStore & {
  current: () => SessionRecord;
  updateCalls: Array<{ method: "withVersion" | "raw"; expectedUpdatedAt?: string }>;
  remainingConflicts: () => number;
} {
  let state: SessionRecord = { ...initial };
  let conflictsRemaining = options.conflictsRemaining ?? 0;
  const calls: Array<{ method: "withVersion" | "raw"; expectedUpdatedAt?: string }> = [];

  return {
    current: () => ({ ...state }),
    updateCalls: calls,
    remainingConflicts: () => conflictsRemaining,
    async getById() {
      return { ...state };
    },
    async update(record: SessionRecord) {
      calls.push({ method: "raw" });
      state = { ...record, updatedAt: new Date().toISOString() };
    },
    async updateWithVersion(
      _sessionId: string,
      _tenantId: string,
      expectedUpdatedAt: string,
      patch: Partial<SessionRecord>
    ): Promise<boolean> {
      calls.push({ method: "withVersion", expectedUpdatedAt });
      if (conflictsRemaining > 0) {
        conflictsRemaining -= 1;
        // simulate: a concurrent writer just landed a new updatedAt
        state = { ...state, updatedAt: new Date().toISOString() };
        return false;
      }
      if (state.updatedAt !== expectedUpdatedAt) {
        return false;
      }
      state = { ...state, ...patch, updatedAt: new Date().toISOString() };
      return true;
    },
    // unused in these tests
    async create() {},
    async listByUser() {
      return [];
    },
    async delete() {
      return false;
    },
    async markCleared() {
      return false;
    },
    async hardDelete() {
      return false;
    },
  } as any;
}

const cappedMessages: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "hi" },
  { role: "assistant", content: "hello" },
];

describe("persistPriorTurnWithLock (F7)", () => {
  it("forwards enterprise and source context to the compaction service", async () => {
    const store = fakeStore(makeSession({ sourceSystem: "feishu" }));
    const compactIfNeeded = vi.fn(async (messages: ChatMessage[]) => ({
      messages,
      didCompact: false,
      rawMessages: messages,
    }));

    await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      enterpriseId: "enterprise-1",
      sourceSystem: "feishu",
      completedMessages: cappedMessages,
      compactionService: { compactIfNeeded },
    });

    expect(compactIfNeeded).toHaveBeenCalledWith(cappedMessages, {
      sessionId: "s1",
      tenantId: "t1",
      enterpriseId: "enterprise-1",
      sourceSystem: "feishu",
    });
    expect(store.current().compactionCount).toBe(0);
    expect(store.current().compactionState).toBe("none");
    expect(store.current().priorTurnMessagesRaw).toBeNull();
  });

  it("publishes completion only after the compacted messages are persisted", async () => {
    const store = fakeStore(makeSession());
    const compacted: ChatMessage[] = [
      { role: "system", content: "base" },
      { role: "system", content: "[RainAgent conversation summary v1]\nsummary" },
      { role: "user", content: "latest" },
    ];
    const reportPersisted = vi.fn(async () => {
      expect(store.current().priorTurnMessages).toEqual(compacted);
      expect(store.current().compactionCount).toBe(1);
    });

    await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: cappedMessages,
      compactionService: {
        compactIfNeeded: async (messages) => ({
          status: "compacted" as const,
          messages: compacted,
          rawMessages: messages,
          didCompact: true,
          metrics: {
            inputChars: 100,
            outputChars: 50,
            inputTokenEstimate: 25,
            outputTokenEstimate: 12,
            shadowedMessageCount: 2,
            retainedMessageCount: 1,
            retainedUserTurns: 1,
            llmCalls: 1,
            durationMs: 5,
          },
        }),
        reportPersisted,
      },
    });

    expect(reportPersisted).toHaveBeenCalledTimes(1);
  });

  it("writes via updateWithVersion on the first try when there is no contention", async () => {
    const store = fakeStore(makeSession());
    const outcome = await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: cappedMessages,
    });
    expect(outcome).toBe("wrote");
    expect(store.updateCalls).toHaveLength(1);
    expect(store.updateCalls[0].method).toBe("withVersion");
    expect(store.current().priorTurnMessages).toEqual(cappedMessages);
    expect(store.current().priorTurnTokenEstimate).toBeGreaterThan(0);
  });

  it("offers the complete history to compaction before applying the storage cap", async () => {
    const store = fakeStore(makeSession());
    const completeMessages: ChatMessage[] = [
      { role: "system", content: "sys" },
      ...Array.from({ length: 90 }, (_, index) => [
        { role: "user" as const, content: `question-${index}` },
        { role: "assistant" as const, content: `answer-${index}` },
      ]).flat(),
    ];
    const compactIfNeeded = vi.fn(async (messages: ChatMessage[]) => ({
      status: "skipped" as const,
      reason: "nothing_to_compact",
      messages,
      didCompact: false,
      rawMessages: messages,
      metrics: {
        inputChars: 0,
        outputChars: 0,
        inputTokenEstimate: 0,
        outputTokenEstimate: 0,
        shadowedMessageCount: 0,
        retainedMessageCount: messages.length,
        retainedUserTurns: 0,
        llmCalls: 0,
        durationMs: 0,
      },
    }));

    await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: completeMessages,
      compactionService: { compactIfNeeded },
    });

    expect(compactIfNeeded.mock.calls[0][0]).toHaveLength(
      completeMessages.length
    );
    expect(store.current().priorTurnMessages!.length).toBeLessThan(
      completeMessages.length
    );
  });

  it("retries once after a single conflict and succeeds via updateWithVersion", async () => {
    const store = fakeStore(makeSession(), { conflictsRemaining: 1 });
    const outcome = await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: cappedMessages,
    });
    expect(outcome).toBe("wrote_after_retry");
    expect(store.updateCalls).toHaveLength(2);
    expect(store.updateCalls.every((c) => c.method === "withVersion")).toBe(true);
    expect(store.current().priorTurnMessages).toEqual(cappedMessages);
  });

  it("falls back to a raw update on a second conflict (with a warning) so run history is not dropped", async () => {
    const warn = vi.fn();
    const store = fakeStore(makeSession(), { conflictsRemaining: 2 });
    const outcome = await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: cappedMessages,
      logger: { warn },
    });
    expect(outcome).toBe("fallback_after_conflicts");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.updateCalls).toHaveLength(3);
    expect(store.updateCalls[0].method).toBe("withVersion");
    expect(store.updateCalls[1].method).toBe("withVersion");
    expect(store.updateCalls[2].method).toBe("raw");
    expect(store.current().priorTurnMessages).toEqual(cappedMessages);
  });

  it("returns missing_session if the session has been deleted before the helper runs", async () => {
    const store = {
      async getById() {
        return null;
      },
    } as any;
    const outcome = await persistPriorTurnWithLock({
      sessionStore: store,
      sessionId: "s1",
      tenantId: "t1",
      completedMessages: cappedMessages,
    });
    expect(outcome).toBe("missing_session");
  });

  it("does not overwrite history when a different run owns the session", async () => {
    const store = fakeStore(makeSession({ latestRunId: "run-new" }));
    const compactIfNeeded = vi.fn();

    const outcome = await persistPriorTurnWithLock({
      sessionStore: store as any,
      sessionId: "s1",
      tenantId: "t1",
      runId: "run-old",
      completedMessages: cappedMessages,
      compactionService: { compactIfNeeded },
    });

    expect(outcome).toBe("stale_session");
    expect(compactIfNeeded).not.toHaveBeenCalled();
    expect(store.updateCalls).toHaveLength(0);
  });
});
