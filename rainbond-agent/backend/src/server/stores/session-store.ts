import type { ApprovalScope, AuthMode, RiskLevel } from "../../shared/types.js";
import type { ChatMessage } from "../../llm/types.js";
import {
  createApprovalLedger,
  type ApprovalLedgerAction,
  type SerializedApprovalLedger,
} from "../runtime/approval-ledger.js";
import type {
  CompletedMutationTarget,
  PendingRunApproval,
} from "../runtime/run-execution-state.js";
import type { ResolvedExecutionScope } from "../workflows/types.js";

export type SessionRecordStatus = "active" | "archived";
export type SessionChannel = "web" | "feishu";

export interface SessionScope {
  channel: SessionChannel;
  conversationKey: string;
}

export const WEB_SESSION_SCOPE: Readonly<SessionScope> = Object.freeze({
  channel: "web",
  conversationKey: "default",
});

const FEISHU_CONVERSATION_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,191}$/;

export function normalizeSessionScope(
  scope?: Partial<SessionScope>
): SessionScope {
  const channel = scope?.channel ?? WEB_SESSION_SCOPE.channel;
  if (channel === "web") {
    return { ...WEB_SESSION_SCOPE };
  }
  if (channel !== "feishu") {
    throw new Error(`Unsupported session channel: ${String(channel)}`);
  }

  const conversationKey = scope?.conversationKey ?? "";
  if (!FEISHU_CONVERSATION_KEY_PATTERN.test(conversationKey)) {
    throw new Error(
      "Invalid Feishu conversation key: expected 1-191 safe ASCII characters"
    );
  }
  return { channel, conversationKey };
}

export type PendingWorkflowActionKind = "mcp_tool" | "action_skill";

export interface PendingWorkflowAction {
  kind?: PendingWorkflowActionKind;
  toolName: string;
  toolCallId?: string;
  requiresApproval: boolean;
  risk?: RiskLevel;
  scope?: ApprovalScope;
  description?: string;
  arguments: Record<string, unknown>;
  followUpActions?: PendingWorkflowAction[];
}

export interface PendingLlmContinuation {
  iteration: number;
  messages: ChatMessage[];
  completedMutationTargets?: CompletedMutationTarget[];
}

export interface SuggestedWorkflowAction {
  actionId?: string;
  optionKey?: string;
  label?: string;
  description: string;
  recommended?: boolean;
  requiresApproval?: boolean;
  source?: "workflow" | "llm_fallback" | "llm_structured";
  pendingAction: PendingWorkflowAction;
}

export interface PendingWorkflowContinuation {
  workflowId: string;
  selectedWorkflow?: string;
  // Ordered list of skills whose narrative bodies are active in the current
  // session. The router seeds this with `[selectedWorkflow]` on the initial
  // pick, and the LLM appends further skills via `select_skill_*` tool calls
  // when a top-level orchestrator (e.g. rainbond-app-assistant) needs to
  // deep-dive into a specialized skill (bootstrap, troubleshooter, etc).
  // Order is preservation order, which is also the order the narrative
  // sections appear in the system prompt. Same-task answers preserve the list;
  // explicit task/context changes reset it, and every run rechecks permissions.
  activeSkillIds?: string[];
  nextAction?: string;
  summary: string;
  subflowData?: Record<string, unknown>;
  toolCalls?: Array<{ name: string; status: string }>;
  suggestedActions?: SuggestedWorkflowAction[];
}

