import { createHash } from "node:crypto";
import type { PublicCopilotEvent } from "../../../shared/contracts.js";
import {
  sanitizeOperationTracePayload,
} from "../../operation-records/sanitize-operation-trace.js";
import { formatToolLabel } from "../../operation-records/agent-tool-labels.js";
import type {
  FeishuConversationKey,
  FeishuOutboxRecord,
  FeishuStore,
} from "../../stores/feishu-store.js";

interface CardToolSummary {
  id: string;
  name: string;
  summary: Record<string, unknown>;
}

interface CardCompactionSummary {
  status: "started" | "completed" | "failed";
  input_chars?: number;
  output_chars?: number;
}

interface CardSnapshot {
  answer: string;
  rawAnswer: string;
  tools: CardToolSummary[];
  status: string;
  terminal: boolean;
  collapsible: boolean;
  compaction?: CardCompactionSummary | null;
  approval?: {
    approval_id: string;
    risk: "low" | "medium" | "high";
    description: string;
  } | null;
}

interface SettledApproval {
  approval_id: string;
  risk: "low" | "medium" | "high";
  description: string;
  status: "approved" | "rejected";
}

interface RecoverPendingApprovalInput {
  sessionId: string;
  runId: string;
  approval: NonNullable<CardSnapshot["approval"]>;
  timestamp: string;
}

interface PendingCardProjection {
  key: FeishuConversationKey;
  sessionId: string;
  runId: string;
  snapshot: CardSnapshot;
  eventSequence: number;
  persistedSequence: number;
  timestamp: string;
  timer?: ReturnType<typeof setTimeout>;
  replaceCard?: boolean;
  rotateCard?: boolean;
  settledApproval?: SettledApproval;
}

const RELEVANT_EVENTS = new Set([
  "run.status",
  "chat.message.delta",
  "chat.message.completed",
  "chat.trace",
  "approval.requested",
  "approval.resolved",
  "compaction.started",
  "compaction.completed",
  "compaction.failed",
]);
const TERMINAL_STATUSES = new Set(["done", "error", "cancelled", "failed"]);
const CARD_CONTENT_LIMIT = 28_000;
const DIAGNOSTIC_COLLAPSIBLE_THRESHOLD = 500;
const ROUTE_CACHE_LIMIT = 10_000;
const SUGGESTED_ACTIONS_OPEN_TAG = "<RB_SUGGESTED_ACTIONS>";
const SUGGESTED_ACTIONS_BLOCK_RE =
  /<RB_SUGGESTED_ACTIONS>[\s\S]*?<\/RB_SUGGESTED_ACTIONS>/gi;

export interface FeishuCardProjectorOptions {
  store: FeishuStore;
  cardUpdateIntervalMs: number;
  deferNonTerminal?: boolean;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

interface FeishuEventProjector {
  project(event: PublicCopilotEvent): Promise<void>;
}

export async function projectFeishuEventSafely(
  projector: FeishuEventProjector | undefined,
  event: PublicCopilotEvent,
  onError: () => void = () => console.warn("[feishu] card event projection failed")
): Promise<void> {
  if (!projector) return;
  try {
    await projector.project(event);
  } catch {
    onError();
  }
}

function asSnapshot(payload: Record<string, unknown> | undefined): CardSnapshot {
  const approval =
    payload?.approval &&
    typeof payload.approval === "object" &&
    !Array.isArray(payload.approval)
      ? (payload.approval as Record<string, unknown>)
      : null;
  const compaction =
    payload?.compaction &&
    typeof payload.compaction === "object" &&
    !Array.isArray(payload.compaction)
      ? (payload.compaction as Record<string, unknown>)
      : null;
  const legacyAnswer = typeof payload?.answer === "string" ? payload.answer : "";
  const rawAnswer =
    typeof payload?.rawAnswer === "string" ? payload.rawAnswer : legacyAnswer;
  return {
    answer: sanitizeFeishuAssistantContent(rawAnswer),
    rawAnswer,
    tools: Array.isArray(payload?.tools)
      ? payload.tools.flatMap((item, index) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return [];
          const record = item as Record<string, unknown>;
          if (
            typeof record.name !== "string" ||
            !record.name ||
            !record.summary ||
            typeof record.summary !== "object" ||
            Array.isArray(record.summary)
          ) {
            return [];
          }
          return [{
            id:
              typeof record.id === "string" && record.id
                ? record.id
                : `legacy:${index}:${record.name}`,
            name: record.name,
            summary: record.summary as Record<string, unknown>,
          }];
        })
      : [],
    status: typeof payload?.status === "string" ? payload.status : "thinking",
    terminal: payload?.terminal === true,
    collapsible: payload?.collapsible === true,
    ...(compaction &&
    ["started", "completed", "failed"].includes(String(compaction.status))
      ? {
          compaction: {
            status: compaction.status as CardCompactionSummary["status"],
            ...(typeof compaction.input_chars === "number"
              ? { input_chars: compaction.input_chars }
              : {}),
            ...(typeof compaction.output_chars === "number"
              ? { output_chars: compaction.output_chars }
              : {}),
          },
        }
      : {}),
    ...(approval &&
    typeof approval.approval_id === "string" &&
    ["low", "medium", "high"].includes(String(approval.risk))
      ? {
          approval: {
            approval_id: approval.approval_id,
            risk: approval.risk as "low" | "medium" | "high",
            description:
              typeof approval.description === "string"
                ? approval.description
                : "待审批操作",
          },
        }
      : {}),
  };
}

