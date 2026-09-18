/**
 * Context compaction — post-turn design.
 *
 * Compaction runs at the END of each turn, inside persistPriorTurnWithLock,
 * AFTER the LLM has already streamed its response to the user and BEFORE the
 * session is written to the DB.  This eliminates the race condition that
 * existed in the old pre-turn design:
 *
 *   Old design:
 *     maybeCompact() called BEFORE the LLM.
 *       async path → fires a background LLM call that races with the main
 *                    turn's session write and almost always loses the
 *                    optimistic lock → compaction never persists.
 *       sync_forced → blocks the entire turn including the LLM call;
 *                    user sees a frozen UI for minutes.
 *
 *   New design:
 *     [LLM runs, user sees streaming response immediately]
 *     persistPriorTurnWithLock() calls compactIfNeeded() synchronously:
 *       → we own the write; no race condition.
 *       → compaction.completed is emitted only after the session write.
 *       → next turn starts with already-compressed history.
 *
 * Pipeline (per-turn, inside persistPriorTurnWithLock):
 *   1. Estimated message pressure below 120K tokens → skip.
 *   2. Select a token-budgeted, tool-balanced [early, recent] region.
 *   3. Publish compaction.started and call the LLM with 3-layer
 *      processing (parser → validator → 1 retry at temp=0).
 *   4. Accept only a replacement that is measurably smaller.
 *      On failure: publish compaction.failed, return original messages.
 *   5. Caller writes messages to DB and then reports persisted completion.
 */

import type {
  ChatCompletionResponse,
  ChatMessage,
  ToolDefinition,
} from "../../llm/types.js";
import { computeMessageChars } from "../stores/session-store.js";
import type { PersistedEventPublisher } from "../events/persisted-event-publisher.js";

// ─── public types ────────────────────────────────────────────────────

export interface CompactionConfig {
  triggerTokens: number;
  retainTokens: number;
  minSavedTokens: number;
  minSavingsRatio: number;
  llmTemperature: number;      // default 0.3
  llmRetryTemperature: number; // default 0
  llmMaxTokens: number;        // default 4_000
}

export const EFFECTIVE_CONTEXT_LIMIT_TOKENS = 256_000;
export const COMPACTION_TRIGGER_TOKENS = 120_000;
export const COMPACTION_RETAIN_TOKENS = 32_000;
export const MIN_COMPACTION_SAVED_TOKENS = 4_000;
export const MIN_COMPACTION_SAVINGS_RATIO = 0.05;

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  triggerTokens: COMPACTION_TRIGGER_TOKENS,
  retainTokens: COMPACTION_RETAIN_TOKENS,
  minSavedTokens: MIN_COMPACTION_SAVED_TOKENS,
  minSavingsRatio: MIN_COMPACTION_SAVINGS_RATIO,
  llmTemperature: 0.3,
  llmRetryTemperature: 0,
  llmMaxTokens: 4_000,
};

export interface CompactionLlmClient {
  chat: (
    messages: ChatMessage[],
    tools?: ToolDefinition[],
    options?: {
      signal?: AbortSignal;
      temperature?: number;
      maxTokens?: number;
    }
  ) => Promise<ChatCompletionResponse>;
}

/** Result returned by CompactionService.compactIfNeeded. */
export type CompactionStatus = "compacted" | "skipped" | "failed";

export interface CompactionMetrics {
  inputChars: number;
  outputChars: number;
  inputTokenEstimate: number;
  outputTokenEstimate: number;
  shadowedMessageCount: number;
  retainedMessageCount: number;
  retainedUserTurns: number;
  llmCalls: number;
  durationMs: number;
}

export interface CompactionOutcome {
  messages: ChatMessage[];
  status: CompactionStatus;
  didCompact: boolean;
  rawMessages: ChatMessage[];
  reason?: string;
  metrics: CompactionMetrics;
}

export interface CompactionContext {
  sessionId: string;
  tenantId: string;
  enterpriseId?: string;
  sourceSystem?: string;
}