function sanitizeSuggestedActionToken(value: string): string {
  return value
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function buildSuggestedWorkflowActionId(
  action: SuggestedWorkflowAction,
  index: number
): string {
  const optionToken = sanitizeSuggestedActionToken(action.optionKey || "");
  const toolToken = sanitizeSuggestedActionToken(action.pendingAction.toolName || "");
  const indexToken = String(index + 1);
  if (optionToken && toolToken) {
    return `workflow:${optionToken}:${toolToken}`;
  }
  if (toolToken) {
    return `workflow:${indexToken}:${toolToken}`;
  }
  if (optionToken) {
    return `workflow:${optionToken}`;
  }
  return `workflow:${indexToken}`;
}

export function normalizeSuggestedWorkflowAction(
  action: SuggestedWorkflowAction,
  index: number
): SuggestedWorkflowAction {
  return {
    ...action,
    actionId:
      typeof action.actionId === "string" && action.actionId.trim()
        ? action.actionId.trim()
        : buildSuggestedWorkflowActionId(action, index),
    requiresApproval:
      typeof action.requiresApproval === "boolean"
        ? action.requiresApproval
        : action.pendingAction.requiresApproval,
    source: action.source || "workflow",
  };
}

export function normalizeSuggestedWorkflowActions(
  actions?: SuggestedWorkflowAction[]
): SuggestedWorkflowAction[] | undefined {
  if (!Array.isArray(actions) || actions.length === 0) {
    return undefined;
  }

  return actions.map((action, index) =>
    normalizeSuggestedWorkflowAction(action, index)
  );
}

export interface SessionRecord {
  sessionId: string;
  tenantId: string;
  userId: string;
  channel: SessionChannel;
  conversationKey: string;
  username?: string;
  sourceSystem: string;
  authMode?: AuthMode;
  teamName?: string;
  context?: Record<string, unknown>;
  contextSignature?: string;
  lastVerifiedScopeSignature?: string;
  verifiedScope?: ResolvedExecutionScope;
  approvalLedger?: SerializedApprovalLedger;
  pendingWorkflowAction?: PendingWorkflowAction;
  pendingLlmContinuation?: PendingLlmContinuation;
  pendingWorkflowContinuation?: PendingWorkflowContinuation;
  priorTurnMessages?: ChatMessage[];
  // P0-3 step 3/4: compaction state. Default 'none' / 0 / null. The
  // compaction service rolls a pre-compaction snapshot into
  // priorTurnMessagesRaw before swapping priorTurnMessages with the
  // compressed result. priorTurnChars is a redundant cheap-trigger
  // metric — every writer that touches priorTurnMessages MUST also
  // refresh priorTurnChars via updateSessionMessages() below to keep
  // the invariant.
  priorTurnMessagesRaw?: ChatMessage[] | null;
  priorTurnChars: number;
  priorTurnTokenEstimate?: number | null;
  compactionState: "none" | "compacted";
  compactionCount: number;
  status: SessionRecordStatus;
  latestRunId?: string;
  createdAt: string;
  updatedAt: string;
  // P0-3 step 2: soft-delete tombstone. Once non-null, every session-read
  // path MUST treat the record as not-found. The async hard-delete worker
  // physically removes it later; if the worker crashes the recovery cron
  // sweeps stale `cleared_at < NOW() - 1 HOUR` survivors.
  clearedAt?: string | null;
}

export interface CreateSessionRecordInput {
  sessionId: string;
  tenantId: string;
  userId: string;
  channel?: SessionChannel;
  conversationKey?: string;
  username?: string;
  sourceSystem: string;
  authMode?: AuthMode;
  teamName?: string;
  context?: Record<string, unknown>;
  contextSignature?: string;
  lastVerifiedScopeSignature?: string;
  verifiedScope?: ResolvedExecutionScope;
  approvalLedger?: SerializedApprovalLedger;
  pendingWorkflowAction?: PendingWorkflowAction;
  pendingLlmContinuation?: PendingLlmContinuation;
  pendingWorkflowContinuation?: PendingWorkflowContinuation;
  priorTurnMessages?: ChatMessage[];
  priorTurnMessagesRaw?: ChatMessage[] | null;
  priorTurnChars?: number;
  priorTurnTokenEstimate?: number | null;
  compactionState?: "none" | "compacted";
  compactionCount?: number;
  status?: SessionRecordStatus;
  latestRunId?: string;
  createdAt?: string;
  updatedAt?: string;
  clearedAt?: string | null;
}

export interface ListByUserOptions {
  limit?: number;
  offset?: number;
  channel?: SessionChannel;
  conversationKey?: string;
}

/**
 * P0-3 step 3/4: cheap (non-tokenizing) char-count metric used as the
 * compaction trigger signal. We sum content lengths plus a fixed
 * per-message overhead to approximate role/format framing. Tool-call
 * argument JSON also contributes — those are the heaviest carriers in
 * Rainbond traces.
 */
export function computeMessageChars(messages: ChatMessage[]): number {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  let total = 0;
  for (const msg of messages) {
    total += 8; // per-message framing overhead
    if (typeof msg.content === "string") total += msg.content.length;
    if (typeof msg.reasoning_content === "string") {
      total += msg.reasoning_content.length;
    }
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        total += (tc.function?.name?.length ?? 0) + 16;
        total += tc.function?.arguments?.length ?? 0;
      }
    }
  }
  return total;
}