function sanitizeFeishuAssistantContent(content: string): string {
  let visible = String(content || "").replace(SUGGESTED_ACTIONS_BLOCK_RE, "");
  const upper = visible.toUpperCase();
  const unclosedBlockIndex = upper.lastIndexOf(SUGGESTED_ACTIONS_OPEN_TAG);
  if (unclosedBlockIndex >= 0) {
    visible = visible.slice(0, unclosedBlockIndex);
  } else {
    const possibleTagIndex = upper.lastIndexOf("<");
    if (
      possibleTagIndex >= 0 &&
      SUGGESTED_ACTIONS_OPEN_TAG.startsWith(upper.slice(possibleTagIndex))
    ) {
      visible = visible.slice(0, possibleTagIndex);
    }
  }
  return visible.trimEnd();
}

function toolSummary(
  data: Record<string, unknown>,
  eventSequence: number
): CardToolSummary | null {
  if (typeof data.tool_name !== "string" || !data.tool_name) return null;
  const hasOutput = Object.prototype.hasOwnProperty.call(data, "output");
  const output = data.output;
  const isError = Boolean(
    output &&
      typeof output === "object" &&
      !Array.isArray(output) &&
      ((output as Record<string, unknown>).isError ||
        (output as Record<string, unknown>).error)
  );
  const structural = sanitizeOperationTracePayload({
    status: hasOutput ? (isError ? "error" : "success") : "running",
    ...(hasOutput
      ? {
          result_type: Array.isArray(output)
            ? "list"
            : output === null
              ? "empty"
              : typeof output,
          ...(Array.isArray(output) ? { item_count: output.length } : {}),
        }
      : {}),
  }) as Record<string, unknown>;
  const id =
    (typeof data.trace_id === "string" && data.trace_id) ||
    (typeof data.tool_call_id === "string" && data.tool_call_id) ||
    `event:${eventSequence}`;
  return { id, name: data.tool_name, summary: structural };
}

function upsertToolSummary(
  tools: CardToolSummary[],
  next: CardToolSummary
): CardToolSummary[] {
  const existingIndex = tools.findIndex((tool) => tool.id === next.id);
  if (existingIndex === -1) return [...tools, next].slice(-20);
  const updated = [...tools];
  updated[existingIndex] = next;
  return updated.slice(-20);
}

