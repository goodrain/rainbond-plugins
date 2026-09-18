import type { FeishuConfig } from "../../config/feishu-config.js";
import type {
  FeishuConversationKey,
  FeishuOutboxRecord,
  FeishuStore,
  OutboxLeaseIdentity,
} from "../../stores/feishu-store.js";
import {
  FeishuApiError,
  type FeishuCardAdapter,
} from "./cardkit-adapter.js";

const LEASE_MS = 30_000;
const POLL_MS = 250;

interface FeishuOutboxWorkerOptions {
  store: FeishuStore;
  adapter: FeishuCardAdapter | (() => FeishuCardAdapter | undefined);
  config: FeishuConfig;
  now?: () => Date;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  onDelivered?: (record: FeishuOutboxRecord, deliveredAt: string) => Promise<void>;
  onExhausted?: (
    record: FeishuOutboxRecord,
    errorCode: string,
    failedAt: string
  ) => Promise<void>;
}

interface CardTarget extends FeishuConversationKey {
  sessionId: string;
  runId: string;
}

function requiredString(
  object: Record<string, unknown>,
  key: string
): string {
  const value = object[key];
  if (typeof value !== "string" || !value) throw new Error("invalid_feishu_outbox");
  return value;
}

function optionalApproval(payload: Record<string, unknown>) {
  const value = payload.approval;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const approval = value as Record<string, unknown>;
  if (
    typeof approval.approval_id !== "string" ||
    !["low", "medium", "high"].includes(String(approval.risk))
  ) {
    return undefined;
  }
  return {
    approvalId: approval.approval_id,
    risk: approval.risk as "low" | "medium" | "high",
  };
}

function cardTarget(record: FeishuOutboxRecord): CardTarget {
  return {
    tenantKey: requiredString(record.target, "tenantKey"),
    openId: requiredString(record.target, "openId"),
    chatId: requiredString(record.target, "chatId"),
    sessionId: requiredString(record.target, "sessionId"),
    runId: requiredString(record.target, "runId"),
  };
}

function leaseIdentity(record: FeishuOutboxRecord): OutboxLeaseIdentity {
  if (!record.leaseUntil) throw new Error("invalid_feishu_outbox_lease");
  return {
    outboxId: record.outboxId,
    attempts: record.attempts,
    leaseUntil: record.leaseUntil,
  };
}

export class FeishuOutboxWorker {
  private readonly store: FeishuStore;
  private readonly adapterProvider: () => FeishuCardAdapter | undefined;
  private readonly config: FeishuConfig;
  private readonly now: () => Date;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;
  private readonly onDelivered?: FeishuOutboxWorkerOptions["onDelivered"];
  private readonly onExhausted?: FeishuOutboxWorkerOptions["onExhausted"];
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(options: FeishuOutboxWorkerOptions) {
    this.store = options.store;
    this.adapterProvider = typeof options.adapter === "function"
      ? options.adapter
      : () => options.adapter as FeishuCardAdapter;
    this.config = options.config;
    this.now = options.now ?? (() => new Date());
    this.setIntervalFn = options.setIntervalFn ?? setInterval;
    this.clearIntervalFn = options.clearIntervalFn ?? clearInterval;
    this.onDelivered = options.onDelivered;
    this.onExhausted = options.onExhausted;
  }

  start(): void {
    if (!this.config.enabled || this.timer) return;
    this.timer = this.setIntervalFn(() => {
      void this.runOnce().catch(() => {
        console.warn("[feishu] outbox polling failed");
      });
    }, POLL_MS);
  }

  stop(): void {
    if (!this.timer) return;
    this.clearIntervalFn(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const now = this.now();
      const records = await this.store.leaseOutbox({
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
        limit: this.config.outboxWorkerConcurrency,
        maxAttempts: this.config.maxAttempts,
      });
      await Promise.all(records.map((record) => this.process(record)));
      return records.length;
    } finally {
      this.running = false;
    }
  }