/**
 * P0-3 step 3/4: invariant gate for `priorTurnMessages` writes.
 *
 * Every place that wants to update a session's priorTurnMessages MUST
 * route through this helper so `priorTurnChars` stays in sync. Bypassing
 * it (writing priorTurnMessages directly) is an audited bug — the
 * compaction trigger reads chars and would silently misfire.
 */
export interface UpdateMessagesOptions {
  priorTurnMessagesRaw?: ChatMessage[] | null;
  priorTurnTokenEstimate?: number | null;
  compactionState?: "none" | "compacted";
  compactionCount?: number;
  // pass-through for adjacent fields callers commonly clear in the same op
  pendingLlmContinuation?: SessionRecord["pendingLlmContinuation"];
  pendingWorkflowAction?: SessionRecord["pendingWorkflowAction"];
}

export function applyMessageUpdate(
  session: SessionRecord,
  messages: ChatMessage[],
  opts?: UpdateMessagesOptions
): SessionRecord {
  const next: SessionRecord = {
    ...session,
    priorTurnMessages: messages,
    priorTurnChars: computeMessageChars(messages),
  };
  if (opts && Object.prototype.hasOwnProperty.call(opts, "priorTurnMessagesRaw")) {
    next.priorTurnMessagesRaw = opts.priorTurnMessagesRaw ?? null;
  }
  if (opts && Object.prototype.hasOwnProperty.call(opts, "priorTurnTokenEstimate")) {
    next.priorTurnTokenEstimate = opts.priorTurnTokenEstimate ?? null;
  }
  if (opts?.compactionState !== undefined) next.compactionState = opts.compactionState;
  if (opts?.compactionCount !== undefined) next.compactionCount = opts.compactionCount;
  if (opts && Object.prototype.hasOwnProperty.call(opts, "pendingLlmContinuation")) {
    next.pendingLlmContinuation = opts.pendingLlmContinuation;
  }
  if (opts && Object.prototype.hasOwnProperty.call(opts, "pendingWorkflowAction")) {
    next.pendingWorkflowAction = opts.pendingWorkflowAction;
  }
  return next;
}

export interface SessionStore {
  create(session: SessionRecord): Promise<void>;
  getById(sessionId: string, tenantId: string): Promise<SessionRecord | null>;
  getByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord | null>;
  update(session: SessionRecord): Promise<void>;
  /**
   * P0-3 step 3/4: optimistic-lock write used by async compaction.
   * Returns true on success (no concurrent write happened between
   * `read` at expectedUpdatedAt and this call), false on conflict.
   * The store sets a fresh updatedAt on successful writes.
   */
  updateWithVersion(
    sessionId: string,
    tenantId: string,
    expectedUpdatedAt: string,
    patch: Partial<SessionRecord>
  ): Promise<boolean>;
  listByUser(
    tenantId: string,
    userId: string,
    options?: ListByUserOptions
  ): Promise<SessionRecord[]>;
  delete(
    sessionId: string,
    tenantId: string,
    userId: string
  ): Promise<boolean>;
  /**
   * P0-3 step 2: soft-delete (tombstone). Sets `clearedAt = now()` so all
   * subsequent reads treat the session as not-found. Idempotent: when the
   * session is already cleared the call is a no-op and returns false.
   */
  markCleared(sessionId: string, tenantId: string): Promise<boolean>;
  /**
   * P0-3 step 2: physically remove a soft-deleted session. Called by the
   * async clear worker (and the recovery cron for survivors). Idempotent.
   */
  hardDelete(sessionId: string, tenantId: string): Promise<boolean>;
  /**
   * P0-3 step 6: scan for sessions whose `clearedAt` is older than the
   * threshold so the recovery cron can finish hard-deletes the controller
   * dropped (e.g. process crashed between mark and worker dispatch).
   */
  findStaleCleared(options: {
    olderThanMs: number;
  }): Promise<SessionRecord[]>;
  /**
   * Targeted lookup of soft-cleared rows that still occupy the
   * `(tenantId, userId)` unique slot. The MySQL `uk_tenant_user` index
   * does NOT filter on `cleared_at`, so a tombstoned row keeps blocking
   * subsequent INSERTs until `hardDelete` runs. `CopilotSessionService.
   * createSession` uses this to reclaim the slot when the async
   * clear-worker has not finished. Returns 0 or 1 rows in practice.
   */
  findClearedByUser(
    tenantId: string,
    userId: string
  ): Promise<SessionRecord[]>;
  findClearedByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord[]>;
  /**
   * Scan for **active** (not yet cleared) sessions whose `updatedAt` is
   * older than the cutoff. Powers the idle-session sweeper so abandoned
   * conversations don't accumulate `copilot_run`/`copilot_event` rows
   * forever.
   */
  findIdle(options: {
    olderThanMs: number;
    limit?: number;
  }): Promise<SessionRecord[]>;
}