export interface CompactionService {
  /**
   * Called at turn-end with the complete messages ready to persist.
   * Returns (possibly compacted) messages.  Always synchronous — no
   * background work, no race conditions.
   */
  compactIfNeeded(
    messages: ChatMessage[],
    context: CompactionContext
  ): Promise<CompactionOutcome>;
  /** Publish completion only after the candidate messages are durable. */
  reportPersisted?(
    outcome: CompactionOutcome,
    context: CompactionContext
  ): Promise<void>;
  /** Close a started compaction when its candidate cannot be persisted. */
  reportPersistenceFailed?(
    outcome: CompactionOutcome,
    context: CompactionContext,
    reason: string
  ): Promise<void>;
}

export function resolveCompactionConfig(
  overrides: Partial<CompactionConfig> = {}
): CompactionConfig {
  return {
    ...DEFAULT_COMPACTION_CONFIG,
    ...overrides,
  };
}

// A stable identity keeps the checkpoint separate from the base system prompt,
// which is rebuilt whenever session context or active skills change.
export const COMPACTION_SUMMARY_PREFIX =
  "[RainAgent conversation summary v1]";

export function isCompactionSummaryMessage(message: ChatMessage): boolean {
  return (
    message.role === "system" &&
    typeof message.content === "string" &&
    message.content.startsWith(COMPACTION_SUMMARY_PREFIX)
  );
}

function estimateTextTokens(value: string | null | undefined): number {
  if (!value) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const char of value) {
    if (char.codePointAt(0)! <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4) + Math.ceil(nonAscii / 1.5);
}

/** Conservative heuristic used for retention and shrink comparisons. */
export function estimateCompactionTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += 8;
    total += estimateTextTokens(message.content);
    total += estimateTextTokens(message.reasoning_content);
    for (const call of message.tool_calls ?? []) {
      total += 4;
      total += estimateTextTokens(call.function?.name);
      total += estimateTextTokens(call.function?.arguments);
    }
  }
  return total;
}

/** Verify that every tool result and every assistant tool call are paired. */
export function isToolPairingBalanced(messages: ChatMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) {
        if (!call.id || pending.has(call.id)) return false;
        pending.add(call.id);
      }
      continue;
    }
    if (message.role === "tool") {
      const id = message.tool_call_id;
      if (!id || !pending.delete(id)) return false;
    }
  }
  return pending.size === 0;
}

export interface CompactionSelection {
  fixedSystem: ChatMessage[];
  early: ChatMessage[];
  recent: ChatMessage[];
  inputTokenEstimate: number;
  earlyTokenEstimate: number;
  recentTokenEstimate: number;
  retainedUserTurns: number;
}

/** Select a head region while retaining a token-budgeted recent turn tail. */
export function selectCompactionRegion(
  messages: ChatMessage[],
  options: { retainTokens: number }
): CompactionSelection | null {
  if (messages.length === 0) return null;

  let leadingSystemEnd = 0;
  while (
    leadingSystemEnd < messages.length &&
    messages[leadingSystemEnd].role === "system"
  ) {
    leadingSystemEnd += 1;
  }
  const leading = messages.slice(0, leadingSystemEnd);
  const fixedSystem = leading.filter(
    (message) => !isCompactionSummaryMessage(message)
  );
  const previousSummaries = leading.filter(isCompactionSummaryMessage);
  const body = [...previousSummaries, ...messages.slice(leadingSystemEnd)];
  const userStarts: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    if (body[index].role === "user") userStarts.push(index);
  }
  if (userStarts.length <= 1) return null;

  let keepStart = userStarts[userStarts.length - 1];
  let retainedUserTurns = 1;
  let retainedTokens = estimateCompactionTokens(body.slice(keepStart));
  for (
    let turn = userStarts.length - 2;
    turn >= 0;
    turn -= 1
  ) {
    const candidateStart = userStarts[turn];
    const candidateTokens = estimateCompactionTokens(
      body.slice(candidateStart, keepStart)
    );
    if (retainedTokens + candidateTokens > options.retainTokens) break;
    keepStart = candidateStart;
    retainedTokens += candidateTokens;
    retainedUserTurns += 1;
  }

  const early = body.slice(0, keepStart);
  const recent = body.slice(keepStart);
  if (early.length === 0) return null;
  // Rephrasing a previous checkpoint alone cannot recover new information and
  // caused one low-value summary call after every turn in the 7071 trace.
  if (!early.some((message) => message.role === "user")) return null;
  if (!isToolPairingBalanced(early) || !isToolPairingBalanced(recent)) {
    return null;
  }
  return {
    fixedSystem,
    early,
    recent,
    inputTokenEstimate: estimateCompactionTokens(messages),
    earlyTokenEstimate: estimateCompactionTokens(early),
    recentTokenEstimate: retainedTokens,
    retainedUserTurns,
  };
}