function renderCard(snapshot: CardSnapshot): string {
  const status = snapshot.terminal
    ? snapshot.status === "done"
      ? "已完成"
      : snapshot.status === "cancelled"
        ? "已取消"
        : "执行失败"
    : snapshot.status === "compacting"
      ? "正在压缩会话上下文"
      : snapshot.status === "compaction_completed"
        ? "会话上下文压缩完成"
        : snapshot.status === "compaction_failed"
          ? "会话上下文压缩失败"
          : snapshot.status === "waiting_approval"
            ? "等待审批"
            : "正在处理";
  const compaction = snapshot.compaction
    ? `\n\n> 🧠 ${
        snapshot.compaction.status === "started"
          ? "正在压缩会话上下文，请稍候。"
          : snapshot.compaction.status === "completed"
            ? "会话上下文压缩完成，后续对话将继续保留关键信息。"
            : "会话上下文压缩失败，已保留原始上下文，不影响本次回答。"
      }`
    : "";
  const tools = snapshot.tools.length
    ? `\n\n**🔧 工具调用**\n${snapshot.tools
        .map((tool) => `- ${formatToolLabel(tool.name)}`)
        .join("\n")}`
    : "";
  const emptyAnswer = !snapshot.terminal
    ? "正在思考..."
    : snapshot.status === "error" || snapshot.status === "failed"
      ? "本次执行失败，请稍后重试；如持续失败，请联系管理员查看操作记录。"
      : snapshot.status === "cancelled"
        ? "本次执行已取消。"
        : "本次执行已完成，但未生成文本回复。";
  const answer =
    snapshot.approval?.description ||
    snapshot.answer ||
    emptyAnswer;
  const content = `**${status}**${compaction}${tools}\n\n${answer}`;
  if (content.length <= CARD_CONTENT_LIMIT) return content;
  const notice = "\n\n> 内容过长，当前卡片保留开头和最新结果。\n\n";
  const headLength = 2_000;
  const tailLength = CARD_CONTENT_LIMIT - headLength - notice.length;
  return `${content.slice(0, headLength)}${notice}${content.slice(-tailLength)}`;
}

function renderSettledApprovalCard(approval: SettledApproval): string {
  const approved = approval.status === "approved";
  const riskLabel = {
    low: "低风险",
    medium: "中风险",
    high: "高风险",
  }[approval.risk];
  return approved
    ? `**审批已通过**\n\n**审批内容**\n${approval.description}\n\n> 风险级别：${riskLabel}\n\n正在继续执行，后续结果将在新消息中更新。`
    : `**已拒绝**\n\n**审批内容**\n${approval.description}\n\n> 风险级别：${riskLabel}\n\n本次操作已取消。`;
}