export function cloneChatMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({
    ...message,
    ...(message.tool_calls
      ? {
          tool_calls: message.tool_calls.map((toolCall) => ({
            ...toolCall,
            function: {
              ...toolCall.function,
            },
          })),
        }
      : {}),
  }));
}

export function deriveCompletedToolCallIds(messages: ChatMessage[]): string[] {
  return messages
    .filter((message) => message.role === "tool" && !!message.tool_call_id)
    .map((message) => String(message.tool_call_id));
}

function toPendingWorkflowActionFromApprovalLedger(
  action: ApprovalLedgerAction
): PendingWorkflowAction {
  return {
    kind: action.kind,
    toolName: action.toolName,
    toolCallId: action.toolCallId,
    requiresApproval: true,
    risk: action.risk,
    scope: action.scope,
    description: action.description,
    arguments: action.arguments ? { ...action.arguments } : {},
    followUpActions: action.followUpActions?.map((item) =>
      toPendingWorkflowActionFromApprovalLedger(item)
    ),
  };
}

export function toRunPendingApproval(
  action: PendingWorkflowAction
): PendingRunApproval {
  return {
    kind: action.kind,
    toolName: action.toolName,
    toolCallId: action.toolCallId || action.toolName,
    requiresApproval: action.requiresApproval,
    risk: action.risk || "medium",
    scope: action.scope,
    description: action.description,
    arguments: { ...action.arguments },
    followUpActions: action.followUpActions?.map((item) =>
      toRunPendingApproval(item)
    ),
  };
}

export function toPendingWorkflowActionFromRunApproval(
  approval: PendingRunApproval
): PendingWorkflowAction {
  return {
    kind: approval.kind,
    toolName: approval.toolName,
    toolCallId: approval.toolCallId,
    requiresApproval: approval.requiresApproval !== false,
    risk: approval.risk,
    scope: approval.scope,
    description: approval.description,
    arguments: { ...approval.arguments },
    followUpActions: approval.followUpActions?.map((item) =>
      toPendingWorkflowActionFromRunApproval(item)
    ),
  };
}

function derivePendingWorkflowAction(
  approvalLedger?: SerializedApprovalLedger
): PendingWorkflowAction | undefined {
  const firstPendingApproval = createApprovalLedger(approvalLedger).getPending()[0];

  return firstPendingApproval
    ? toPendingWorkflowActionFromApprovalLedger(firstPendingApproval)
    : undefined;
}

export function normalizeSessionRecord(session: SessionRecord): SessionRecord {
  // Fill in defaults for legacy on-disk records that pre-date P0-3 step 3/4.
  // Writers always go through applyMessageUpdate / createSessionRecord so the
  // invariant holds for new writes; this only protects reads of older rows.
  const priorTurnChars =
    typeof session.priorTurnChars === "number"
      ? session.priorTurnChars
      : computeMessageChars(session.priorTurnMessages ?? []);
  const compactionState = session.compactionState ?? "none";
  const compactionCount =
    typeof session.compactionCount === "number" ? session.compactionCount : 0;
  const scope = normalizeSessionScope(session);
  return {
    ...session,
    ...scope,
    priorTurnChars,
    compactionState,
    compactionCount,
    priorTurnMessagesRaw: session.priorTurnMessagesRaw ?? null,
    priorTurnTokenEstimate: session.priorTurnTokenEstimate ?? null,
    pendingWorkflowAction:
      session.pendingWorkflowAction ??
      derivePendingWorkflowAction(session.approvalLedger),
    pendingWorkflowContinuation: session.pendingWorkflowContinuation
      ? {
          ...session.pendingWorkflowContinuation,
          suggestedActions: normalizeSuggestedWorkflowActions(
            session.pendingWorkflowContinuation.suggestedActions
          ),
        }
      : session.pendingWorkflowContinuation,
  };
}