// ─── three-layer processing ──────────────────────────────────────────

/**
 * Layer 1: permissive parser. Strips markdown fences and chat-model
 * pre/post-amble, then JSON.parses. Falls back to wrapping the entire
 * raw text as a single system message so this layer never rejects.
 */
export function parseCompactionOutput(raw: string): ChatMessage[] | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text) return [{ role: "system", content: "" }];

  const fenceMatch = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenceMatch) text = fenceMatch[1].trim();

  const startCandidates = ["[", "{"]
    .map((c) => text.indexOf(c))
    .filter((i) => i >= 0);
  const endCandidates = ["]", "}"]
    .map((c) => text.lastIndexOf(c))
    .filter((i) => i >= 0);
  if (startCandidates.length > 0 && endCandidates.length > 0) {
    const start = Math.min(...startCandidates);
    const end = Math.max(...endCandidates);
    if (end > start) text = text.slice(start, end + 1);
  }

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed as ChatMessage[];
    if (parsed && typeof parsed === "object") {
      return [parsed as ChatMessage];
    }
    return [{ role: "system", content: raw }];
  } catch {
    return [{ role: "system", content: raw }];
  }
}

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Layer 2: semantic validator. Enforces structural shape (single
 * system message) and sanity bounds.
 */
export function validateCompaction(
  raw: ChatMessage[],
  parsed: ChatMessage[] | null
): ValidationResult {
  if (!parsed || !Array.isArray(parsed)) {
    return { valid: false, reason: "parser_returned_null" };
  }
  if (parsed.length !== 1) {
    return { valid: false, reason: "must_be_single_system_message" };
  }
  const only = parsed[0];
  if (!only || only.role !== "system") {
    return { valid: false, reason: "must_be_single_system_message" };
  }
  if (
    (Array.isArray(only.tool_calls) && only.tool_calls.length > 0) ||
    only.tool_call_id ||
    only.name ||
    only.reasoning_content
  ) {
    return { valid: false, reason: "summary_contains_non_text_fields" };
  }
  const content = typeof only.content === "string" ? only.content : "";
  if (!content.startsWith(COMPACTION_SUMMARY_PREFIX)) {
    return { valid: false, reason: "missing_summary_prefix" };
  }
  if (content.length > 12_000) {
    return { valid: false, reason: "exceeds_length_budget" };
  }
  if (raw.length >= 10 && content.length < 200) {
    return { valid: false, reason: "suspiciously_short" };
  }
  return { valid: true };
}

// ─── prompt + LLM call ───────────────────────────────────────────────