  private async process(record: FeishuOutboxRecord): Promise<void> {
    const lease = leaseIdentity(record);
    try {
      const adapter = this.adapterProvider();
      if (!adapter) throw new Error("feishu_adapter_unavailable");
      if (record.operation === "reply_text") {
        await adapter.replyText({
          chatId: requiredString(record.target, "chatId"),
          ...(typeof record.target.messageId === "string"
            ? { messageId: record.target.messageId }
            : {}),
          requestId: record.outboxId,
          text: requiredString(record.payload, "text"),
        });
        const deliveredAt = this.now().toISOString();
        await this.store.completeOutbox(lease, deliveredAt);
        await this.recordDelivered(record, deliveredAt);
        return;
      }
      if (record.operation === "reply_card") {
        if (!adapter.replyCard) throw new Error("feishu_card_reply_unavailable");
        const card = record.payload.card;
        if (!card || typeof card !== "object" || Array.isArray(card)) {
          throw new Error("invalid_feishu_outbox");
        }
        await adapter.replyCard({
          chatId: requiredString(record.target, "chatId"),
          ...(typeof record.target.messageId === "string"
            ? { messageId: record.target.messageId }
            : {}),
          requestId: record.outboxId,
          card: card as Record<string, unknown>,
        });
        await this.store.completeOutbox(lease, this.now().toISOString());
        return;
      }
      if (record.operation === "send_card") {
        if (!adapter.sendCardToChat) throw new Error("feishu_card_send_unavailable");
        const card = record.payload.card;
        if (!card || typeof card !== "object" || Array.isArray(card)) {
          throw new Error("invalid_feishu_outbox");
        }
        await adapter.sendCardToChat({
          chatId: requiredString(record.target, "chatId"),
          requestId: record.outboxId,
          card: card as Record<string, unknown>,
        });
        const deliveredAt = this.now().toISOString();
        await this.store.completeOutbox(lease, deliveredAt);
        await this.recordDelivered(record, deliveredAt);
        return;
      }
      if (record.operation === "create_card") {
        await this.createCard(record, adapter);
        return;
      }
      if (record.payload.rotate_card === true) {
        await this.rotateCard(record, adapter);
        return;
      }
      await this.updateCard(record, adapter);
    } catch (error) {
      const now = this.now();
      const errorCode =
        error instanceof FeishuApiError
          ? error.code
          : "feishu_outbox_delivery_failed";
      const apiOperation =
        error instanceof FeishuApiError ? error.operation : undefined;
      if (
        record.attempts >= this.config.maxAttempts &&
        (record.operation === "create_card" || record.operation === "update_card")
      ) {
        try {
          const target = cardTarget(record);
          const settled = await this.store.settleExhaustedCardDelivery(
            lease,
            target,
            target.runId,
            record.operation === "update_card" && record.payload.terminal === true,
            now.toISOString()
          );
          if (settled) {
            console.warn("[feishu] card delivery attempts exhausted", {
              outboxId: record.outboxId,
              operation: record.operation,
              attempts: record.attempts,
              ...(apiOperation ? { apiOperation } : {}),
              errorCode,
            });
            return;
          }
        } catch {
          // Fall through to the ordinary fenced failure transition.
        }
      }
      const exponent = Math.max(0, Math.min(record.attempts - 1, 6));
      await this.store.failOutbox({
        outboxId: record.outboxId,
        attempts: lease.attempts,
        leaseUntil: lease.leaseUntil,
        availableAt: new Date(now.getTime() + 1000 * 2 ** exponent).toISOString(),
        lastError: errorCode,
        updatedAt: now.toISOString(),
      });
      if (record.attempts >= this.config.maxAttempts) {
        await this.recordExhausted(record, errorCode, now.toISOString());
      }
      console.warn("[feishu] outbox delivery failed", {
        outboxId: record.outboxId,
        operation: record.operation,
        attempts: record.attempts,
        errorCode,
        ...(apiOperation ? { apiOperation } : {}),
      });
    }
  }

  private async recordDelivered(
    record: FeishuOutboxRecord,
    deliveredAt: string
  ): Promise<void> {
    if (!this.onDelivered) return;
    try {
      await this.onDelivered(record, deliveredAt);
    } catch {
      console.warn("[feishu] outbox delivery callback failed", {
        outboxId: record.outboxId,
        operation: record.operation,
      });
    }
  }

  private async recordExhausted(
    record: FeishuOutboxRecord,
    errorCode: string,
    failedAt: string
  ): Promise<void> {
    if (!this.onExhausted) return;
    try {
      await this.onExhausted(record, errorCode, failedAt);
    } catch {
      console.warn("[feishu] outbox failure callback failed", {
        outboxId: record.outboxId,
        operation: record.operation,
      });
    }
  }