export function createSessionRecord(
  input: CreateSessionRecordInput
): SessionRecord {
  const now = input.createdAt ?? new Date().toISOString();
  const scope = normalizeSessionScope(input);

  const priorTurnMessages = input.priorTurnMessages;
  return normalizeSessionRecord({
    sessionId: input.sessionId,
    tenantId: input.tenantId,
    userId: input.userId,
    ...scope,
    username: input.username,
    sourceSystem: input.sourceSystem,
    authMode: input.authMode,
    teamName: input.teamName,
    context: input.context,
    contextSignature: input.contextSignature,
    lastVerifiedScopeSignature: input.lastVerifiedScopeSignature,
    verifiedScope: input.verifiedScope,
    approvalLedger: input.approvalLedger,
    pendingWorkflowAction: input.pendingWorkflowAction,
    pendingLlmContinuation: input.pendingLlmContinuation,
    pendingWorkflowContinuation: input.pendingWorkflowContinuation,
    priorTurnMessages,
    priorTurnMessagesRaw: input.priorTurnMessagesRaw ?? null,
    priorTurnChars:
      input.priorTurnChars ??
      (priorTurnMessages ? computeMessageChars(priorTurnMessages) : 0),
    priorTurnTokenEstimate: input.priorTurnTokenEstimate ?? null,
    compactionState: input.compactionState ?? "none",
    compactionCount: input.compactionCount ?? 0,
    status: input.status ?? "active",
    latestRunId: input.latestRunId,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    clearedAt: input.clearedAt ?? null,
  });
}

// P0-3 step 2: soft-delete invariant. A cleared session is not visible to
// any read path. Centralizing this here lets every store implementation
// share the gate without combing call sites.
function isCleared(session: SessionRecord): boolean {
  return session.clearedAt != null;
}

/**
 * Domain error thrown when a `SessionStore.create` would violate the
 * channel-scoped singleton invariant. Scope values remain structured
 * properties rather than being interpolated into the error message.
 */
export class SessionUniqueConstraintViolation extends Error {
  public readonly channel: SessionChannel;
  public readonly conversationKey: string;