const COMPACTION_PROMPT_BASE = `你正在压缩 RainAgent 的对话历史，目的是减少 token 占用同时保留信息。

输入是一段对话历史，包含：
- user 消息（用户提问）
- assistant 消息（AI 回复，可能带 tool_calls）
- tool 消息（工具返回结果）

输出要求（严格遵守，否则会被丢弃重试）：
1. 必须是合法 JSON 数组
2. 数组只包含 1 项，role="system"，content 是压缩后的摘要文本
3. 不要任何前后缀文字（如"以下是压缩结果："）
4. 不要用 markdown code fence 包裹

摘要内容必须保留：
- 用户目标和后续修正
- 已确认的作用域、资源 ID、参数和用户偏好
- 已执行操作及结果，特别是已经执行的写操作
- 失败、错误、未完成事项、缺失证据和下一步
- 状态事实的观察时间；区分用户要求、工具事实和助手推断

content 必须以 ${COMPACTION_SUMMARY_PREFIX} 开头，并使用以下章节：
## 用户目标与变化
## 已确认的作用域与资源
## 用户决定、参数与偏好
## 已完成操作及结果
## 失败、错误与处理
## 当前状态与证据时间
## 未完成事项和缺失证据
## 下一步

不要保留：寒暄、确认词、推理过程、工具调用的完整 JSON 参数

长度目标：≤ 12000 字符

不允许：
- 编造任何用户没说过的需求或事实
- 保留未配对的 tool_call
- 输出非 JSON 内容`;

const STRICT_RETRY_HINT =
  "\n\n[系统注意] 上次输出格式不正确，请直接给出 JSON 数组，不要任何包装、前后缀、markdown。";

export type CompactionResult =
  | { ok: true; compacted: ChatMessage[]; reason?: string }
  | { ok: false; reason: string };

