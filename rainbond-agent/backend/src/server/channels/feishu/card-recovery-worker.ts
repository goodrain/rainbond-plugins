import { publicCopilotEventSchema, type PublicCopilotEvent } from "../../../shared/contracts.js";
import { SHARED_SESSION_TENANT_ID } from "../../../shared/session-scope.js";
import type { ApprovalStore } from "../../stores/approval-store.js";
import type { EventStore } from "../../stores/event-store.js";
import type { FeishuConversationRecord, FeishuStore } from "../../stores/feishu-store.js";
import type { RunRecord, RunStore } from "../../stores/run-store.js";
import type { SessionStore } from "../../stores/session-store.js";
import type { FeishuCardProjector } from "./card-projector.js";

const POLL_MS = 1_000;
const RECOVERY_LIMIT = 1_000;
const EVENT_BATCH_LIMIT = 1_000;

export interface FeishuCardRecoveryWorkerOptions {
  store: FeishuStore;
  eventStore: EventStore;
  runStore: RunStore;
  sessionStore: SessionStore;
  approvalStore: ApprovalStore;
  projector: FeishuCardProjector;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

export class FeishuCardRecoveryWorker {
  private readonly store: FeishuStore;
  private readonly eventStore: EventStore;
  private readonly runStore: RunStore;
  private readonly sessionStore: SessionStore;
  private readonly approvalStore: ApprovalStore;
  private readonly projector: FeishuCardProjector;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly recoveredApprovalCards = new Set<string>();

  constructor(options: FeishuCardRecoveryWorkerOptions) {
    this.store = options.store;
    this.eventStore = options.eventStore;
    this.runStore = options.runStore;
    this.sessionStore = options.sessionStore;
    this.approvalStore = options.approvalStore;
    this.projector = options.projector;
    this.setIntervalFn = options.setIntervalFn ?? setInterval;
    this.clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  }

  start(): void {
    if (this.timer) return;
    this.projector.start();
    void this.runOnce().catch(() => {
      console.warn("[feishu] card recovery failed");
    });
    this.timer = this.setIntervalFn(() => {
      void this.runOnce().catch(() => {
        console.warn("[feishu] card recovery failed");
      });
    }, POLL_MS);
  }

  stop(): void {
    if (this.timer) {
      this.clearIntervalFn(this.timer);
      this.timer = undefined;
    }
    this.projector.stop();
  }

  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      await this.projector.flushPending();
      const conversations = await this.store.listActiveConversations(
        RECOVERY_LIMIT
      );
      for (const conversation of conversations) {
        await this.recoverConversation(conversation);
      }
      return conversations.length;
    } finally {
      this.running = false;
    }
  }

  private async recoverConversation(
    conversation: FeishuConversationRecord
  ): Promise<void> {
    const runId = conversation.activeRunId;
    if (!runId) return;
    let afterSequence = conversation.lastEventSequence;
    while (true) {
      const records = await this.eventStore.listByRun(
        runId,
        SHARED_SESSION_TENANT_ID,
        {
          afterSequence,
          limit: EVENT_BATCH_LIMIT,
          order: "asc",
        }
      );
      for (const record of records) {
        afterSequence = Math.max(afterSequence, record.sequence);
        const parsed = publicCopilotEventSchema.safeParse(record.payload);
        if (!parsed.success) continue;
        await this.projector.project(parsed.data);
      }
      if (records.length < EVENT_BATCH_LIMIT) break;
    }
    await this.projector.flushPending(conversation.sessionId);

    const current = await this.store.getConversation({
      tenantKey: conversation.tenantKey,
      openId: conversation.openId,
      chatId: conversation.chatId,
    });
    if (!current?.activeRunId || current.activeRunId !== runId) return;
    const latest = await this.store.getLatestCardOutbox(
      conversation.sessionId,
      runId
    );
    if (latest?.payload.terminal === true) return;
    const run = await this.runStore.getById(
      runId,
      SHARED_SESSION_TENANT_ID
    );
    if (run?.status === "waiting_approval" && latest?.status === "sent") {
      await this.recoverPendingApproval(current, runId);
      return;
    }
    if (!run || !isTerminalRun(run)) return;

    let sequence = current.lastEventSequence;
    const session = await this.sessionStore.getById(
      conversation.sessionId,
      SHARED_SESSION_TENANT_ID
    );
    const answer = lastAssistantText(session?.priorTurnMessages);
    if (answer) {
      sequence += 1;
      await this.projector.project(
        syntheticEvent(conversation, runId, sequence, "chat.message.completed", {
          content: answer,
        })
      );
    }
    sequence += 1;
    await this.projector.project(
      syntheticEvent(conversation, runId, sequence, "run.status", {
        status: terminalStatus(run),
      })
    );
    await this.projector.flushPending(conversation.sessionId);
  }

  private async recoverPendingApproval(
    conversation: FeishuConversationRecord,
    runId: string
  ): Promise<void> {
    const pending = await this.approvalStore.listPendingBySession(
      conversation.sessionId,
      SHARED_SESSION_TENANT_ID
    );
    const approval = pending.find(
      (item) => item.runId === runId && item.source === "feishu"
    );
    if (!approval) return;

    const recoveryKey = `${approval.tenantId}:${approval.approvalId}`;
    if (this.recoveredApprovalCards.has(recoveryKey)) return;
    this.recoveredApprovalCards.add(recoveryKey);
    try {
      await this.projector.recoverPendingApproval({
        sessionId: conversation.sessionId,
        runId,
        approval: {
          approval_id: approval.approvalId,
          description: approval.description,
          risk: approval.risk,
        },
        timestamp: new Date().toISOString(),
      });
      await this.projector.flushPending(conversation.sessionId);
    } catch (error) {
      this.recoveredApprovalCards.delete(recoveryKey);
      throw error;
    }
  }
}

function isTerminalRun(run: RunRecord): boolean {
  return run.status === "completed" || run.status === "failed" || run.status === "cancelled";
}

function terminalStatus(run: RunRecord): string {
  if (run.status === "completed") return "done";
  if (run.status === "cancelled") return "cancelled";
  return "error";
}

function lastAssistantText(
  messages: Array<{ role: string; content?: string | null }> | undefined
): string {
  if (!messages) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "assistant" && typeof message.content === "string") {
      return message.content;
    }
  }
  return "";
}

function syntheticEvent(
  conversation: FeishuConversationRecord,
  runId: string,
  sequence: number,
  type: string,
  data: Record<string, unknown>
): PublicCopilotEvent {
  return publicCopilotEventSchema.parse({
    type,
    tenantId: SHARED_SESSION_TENANT_ID,
    sessionId: conversation.sessionId,
    runId,
    sequence,
    timestamp: new Date().toISOString(),
    data,
  });
}

interface LifecycleServer {
  listening?: boolean;
  once(event: "listening" | "close", listener: () => void): unknown;
}

interface LifecycleWorker {
  start(): void;
  stop(): void;
}

export function attachFeishuCardRecoveryLifecycle(
  server: LifecycleServer,
  worker: LifecycleWorker
): void {
  const start = () => worker.start();
  if (server.listening) start();
  else server.once("listening", start);
  server.once("close", () => worker.stop());
}