  constructor(
    public readonly tenantId: string,
    public readonly userId: string,
    scope: SessionScope = WEB_SESSION_SCOPE
  ) {
    super("A session already occupies the requested scope");
    this.name = "SessionUniqueConstraintViolation";
    const normalized = normalizeSessionScope(scope);
    this.channel = normalized.channel;
    this.conversationKey = normalized.conversationKey;
  }
}

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>();

  async create(session: SessionRecord): Promise<void> {
    const normalized = normalizeSessionRecord(session);
    const occupied = Array.from(this.sessions.values()).some(
      (current) =>
        current.tenantId === normalized.tenantId &&
        current.userId === normalized.userId &&
        current.channel === normalized.channel &&
        current.conversationKey === normalized.conversationKey
    );
    if (occupied) {
      throw new SessionUniqueConstraintViolation(
        normalized.tenantId,
        normalized.userId,
        normalized
      );
    }
    this.sessions.set(
      this.key(session.sessionId, session.tenantId),
      normalized
    );
  }

  async getById(
    sessionId: string,
    tenantId: string
  ): Promise<SessionRecord | null> {
    const session = this.sessions.get(this.key(sessionId, tenantId));
    if (!session || isCleared(session)) {
      return null;
    }
    return normalizeSessionRecord(session);
  }

  async getByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord | null> {
    const normalizedScope = normalizeSessionScope(scope);
    const session = Array.from(this.sessions.values()).find(
      (current) =>
        current.tenantId === tenantId &&
        current.userId === userId &&
        current.channel === normalizedScope.channel &&
        current.conversationKey === normalizedScope.conversationKey &&
        !isCleared(current)
    );
    return session ? normalizeSessionRecord(session) : null;
  }

  async update(session: SessionRecord): Promise<void> {
    this.sessions.set(
      this.key(session.sessionId, session.tenantId),
      normalizeSessionRecord(session)
    );
  }

  async updateWithVersion(
    sessionId: string,
    tenantId: string,
    expectedUpdatedAt: string,
    patch: Partial<SessionRecord>
  ): Promise<boolean> {
    const key = this.key(sessionId, tenantId);
    const existing = this.sessions.get(key);
    if (!existing || isCleared(existing)) return false;
    if (existing.updatedAt !== expectedUpdatedAt) return false;
    const merged = normalizeSessionRecord({
      ...existing,
      ...patch,
      sessionId,
      tenantId,
      updatedAt: new Date().toISOString(),
    });
    this.sessions.set(key, merged);
    return true;
  }

  async listByUser(
    tenantId: string,
    userId: string,
    options?: ListByUserOptions
  ): Promise<SessionRecord[]> {
    const limit = Math.min(Math.max(options?.limit ?? 20, 0), 100);
    const offset = options?.offset ?? 0;
    const matched = Array.from(this.sessions.values())
      .filter(
        (session) =>
          session.tenantId === tenantId &&
          session.userId === userId &&
          (options?.channel === undefined ||
            session.channel === options.channel) &&
          (options?.conversationKey === undefined ||
            session.conversationKey === options.conversationKey) &&
          !isCleared(session)
      )
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return matched.slice(offset, offset + limit).map(normalizeSessionRecord);
  }

  async delete(
    sessionId: string,
    tenantId: string,
    userId: string
  ): Promise<boolean> {
    const key = this.key(sessionId, tenantId);
    const existing = this.sessions.get(key);
    if (!existing || existing.userId !== userId) {
      return false;
    }
    this.sessions.delete(key);
    return true;
  }

  async markCleared(sessionId: string, tenantId: string): Promise<boolean> {
    const key = this.key(sessionId, tenantId);
    const existing = this.sessions.get(key);
    if (!existing || isCleared(existing)) {
      return false;
    }
    const now = new Date().toISOString();
    this.sessions.set(key, {
      ...existing,
      clearedAt: now,
      updatedAt: now,
    });
    return true;
  }

  async hardDelete(sessionId: string, tenantId: string): Promise<boolean> {
    const key = this.key(sessionId, tenantId);
    if (!this.sessions.has(key)) return false;
    this.sessions.delete(key);
    return true;
  }

  async findStaleCleared(options: {
    olderThanMs: number;
  }): Promise<SessionRecord[]> {
    const cutoff = Date.now() - options.olderThanMs;
    return Array.from(this.sessions.values()).filter((session) => {
      if (!session.clearedAt) return false;
      return new Date(session.clearedAt).getTime() <= cutoff;
    });
  }

  async findClearedByUser(
    tenantId: string,
    userId: string
  ): Promise<SessionRecord[]> {
    return Array.from(this.sessions.values())
      .filter(
        (session) =>
          session.tenantId === tenantId &&
          session.userId === userId &&
          isCleared(session)
      )
      .map(normalizeSessionRecord);
  }

  async findClearedByUserScope(
    tenantId: string,
    userId: string,
    scope: SessionScope
  ): Promise<SessionRecord[]> {
    const normalizedScope = normalizeSessionScope(scope);
    return Array.from(this.sessions.values())
      .filter(
        (session) =>
          session.tenantId === tenantId &&
          session.userId === userId &&
          session.channel === normalizedScope.channel &&
          session.conversationKey === normalizedScope.conversationKey &&
          isCleared(session)
      )
      .map(normalizeSessionRecord);
  }

  async findIdle(options: {
    olderThanMs: number;
    limit?: number;
  }): Promise<SessionRecord[]> {
    const cutoff = Date.now() - options.olderThanMs;
    const matched = Array.from(this.sessions.values())
      .filter((session) => {
        if (isCleared(session)) return false;
        return new Date(session.updatedAt).getTime() <= cutoff;
      })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0));
    if (typeof options.limit === "number" && options.limit >= 0) {
      return matched.slice(0, options.limit).map(normalizeSessionRecord);
    }
    return matched.map(normalizeSessionRecord);
  }

  private key(sessionId: string, tenantId: string): string {
    return `${tenantId}:${sessionId}`;
  }
}

export function createInMemorySessionStore(): SessionStore {
  return new InMemorySessionStore();
}