export async function performCompaction(
  rawMsgs: ChatMessage[],
  config: CompactionConfig,
  llmClient: CompactionLlmClient,
  options?: { signal?: AbortSignal }
): Promise<CompactionResult> {
  const selection = selectCompactionRegion(rawMsgs, {
    retainTokens: config.retainTokens,
  });
  if (!selection) return { ok: false, reason: "nothing_to_compact" };
  const { fixedSystem, early, recent } = selection;

  const dialogueDump = JSON.stringify(early);

  const callOnce = async (
    promptSuffix: string,
    temperature: number
  ): Promise<ChatCompletionResponse> => {
    const messages: ChatMessage[] = [
      { role: "system", content: COMPACTION_PROMPT_BASE + promptSuffix },
      {
        role: "user",
        content: `请压缩下列对话历史（JSON 数组）：\n${dialogueDump}`,
      },
    ];
    return llmClient.chat(messages, undefined, {
      signal: options?.signal,
      temperature,
      maxTokens: config.llmMaxTokens,
    });
  };

  const validateResponse = (
    response: ChatCompletionResponse
  ): { parsed: ChatMessage[] | null; validation: ValidationResult } => {
    if (response.finish_reason !== "stop") {
      return {
        parsed: null,
        validation: {
          valid: false,
          reason: `finish_reason:${response.finish_reason}`,
        },
      };
    }
    const parsed = parseCompactionOutput(response.content ?? "");
    return { parsed, validation: validateCompaction(early, parsed) };
  };

  const buildCompacted = (summary: ChatMessage): CompactionResult => {
    const compacted = [...fixedSystem, summary, ...recent];
    const summaryTokens = estimateCompactionTokens([summary]);
    const outputTokens = estimateCompactionTokens(compacted);
    const savedTokens = selection.inputTokenEstimate - outputTokens;
    const savingsRatio = savedTokens / selection.inputTokenEstimate;
    if (
      summaryTokens >= selection.earlyTokenEstimate ||
      savedTokens < config.minSavedTokens ||
      savingsRatio < config.minSavingsRatio ||
      computeMessageChars(compacted) >= computeMessageChars(rawMsgs) ||
      !isToolPairingBalanced(compacted)
    ) return { ok: false, reason: "insufficient_savings" };
    return { ok: true, compacted };
  };

  try {
    const first = validateResponse(
      await callOnce("", config.llmTemperature)
    );
    if (first.validation.valid && first.parsed) {
      return buildCompacted(first.parsed[0]);
    }

    if (first.validation.reason?.startsWith("finish_reason:")) {
      return { ok: false, reason: first.validation.reason };
    }

    const second = validateResponse(
      await callOnce(STRICT_RETRY_HINT, config.llmRetryTemperature)
    );
    if (second.validation.valid && second.parsed) {
      const compacted = buildCompacted(second.parsed[0]);
      return compacted.ok
        ? { ...compacted, reason: "recovered_on_retry" }
        : compacted;
    }

    return {
      ok: false,
      reason: `validation_failed_after_retry:${second.validation.reason ?? "unknown"}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `llm_threw:${msg}` };
  }
}

// ─── service ─────────────────────────────────────────────────────────

export interface CompactionServiceDeps {
  config?: Partial<CompactionConfig>;
  llmClient?: CompactionLlmClient;
  resolveLlmClient?: (
    context: CompactionContext
  ) => Promise<CompactionLlmClient | null>;
  publishTrace?: (event: {
    sessionId: string;
    tenantId: string;
    type: string;
    data: Record<string, unknown>;
  }) => Promise<void> | void;
  logger?: { error?: (msg: string, ...rest: unknown[]) => void };
}

export class DefaultCompactionService implements CompactionService {
  readonly config: CompactionConfig;

  constructor(private readonly deps: CompactionServiceDeps) {
    this.config = resolveCompactionConfig(deps.config ?? {});
  }

  async compactIfNeeded(
    messages: ChatMessage[],
    context: CompactionContext
  ): Promise<CompactionOutcome> {
    const startedAt = Date.now();
    const chars = computeMessageChars(messages);
    const inputTokenEstimate = estimateCompactionTokens(messages);
    const emptyMetrics = (): CompactionMetrics => ({
      inputChars: chars,
      outputChars: chars,
      inputTokenEstimate,
      outputTokenEstimate: inputTokenEstimate,
      shadowedMessageCount: 0,
      retainedMessageCount: messages.length,
      retainedUserTurns: 0,
      llmCalls: 0,
      durationMs: Date.now() - startedAt,
    });
    if (inputTokenEstimate < this.config.triggerTokens) {
      return {
        status: "skipped",
        reason: "below_trigger",
        messages,
        didCompact: false,
        rawMessages: messages,
        metrics: emptyMetrics(),
      };
    }

    const selection = selectCompactionRegion(messages, {
      retainTokens: this.config.retainTokens,
    });
    if (!selection) {
      return {
        status: "skipped",
        reason: "nothing_to_compact",
        messages,
        didCompact: false,
        rawMessages: messages,
        metrics: emptyMetrics(),
      };
    }

    await this.publish(context, "compaction.started", {
      input_chars: chars,
      input_token_estimate: inputTokenEstimate,
      shadowed_message_count: selection.early.length,
      retained_message_count: selection.recent.length,
      retained_user_turns: selection.retainedUserTurns,
    });

    let llmClient = this.deps.llmClient ?? null;
    if (this.deps.resolveLlmClient) {
      try {
        llmClient = await this.deps.resolveLlmClient(context);
      } catch {
        llmClient = null;
      }
    }
    if (!llmClient) {
      const reason = "llm_config_unavailable";
      this.deps.logger?.error?.("compaction failed", reason);
      await this.publish(context, "compaction.failed", { reason });
      return {
        status: "failed",
        reason,
        messages,
        didCompact: false,
        rawMessages: messages,
        metrics: { ...emptyMetrics(), durationMs: Date.now() - startedAt },
      };
    }

    let llmCalls = 0;
    const countingClient: CompactionLlmClient = {
      chat: (...args) => {
        llmCalls += 1;
        return llmClient.chat(...args);
      },
    };
    const result = await performCompaction(
      messages,
      this.config,
      countingClient
    );

    if (!result.ok) {
      this.deps.logger?.error?.("compaction failed", result.reason);
      await this.publish(context, "compaction.failed", {
        reason: result.reason,
        input_chars: chars,
        input_token_estimate: inputTokenEstimate,
        llm_calls: llmCalls,
        duration_ms: Date.now() - startedAt,
      });
      return {
        status:
          result.reason === "insufficient_savings" ? "skipped" : "failed",
        reason: result.reason,
        messages,
        didCompact: false,
        rawMessages: messages,
        metrics: {
          ...emptyMetrics(),
          shadowedMessageCount: selection.early.length,
          retainedMessageCount: selection.recent.length,
          retainedUserTurns: selection.retainedUserTurns,
          llmCalls,
          durationMs: Date.now() - startedAt,
        },
      };
    }

    const outputChars = computeMessageChars(result.compacted);
    const outputTokenEstimate = estimateCompactionTokens(result.compacted);

    return {
      status: "compacted",
      messages: result.compacted,
      didCompact: true,
      rawMessages: messages,
      reason: result.reason,
      metrics: {
        inputChars: chars,
        outputChars,
        inputTokenEstimate,
        outputTokenEstimate,
        shadowedMessageCount: selection.early.length,
        retainedMessageCount: selection.recent.length,
        retainedUserTurns: selection.retainedUserTurns,
        llmCalls,
        durationMs: Date.now() - startedAt,
      },
    };
  }

  async reportPersisted(
    outcome: CompactionOutcome,
    context: CompactionContext
  ): Promise<void> {
    if (outcome.status !== "compacted") return;
    const metrics = outcome.metrics;
    await this.publish(context, "compaction.completed", {
      input_chars: metrics.inputChars,
      output_chars: metrics.outputChars,
      input_token_estimate: metrics.inputTokenEstimate,
      output_token_estimate: metrics.outputTokenEstimate,
      saved_chars: metrics.inputChars - metrics.outputChars,
      saved_token_estimate:
        metrics.inputTokenEstimate - metrics.outputTokenEstimate,
      llm_calls: metrics.llmCalls,
      duration_ms: metrics.durationMs,
      persisted: true,
    });
  }

  async reportPersistenceFailed(
    outcome: CompactionOutcome,
    context: CompactionContext,
    reason: string
  ): Promise<void> {
    if (outcome.status !== "compacted") return;
    await this.publish(context, "compaction.failed", {
      reason,
      input_chars: outcome.metrics.inputChars,
      input_token_estimate: outcome.metrics.inputTokenEstimate,
      llm_calls: outcome.metrics.llmCalls,
      duration_ms: outcome.metrics.durationMs,
    });
  }

  private async publish(
    context: CompactionContext,
    type: string,
    data: Record<string, unknown>
  ): Promise<void> {
    if (!this.deps.publishTrace) return;
    try {
      await this.deps.publishTrace({
        sessionId: context.sessionId,
        tenantId: context.tenantId,
        type,
        data,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.deps.logger?.error?.("compaction trace publish failed", msg);
    }
  }
}

// ─── trace publisher adapter ─────────────────────────────────────────

/**
 * Bridges compaction trace events into the SSE stream.
 * Frontend filters on `type.startsWith('compaction.')`.
 *
 * Sequence numbers use a high base (TRACE_SEQUENCE_BASE) so they cannot
 * collide with normal chat/run event sequences.
 */
export const TRACE_SEQUENCE_BASE = 2_000_000_000;

export function createTracePublisher(
  publisher: PersistedEventPublisher,
  resolveRunId: (sessionId: string, tenantId: string) => Promise<string | null>,
  allocateSequence?: (runId: string, tenantId: string) => Promise<number>
): CompactionServiceDeps["publishTrace"] {
  const counters = new Map<string, number>();
  const allocate = (tenantId: string, runId: string): number => {
    const key = `${tenantId}:${runId}`;
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    return TRACE_SEQUENCE_BASE + next;
  };
  return async (event) => {
    const runId = await resolveRunId(event.sessionId, event.tenantId);
    if (!runId) return;
    const sequence = allocateSequence
      ? await allocateSequence(runId, event.tenantId)
      : allocate(event.tenantId, runId);
    await publisher.publish({
      type: event.type,
      tenantId: event.tenantId,
      sessionId: event.sessionId,
      runId,
      sequence,
      data: event.data,
    });
  };
}