function outboxId(event: PublicCopilotEvent): string {
  const digest = createHash("sha256")
    .update(`${event.sessionId}:${event.runId}:${event.sequence}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `fc_${digest}`;
}

export function createInitialCardOutbox(input: {
  key: FeishuConversationKey;
  sessionId: string;
  runId: string;
  timestamp: string;
}): FeishuOutboxRecord {
  const snapshot: CardSnapshot = {
    answer: "",
    rawAnswer: "",
    tools: [],
    status: "thinking",
    terminal: false,
    collapsible: false,
  };
  const digest = createHash("sha256")
    .update(`${input.sessionId}:${input.runId}:create`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return {
    outboxId: `fc_${digest}`,
    dedupeKey: `card:${input.sessionId}:${input.runId}:create`,
    operation: "create_card",
    target: { ...input.key, sessionId: input.sessionId, runId: input.runId },
    payload: {
      ...snapshot,
      content: renderCard(snapshot),
      summary: "Rainbond 助手正在处理",
    },
    sequence: 0,
    status: "pending",
    attempts: 0,
    availableAt: input.timestamp,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
  };
}

export class FeishuCardProjector {
  private readonly store: FeishuStore;
  private readonly intervalMs: number;
  private readonly deferNonTerminal: boolean;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly conversationCache = new Map<
    string,
    Awaited<ReturnType<FeishuStore["getConversationBySessionId"]>>
  >();
  private readonly pending = new Map<string, PendingCardProjection>();
  private stopped = false;

  constructor(options: FeishuCardProjectorOptions) {
    this.store = options.store;
    this.intervalMs = options.cardUpdateIntervalMs;
    this.deferNonTerminal = options.deferNonTerminal === true;
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;
  }

  async project(event: PublicCopilotEvent): Promise<void> {
    if (!RELEVANT_EVENTS.has(event.type)) return;
    await this.withLock(event.sessionId, () => this.projectLocked(event));
  }

  async recoverPendingApproval(input: RecoverPendingApprovalInput): Promise<void> {
    await this.withLock(input.sessionId, async () => {
      const conversation = await this.resolveConversation(
        input.sessionId,
        input.runId,
        true
      );
      if (!conversation || conversation.activeRunId !== input.runId) return;
      const latest = await this.store.getLatestCardOutbox(
        input.sessionId,
        input.runId
      );
      const snapshot = asSnapshot(latest?.payload);
      snapshot.status = "waiting_approval";
      snapshot.terminal = false;
      snapshot.approval = input.approval;
      const digest = createHash("sha256")
        .update(
          `${input.sessionId}:${input.runId}:approval-recovery:${input.approval.approval_id}`,
          "utf8"
        )
        .digest("hex")
        .slice(0, 32);
      await this.store.enqueueConversationCardRecovery({
        key: {
          tenantKey: conversation.tenantKey,
          openId: conversation.openId,
          chatId: conversation.chatId,
        },
        sessionId: input.sessionId,
        runId: input.runId,
        expectedEventSequence: conversation.lastEventSequence,
        now: input.timestamp,
        record: {
          outboxId: `fc_${digest}`,
          dedupeKey: `card:${input.sessionId}:${input.runId}:event:recovery:${input.approval.approval_id}`,
          operation: "update_card",
          target: {},
          payload: {
            ...snapshot,
            approval: input.approval,
            replace_card: true,
            rotate_card: false,
            content: renderCard(snapshot),
            summary: "Rainbond 助手等待审批",
          },
          sequence: 0,
          status: "pending",
          attempts: 0,
          availableAt: input.timestamp,
          createdAt: input.timestamp,
          updatedAt: input.timestamp,
        },
      });
    });
  }

  private async projectLocked(event: PublicCopilotEvent): Promise<void> {
    let conversation = await this.resolveConversation(event.sessionId, event.runId);
    if (!conversation) return;
    const status = event.type === "run.status" && typeof event.data.status === "string"
      ? event.data.status
      : undefined;
    if (!conversation.activeRunId && (status === "thinking" || status === "running")) {
      const key = {
        tenantKey: conversation.tenantKey,
        openId: conversation.openId,
        chatId: conversation.chatId,
      };
      const claimed = await this.store.startConversationRun({
        key,
        runId: event.runId,
        initialEventSequence: event.sequence,
        record: createInitialCardOutbox({
          key,
          sessionId: event.sessionId,
          runId: event.runId,
          timestamp: event.timestamp,
        }),
      });
      if (claimed) {
        this.cacheConversation({
          ...conversation,
          activeRunId: event.runId,
          cardId: undefined,
          messageId: undefined,
          cardSequence: 0,
          lastEventSequence: event.sequence,
          updatedAt: event.timestamp,
        }, event.sessionId);
        return;
      }
      conversation = await this.resolveConversation(
        event.sessionId,
        event.runId,
        true
      );
      if (!conversation) return;
    }
    if (conversation.activeRunId !== event.runId) return;
    let state = this.pending.get(event.sessionId);
    if (!state || state.runId !== event.runId) {
      const latest = await this.store.getLatestCardOutbox(
        event.sessionId,
        event.runId
      );
      state = {
        key: {
          tenantKey: conversation.tenantKey,
          openId: conversation.openId,
          chatId: conversation.chatId,
        },
        sessionId: event.sessionId,
        runId: event.runId,
        snapshot: asSnapshot(latest?.payload),
        eventSequence: conversation.lastEventSequence,
        persistedSequence: conversation.lastEventSequence,
        timestamp: event.timestamp,
      };
      this.pending.set(event.sessionId, state);
    }
    if (event.sequence <= state.eventSequence) return;

    const snapshot = state.snapshot;
    const data = event.data as Record<string, unknown>;
    if (event.type === "chat.message.delta" && typeof data.delta === "string") {
      snapshot.rawAnswer += data.delta;
      snapshot.answer = sanitizeFeishuAssistantContent(snapshot.rawAnswer);
    } else if (
      event.type === "chat.message.completed" &&
      typeof data.content === "string"
    ) {
      snapshot.rawAnswer = data.content;
      snapshot.answer = sanitizeFeishuAssistantContent(snapshot.rawAnswer);
    } else if (event.type === "chat.trace") {
      const summary = toolSummary(data, event.sequence);
      if (summary) snapshot.tools = upsertToolSummary(snapshot.tools, summary);
    } else if (
      event.type === "approval.requested" &&
      typeof data.approval_id === "string" &&
      ["low", "medium", "high"].includes(String(data.risk))
    ) {
      snapshot.status = "waiting_approval";
      snapshot.approval = {
        approval_id: data.approval_id,
        risk: data.risk as "low" | "medium" | "high",
        description:
          typeof data.description === "string" ? data.description : "待审批操作",
      };
      state.replaceCard = true;
    } else if (event.type === "approval.resolved") {
      if (snapshot.approval) {
        state.settledApproval = {
          ...snapshot.approval,
          status: data.status === "rejected" ? "rejected" : "approved",
        };
      }
      snapshot.approval = null;
      snapshot.status = data.status === "rejected" ? "cancelled" : "running";
      state.replaceCard = false;
      state.rotateCard = true;
    } else if (event.type === "compaction.started") {
      snapshot.status = "compacting";
      snapshot.compaction = {
        status: "started",
        ...(typeof data.input_chars === "number"
          ? { input_chars: data.input_chars }
          : {}),
      };
    } else if (event.type === "compaction.completed") {
      snapshot.status = "compaction_completed";
      snapshot.compaction = {
        status: "completed",
        ...(typeof data.output_chars === "number"
          ? { output_chars: data.output_chars }
          : {}),
      };
    } else if (event.type === "compaction.failed") {
      snapshot.status = "compaction_failed";
      snapshot.compaction = { status: "failed" };
    } else if (event.type === "run.status" && typeof data.status === "string") {
      snapshot.status = data.status;
      snapshot.terminal = TERMINAL_STATUSES.has(data.status);
    }
    const canSelectDiagnosticLayout =
      event.type === "chat.message.completed" || snapshot.terminal;
    if (
      canSelectDiagnosticLayout &&
      !snapshot.collapsible &&
      snapshot.tools.length > 0 &&
      snapshot.answer.length > DIAGNOSTIC_COLLAPSIBLE_THRESHOLD
    ) {
      snapshot.collapsible = true;
      state.replaceCard = true;
    }
    state.eventSequence = event.sequence;
    state.timestamp = event.timestamp;
    if (
      snapshot.terminal ||
      !this.deferNonTerminal ||
      event.type === "approval.resolved" ||
      event.type.startsWith("compaction.")
    ) {
      await this.flushLocked(event.sessionId);
      return;
    }
    this.scheduleFlush(state);
  }

  async flushPending(sessionId?: string): Promise<void> {
    const sessionIds = sessionId ? [sessionId] : [...this.pending.keys()];
    for (const id of sessionIds) {
      await this.withLock(id, () => this.flushLocked(id));
    }
  }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
    for (const state of this.pending.values()) {
      if (state.timer) this.clearTimeoutFn(state.timer);
      state.timer = undefined;
    }
  }

  private async flushLocked(sessionId: string): Promise<void> {
    const state = this.pending.get(sessionId);
    if (!state || state.eventSequence <= state.persistedSequence) return;
    if (state.timer) {
      this.clearTimeoutFn(state.timer);
      state.timer = undefined;
    }
    const { snapshot } = state;
    const record: FeishuOutboxRecord = {
      outboxId: outboxId({
        tenantId: "",
        sessionId: state.sessionId,
        runId: state.runId,
        sequence: state.eventSequence,
        timestamp: state.timestamp,
        type: "card.snapshot",
        data: {},
      }),
      dedupeKey: `card:${state.sessionId}:${state.runId}:event:${state.eventSequence}`,
      operation: "update_card",
      target: {
        ...state.key,
        sessionId: state.sessionId,
        runId: state.runId,
      },
      payload: {
        ...snapshot,
        approval: snapshot.approval ?? null,
        ...(state.settledApproval
          ? {
              settled_approval: state.settledApproval,
              settled_card_content: renderSettledApprovalCard(
                state.settledApproval
              ),
              settled_card_summary:
                state.settledApproval.status === "approved"
                  ? "Rainbond 助手审批已通过"
                  : "Rainbond 助手审批已拒绝",
            }
          : {}),
        compaction: snapshot.compaction ?? null,
        replace_card: state.replaceCard === true,
        rotate_card: state.rotateCard === true,
        content: renderCard(snapshot),
        summary: snapshot.terminal
          ? snapshot.status === "done"
            ? "Rainbond 助手已完成"
            : "Rainbond 助手执行已结束"
          : snapshot.status === "waiting_approval"
            ? "Rainbond 助手等待审批"
            : snapshot.status === "compacting"
              ? "Rainbond 助手正在压缩会话上下文"
              : snapshot.status === "compaction_completed"
                ? "Rainbond 助手已完成会话上下文压缩"
                : snapshot.status === "compaction_failed"
                  ? "Rainbond 助手会话上下文压缩失败"
                  : "Rainbond 助手正在处理",
      },
      sequence: 0,
      status: "pending",
      attempts: 0,
      availableAt: state.timestamp,
      createdAt: state.timestamp,
      updatedAt: state.timestamp,
    };
    const persisted = await this.store.enqueueConversationCardUpdate({
      key: state.key,
      sessionId: state.sessionId,
      runId: state.runId,
      eventSequence: state.eventSequence,
      terminal: snapshot.terminal,
      intervalMs: this.intervalMs,
      now: state.timestamp,
      record,
    });
    if (persisted === null) {
      const conversation = await this.store.getConversation(state.key);
      if (!conversation || conversation.lastEventSequence < state.eventSequence) {
        throw new Error("feishu_card_projection_not_persisted");
      }
    }
    state.persistedSequence = state.eventSequence;
    state.replaceCard = false;
    state.rotateCard = false;
    state.settledApproval = undefined;
    const cached = this.conversationCache.get(state.sessionId);
    if (cached) {
      this.cacheConversation({
        ...cached,
        lastEventSequence: state.eventSequence,
        updatedAt: state.timestamp,
      }, state.sessionId);
    }
    if (snapshot.terminal) this.pending.delete(state.sessionId);
  }

  private scheduleFlush(state: PendingCardProjection): void {
    if (state.timer || this.stopped) return;
    state.timer = this.setTimeoutFn(() => {
      state.timer = undefined;
      void this.withLock(state.sessionId, () => this.flushLocked(state.sessionId))
        .catch(() => {
          console.warn("[feishu] deferred card projection failed");
          this.scheduleFlush(state);
        });
    }, this.intervalMs);
  }

  private async resolveConversation(
    sessionId: string,
    runId: string,
    force = false
  ) {
    if (!force && this.conversationCache.has(sessionId)) {
      const cached = this.conversationCache.get(sessionId) ?? null;
      if (!cached || cached.activeRunId === runId) return cached;
    }
    const conversation = await this.store.getConversationBySessionId(sessionId);
    this.cacheConversation(conversation, sessionId);
    return conversation;
  }

  private cacheConversation(
    conversation: Awaited<ReturnType<FeishuStore["getConversationBySessionId"]>>,
    sessionId: string
  ): void {
    if (
      !this.conversationCache.has(sessionId) &&
      this.conversationCache.size >= ROUTE_CACHE_LIMIT
    ) {
      const oldest = this.conversationCache.keys().next().value as
        | string
        | undefined;
      if (oldest) this.conversationCache.delete(oldest);
    }
    this.conversationCache.set(sessionId, conversation);
  }

  private async withLock(key: string, work: () => Promise<void>): Promise<void> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    this.locks.set(key, queued);
    await previous;
    try {
      await work();
    } finally {
      release();
      if (this.locks.get(key) === queued) this.locks.delete(key);
    }
  }
}