  private async createCard(
    record: FeishuOutboxRecord,
    adapter: FeishuCardAdapter
  ): Promise<void> {
    const target = cardTarget(record);
    let conversation = await this.store.getConversation(target);
    if (!conversation || conversation.activeRunId !== target.runId) {
      throw new Error("feishu_conversation_run_mismatch");
    }
    if (!conversation.cardId) {
      const approval = optionalApproval(record.payload);
      const created = await adapter.createCard({
        content: requiredString(record.payload, "content"),
        ...(record.payload.collapsible === true ? { collapsible: true } : {}),
        ...(approval
          ? {
              approval,
              summary: requiredString(record.payload, "summary"),
            }
          : {}),
      });
      const persisted = await this.store.recordCardCreated(
        leaseIdentity(record),
        target,
        target.runId,
        created.cardId,
        this.now().toISOString()
      );
      if (!persisted) throw new Error("feishu_card_persist_failed");
      conversation = await this.store.getConversation(target);
    }
    if (!conversation?.cardId) throw new Error("feishu_card_missing");
    let messageId = conversation.messageId;
    if (!messageId) {
      const sent = await adapter.sendCardReference({
        chatId: target.chatId,
        cardId: conversation.cardId,
        requestId: record.outboxId,
      });
      messageId = sent.messageId;
    }
    const completed = await this.store.completeCardCreate(
      leaseIdentity(record),
      target,
      target.runId,
      messageId,
      false,
      this.now().toISOString()
    );
    if (!completed) throw new Error("feishu_card_message_persist_failed");
  }

  private async rotateCard(
    record: FeishuOutboxRecord,
    adapter: FeishuCardAdapter
  ): Promise<void> {
    const target = cardTarget(record);
    let conversation = await this.store.getConversation(target);
    if (!conversation?.cardId || conversation.activeRunId !== target.runId) {
      throw new Error("feishu_conversation_run_mismatch");
    }
    const settledContent = record.payload.settled_card_content;
    const settledSummary = record.payload.settled_card_summary;
    if (
      conversation.messageId &&
      typeof settledContent === "string" &&
      settledContent &&
      typeof settledSummary === "string" &&
      settledSummary
    ) {
      await adapter.updateCard({
        cardId: conversation.cardId,
        sequence: record.sequence,
        requestId: `${record.outboxId}:settle`,
        content: settledContent,
        terminal: true,
        summary: settledSummary,
        replaceCard: true,
      });
    }
    if (conversation.messageId) {
      const approval = optionalApproval(record.payload);
      const created = await adapter.createCard({
        content: requiredString(record.payload, "content"),
        ...(record.payload.collapsible === true ? { collapsible: true } : {}),
        ...(approval
          ? {
              approval,
              summary: requiredString(record.payload, "summary"),
            }
          : {}),
        ...(record.payload.terminal === true
          ? {
              terminal: true,
              summary: requiredString(record.payload, "summary"),
            }
          : {}),
      });
      const persisted = await this.store.recordReplacementCardCreated(
        leaseIdentity(record),
        target,
        target.runId,
        created.cardId,
        this.now().toISOString()
      );
      if (!persisted) throw new Error("feishu_replacement_card_persist_failed");
      conversation = await this.store.getConversation(target);
    }
    if (!conversation?.cardId) throw new Error("feishu_card_missing");
    let messageId = conversation.messageId;
    if (!messageId) {
      const sent = await adapter.sendCardReference({
        chatId: target.chatId,
        cardId: conversation.cardId,
        requestId: record.outboxId,
      });
      messageId = sent.messageId;
    }
    const completed = await this.store.completeCardCreate(
      leaseIdentity(record),
      target,
      target.runId,
      messageId,
      record.payload.terminal === true,
      this.now().toISOString()
    );
    if (!completed) throw new Error("feishu_replacement_card_message_persist_failed");
  }

  private async updateCard(
    record: FeishuOutboxRecord,
    adapter: FeishuCardAdapter
  ): Promise<void> {
    const target = cardTarget(record);
    const conversation = await this.store.getConversation(target);
    if (!conversation?.cardId || !conversation.messageId) {
      throw new Error("feishu_card_not_ready");
    }
    const terminal = record.payload.terminal === true;
    await adapter.updateCard({
      cardId: conversation.cardId,
      sequence: record.sequence,
      requestId: record.outboxId,
      content: requiredString(record.payload, "content"),
      terminal,
      summary: requiredString(record.payload, "summary"),
      replaceCard: record.payload.replace_card === true,
      ...(record.payload.collapsible === true ? { collapsible: true } : {}),
      approval: optionalApproval(record.payload),
    });
    const completed = await this.store.completeCardUpdate(
      leaseIdentity(record),
      target,
      target.runId,
      terminal,
      this.now().toISOString()
    );
    if (!completed) throw new Error("feishu_card_update_persist_failed");
  }
}

interface LifecycleServer {
  listening?: boolean;
  once(event: "listening" | "close", listener: () => void): unknown;
}

interface LifecycleWorker {
  start(): void;
  stop(): void;
}

export function attachFeishuOutboxLifecycle(
  server: LifecycleServer,
  worker: LifecycleWorker
): void {
  const start = () => worker.start();
  if (server.listening) start();
  else server.once("listening", start);
  server.once("close", () => worker.stop());
}
