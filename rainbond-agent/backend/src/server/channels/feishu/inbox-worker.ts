import { createHash } from "node:crypto";
import { SHARED_SESSION_TENANT_ID } from "../../../shared/session-scope.js";
import type { RequestActor } from "../../../shared/types.js";
import type { FeishuConfig } from "../../config/feishu-config.js";
import type {
  FeishuConversationKey,
  FeishuGroupMemberGrantRecord,
  FeishuGroupPolicyRecord,
  FeishuInboundEventRecord,
  FeishuOutboxRecord,
  FeishuStore,
  FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import type { SessionScope } from "../../stores/session-store.js";
import type { ApprovalStore } from "../../stores/approval-store.js";
import type { ConsumeBindingCodeHashInput } from "./binding-service.js";
import { createInitialCardOutbox } from "./card-projector.js";
import { createClearConfirmationCardSpec } from "./cardkit-adapter.js";
import { createScheduledTaskHandoffRetryCard } from "./scheduled-task-card.js";
import type { GroupAuthorizationService } from "./group-authorization-service.js";
import {
  validateFeishuApprovalAction,
  type ApprovalActionRejectionCode,
} from "./approval-action-validator.js";

const LEASE_MS = 30_000;
const POLL_MS = 1_000;
const INVALID_BINDING_REPLY = "绑定码无效或已过期，请在 Rainbond 控制台重新生成。";
const UNAVAILABLE_REPLY = "当前飞书账号暂不可使用 Rainbond 助手，请在控制台检查绑定状态。";
const RATE_LIMIT_REPLY = "请求过于频繁，请稍后再试。";
const ACTIVE_RUN_REPLY = "上一条请求正在处理中，请等待完成后再试。";
const GROUP_CONVERSATION_OPEN_ID = "__feishu_group__";
const GROUP_UNAVAILABLE_REPLY = "当前群聊尚未授权，或你的账号未绑定/未被授权，请联系企业管理员。";

interface BindingConsumer {
  consumeBindingCodeHash(input: ConsumeBindingCodeHashInput): Promise<unknown>;
}

type MinimalInboundPayload =
  | { kind: "message"; text: string; chatType: "p2p" | "group" }
  | { kind: "clear_request"; chatType: "p2p" | "group" }
  | { kind: "group_enable"; chatType: "group" }
  | { kind: "group_bind_forbidden"; chatType: "group" }
  | {
      kind: "clear_action";
      action: "confirm" | "cancel";
      sessionId: string;
    }
  | { kind: "bind"; codeHash: string; chatType: "p2p" }
  | { kind: "bind_invalid"; chatType: "p2p" }
  | {
      kind: "approval_action";
      approvalId: string;
      decision: "approved" | "rejected";
    }
  | { kind: "scheduled_task_handoff"; taskRunId: string };

interface InternalCopilotController {
  createSession(request: {
    actor: RequestActor;
    body: { context: Record<string, unknown> };
    scope: SessionScope;
  }): Promise<{ data: { session_id: string } }>;
  createMessageRun(request: {
    actor: RequestActor;
    params: { sessionId: string };
    body: { message: string; stream: boolean; context: Record<string, unknown> };
    scope: SessionScope;
    internalRunId: string;
  }): Promise<
    | { data: { session_id: string; run_id: string } }
    | { status: number; body: { error?: string } }
  >;
  decideApproval(request: {
    actor: RequestActor;
    params: { approvalId: string };
    body: {
      decision: "approved" | "rejected";
    };
  }): Promise<unknown>;
  clearSession(request: {
    actor: RequestActor;
    params: { sessionId: string };
    scope: SessionScope;
  }): Promise<{ status: number; body: unknown }>;
  createScheduledTaskRunHandoff(request: {
    actor: RequestActor;
    params: { taskRunId: string };
  }): Promise<{
    data: {
      task_id: string;
      task_run_id: string;
      created_by: string;
      message: string;
      context: Record<string, unknown>;
      handoff_action: string;
      handoff_label: string;
    };
  }>;
}

interface WindowEntry {
  startedAt: number;
  count: number;
}

class FeishuInboundActionRejected extends Error {
  constructor(readonly code: ApprovalActionRejectionCode) {
    super(code);
    this.name = "FeishuInboundActionRejected";
  }
}

class FixedWindowLimiter {
  private readonly entries = new Map<string, WindowEntry>();
  private readonly maxEntries = 10_000;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  consume(key: string, now: number): boolean {
    this.makeRoom(key, now);
    const current = this.entries.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      this.entries.set(key, { startedAt: now, count: 1 });
      return true;
    }
    if (current.count >= this.limit) return false;
    current.count += 1;
    return true;
  }

  private makeRoom(key: string, now: number): void {
    if (this.entries.has(key) || this.entries.size < this.maxEntries) return;
    for (const [entryKey, entry] of this.entries) {
      if (now - entry.startedAt >= this.windowMs) this.entries.delete(entryKey);
    }
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest) this.entries.delete(oldest);
    }
  }
}

class FailureWindowLimiter {
  private readonly entries = new Map<string, WindowEntry>();
  private readonly maxEntries = 10_000;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  isBlocked(key: string, now: number): boolean {
    const current = this.entries.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      if (current) this.entries.delete(key);
      return false;
    }
    return current.count >= this.limit;
  }

  recordFailure(key: string, now: number): void {
    this.makeRoom(key, now);
    const current = this.entries.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      this.entries.set(key, { startedAt: now, count: 1 });
      return;
    }
    current.count += 1;
  }

  clear(key: string): void {
    this.entries.delete(key);
  }

  private makeRoom(key: string, now: number): void {
    if (this.entries.has(key) || this.entries.size < this.maxEntries) return;
    for (const [entryKey, entry] of this.entries) {
      if (now - entry.startedAt >= this.windowMs) this.entries.delete(entryKey);
    }
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest) this.entries.delete(oldest);
    }
  }
}

export interface FeishuInboxWorkerOptions {
  store: FeishuStore;
  controller: InternalCopilotController;
  bindingService: BindingConsumer;
  approvalStore?: ApprovalStore;
  groupAuthorizationService?: GroupAuthorizationService;
  config: FeishuConfig;
  now?: () => Date;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
}

export class FeishuInboxWorker {
  private readonly store: FeishuStore;
  private readonly controller: InternalCopilotController;
  private readonly bindingService: BindingConsumer;
  private readonly approvalStore?: ApprovalStore;
  private readonly groupAuthorizationService?: GroupAuthorizationService;
  private readonly config: FeishuConfig;
  private readonly now: () => Date;
  private readonly messageLimiter: FixedWindowLimiter;
  private readonly bindFailureLimiter: FailureWindowLimiter;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;
  private readonly conversationLocks = new Map<string, Promise<void>>();
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(options: FeishuInboxWorkerOptions) {
    this.store = options.store;
    this.controller = options.controller;
    this.bindingService = options.bindingService;
    this.approvalStore = options.approvalStore;
    this.groupAuthorizationService = options.groupAuthorizationService;
    this.config = options.config;
    this.now = options.now ?? (() => new Date());
    this.messageLimiter = new FixedWindowLimiter(
      options.config.messageRateLimitPerMinute,
      60_000
    );
    this.bindFailureLimiter = new FailureWindowLimiter(
      options.config.bindAttemptLimitPerTenMinutes,
      10 * 60_000
    );
    this.setIntervalFn = options.setIntervalFn ?? setInterval;
    this.clearIntervalFn = options.clearIntervalFn ?? clearInterval;
  }

  start(): void {
    if (!this.config.enabled || this.timer) return;
    this.timer = this.setIntervalFn(() => {
      void this.runOnce().catch(() => {
        console.warn("[feishu] inbox polling failed");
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
      const leased = await this.store.leaseInboundEvents({
        now: now.toISOString(),
        leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(),
        limit: this.config.inboxWorkerConcurrency,
        maxAttempts: this.config.maxAttempts,
      });
      await Promise.all(leased.map((event) => this.processLeased(event)));
      return leased.length;
    } finally {
      this.running = false;
    }
  }

  private async processLeased(event: FeishuInboundEventRecord): Promise<void> {
    try {
      const payload = readMinimalPayload(event.payload);
      if (payload.kind === "group_bind_forbidden") {
        await this.reply(event, "请私聊机器人发送绑定码，群聊中不会处理或保存绑定码。");
      } else if (payload.kind === "group_enable") {
        await this.processGroupEnable(event);
      } else if (payload.kind === "bind" || payload.kind === "bind_invalid") {
        await this.processBinding(
          event,
          payload.kind === "bind" ? payload.codeHash : undefined
        );
      } else if (payload.kind === "approval_action") {
        await this.withConversationLock(event, () =>
          this.processApprovalAction(event, payload)
        );
      } else if (payload.kind === "scheduled_task_handoff") {
        await this.withConversationLock(event, () =>
          this.processScheduledTaskHandoff(event, payload)
        );
      } else if (payload.kind === "clear_request") {
        await this.withConversationLock(event, () =>
          this.processClearRequest(event, payload.chatType)
        );
      } else if (payload.kind === "clear_action") {
        await this.withConversationLock(event, () =>
          this.processClearAction(event, payload)
        );
      } else {
        await this.withConversationLock(event, () =>
          this.processMessage(event, payload.text, payload.chatType)
        );
      }
      await this.store.completeInboundEvent(
        event.appId,
        event.eventId,
        this.now().toISOString()
      );
    } catch (error) {
      if (error instanceof FeishuInboundActionRejected) {
        const timestamp = this.now().toISOString();
        console.warn("[feishu] inbox action rejected", {
          eventId: event.eventId,
          eventType: event.eventType,
          attempts: event.attempts,
          errorCode: error.code,
        });
        await this.store.completeInboundEvent(
          event.appId,
          event.eventId,
          timestamp,
          error.code
        );
        return;
      }
      const now = this.now();
      const exponent = Math.max(0, Math.min(event.attempts - 1, 6));
      await this.store.failInboundEvent({
        appId: event.appId,
        eventId: event.eventId,
        availableAt: new Date(now.getTime() + 1000 * 2 ** exponent).toISOString(),
        lastError: "feishu_inbox_processing_failed",
        updatedAt: now.toISOString(),
      });
    }
  }

  private async withConversationLock(
    event: FeishuInboundEventRecord,
    work: () => Promise<void>
  ): Promise<void> {
    const group = await this.store.getGroupPolicyByChat(event.tenantKey, event.chatId);
    const key = `${event.tenantKey}:${group ? GROUP_CONVERSATION_OPEN_ID : event.openId}:${event.chatId}`;
    const previous = this.conversationLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = previous.then(() => current);
    this.conversationLocks.set(key, queued);
    await previous;
    try {
      await work();
    } finally {
      release();
      if (this.conversationLocks.get(key) === queued) {
        this.conversationLocks.delete(key);
      }
    }
  }

  private async processBinding(
    event: FeishuInboundEventRecord,
    codeHash: string | undefined
  ): Promise<void> {
    const existing = await this.store.getUserBindingByFeishu(
      event.tenantKey,
      event.openId
    );
    if (existing?.status === "active") {
      await this.reply(event, "绑定成功，现在可以在飞书中使用 Rainbond 助手。");
      return;
    }
    const now = this.now().getTime();
    const key = `${event.tenantKey}:${event.openId}`;
    if (!codeHash || this.bindFailureLimiter.isBlocked(key, now)) {
      if (!codeHash) this.bindFailureLimiter.recordFailure(key, now);
      await this.reply(event, INVALID_BINDING_REPLY);
      return;
    }
    try {
      await this.bindingService.consumeBindingCodeHash({
        codeHash,
        tenantKey: event.tenantKey,
        openId: event.openId,
      });
      this.bindFailureLimiter.clear(key);
      await this.reply(event, "绑定成功，现在可以在飞书中使用 Rainbond 助手。");
    } catch {
      this.bindFailureLimiter.recordFailure(key, now);
      await this.reply(event, INVALID_BINDING_REPLY);
    }
  }

  private async processMessage(
    event: FeishuInboundEventRecord,
    text: string,
    chatType: "p2p" | "group"
  ): Promise<void> {
    const binding = await this.store.getUserBindingByFeishu(
      event.tenantKey,
      event.openId
    );
    const now = this.now();
    if (chatType === "group") {
      if (!binding || !isActiveBinding(binding, now) || !this.groupAuthorizationService) {
        await this.reply(event, GROUP_UNAVAILABLE_REPLY);
        return;
      }
      const access = await this.groupAuthorizationService.resolveMember(
        event.tenantKey,
        event.chatId,
        binding
      );
      if (!access) {
        await this.reply(event, GROUP_UNAVAILABLE_REPLY);
        return;
      }
      const actor = actorFromGroupBinding(binding, access.policy, access.grant);
      await this.startMessageRun(event, binding, text, {
        ...bindingContext(binding),
        feishu_group_policy_id: access.policy.policyId,
        feishu_member_grant_id: access.grant.grantId,
        feishu_delegated_by_user_id: access.policy.enabledByUserId,
        feishu_policy_revision: access.policy.revision,
        feishu_requester_user_id: binding.userId,
        feishu_requester_username: binding.username,
      }, actor, true);
      return;
    }
    if (!isUsableBinding(binding, now)) {
      await this.reply(event, UNAVAILABLE_REPLY);
      return;
    }
    await this.startMessageRun(event, binding, text, bindingContext(binding));
  }

  private async processGroupEnable(event: FeishuInboundEventRecord): Promise<void> {
    if (!this.groupAuthorizationService) throw new Error("group_authorization_unavailable");
    const binding = await this.store.getUserBindingByFeishu(event.tenantKey, event.openId);
    if (!isUsableBinding(binding, this.now())) {
      await this.reply(event, "只有已绑定的企业管理员可以登记群聊。");
      return;
    }
    const policy = await this.groupAuthorizationService.registerPendingFromBinding(
      binding, event.chatId);
    await this.reply(event, policy.status === "pending"
      ? "群聊已登记，请前往 Rainbond 飞书 IM 配置页选择授权成员并启用。"
      : "该群聊已经登记，请在 Rainbond 飞书 IM 配置页管理授权成员。");
  }

  private async startMessageRun(
    event: FeishuInboundEventRecord,
    binding: FeishuUserBindingRecord,
    text: string,
    context: Record<string, unknown>,
    actorOverride?: RequestActor,
    groupConversation = false
  ): Promise<boolean> {
    const now = this.now();
    const actor = actorOverride ?? actorFromBinding(binding);
    const scope: SessionScope = {
      channel: "feishu",
      conversationKey: `${event.appId}:${event.tenantKey}:${event.chatId}`,
    };
    const conversationKey: FeishuConversationKey = {
      tenantKey: event.tenantKey,
      openId: groupConversation ? GROUP_CONVERSATION_OPEN_ID : event.openId,
      chatId: event.chatId,
    };
    const internalRunId = feishuRunIdForEvent(event.appId, event.eventId);
    let conversation = await this.store.getConversation(conversationKey);
    if (conversation?.activeRunId) {
      if (conversation.activeRunId === internalRunId) return true;
      await this.reply(event, ACTIVE_RUN_REPLY);
      return false;
    }
    const rateKey = groupConversation ? `${event.tenantKey}:${event.chatId}:${binding.bindingId}` : binding.bindingId;
    const firstAttempt = event.attempts <= 1;
    if (firstAttempt && !this.messageLimiter.consume(rateKey, now.getTime())) {
      await this.reply(event, RATE_LIMIT_REPLY);
      return false;
    }
    if (!conversation) {
      const created = await this.controller.createSession({
        actor,
        body: { context },
        scope,
      });
      const timestamp = now.toISOString();
      await this.store.createConversation({
        ...conversationKey,
        sessionId: created.data.session_id,
        cardSequence: 0,
        lastEventSequence: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      conversation = await this.store.getConversation(conversationKey);
      if (!conversation) throw new Error("conversation_create_failed");
    }

    const result = await this.controller.createMessageRun({
      actor,
      params: { sessionId: conversation.sessionId },
      body: {
        message: text,
        stream: true,
        context,
      },
      scope,
      internalRunId,
    });
    if ("status" in result && result.status === 409) {
      await this.reply(event, ACTIVE_RUN_REPLY);
      return false;
    }
    if (!("data" in result)) throw new Error("run_create_failed");
    const timestamp = this.now().toISOString();
    if (groupConversation && actor.groupDelegation) {
      const runActor = {
        runId: result.data.run_id,
        sessionId: conversation.sessionId,
        bindingId: binding.bindingId,
        userId: binding.userId,
        openId: binding.openId,
        groupPolicyId: actor.groupDelegation.groupPolicyId,
        memberGrantId: actor.groupDelegation.memberGrantId,
        delegatedByUserId: actor.groupDelegation.delegatedByUserId,
        policyRevision: actor.groupDelegation.policyRevision,
        authorizationMode: "group_admin_delegate" as const,
        createdAt: timestamp,
      };
      const persisted = await this.store.createRunActor(runActor);
      if (!persisted) {
        const existing = await this.store.getRunActor(result.data.run_id);
        if (!existing || existing.userId !== binding.userId || existing.groupPolicyId !== runActor.groupPolicyId) {
          throw new Error("feishu_run_actor_conflict");
        }
      }
    }
    const started = await this.store.startConversationRun({
      key: conversationKey,
      runId: result.data.run_id,
      record: createInitialCardOutbox({
        key: conversationKey,
        sessionId: conversation.sessionId,
        runId: result.data.run_id,
        timestamp,
      }),
    });
    if (!started) {
      const current = await this.store.getConversation(conversationKey);
      if (current?.activeRunId !== result.data.run_id) {
        throw new Error("conversation_run_claim_failed");
      }
    }
    return true;
  }

  private async processScheduledTaskHandoff(
    event: FeishuInboundEventRecord,
    payload: Extract<MinimalInboundPayload, { kind: "scheduled_task_handoff" }>
  ): Promise<void> {
    const binding = await this.store.getUserBindingByFeishu(
      event.tenantKey,
      event.openId
    );
    if (!isUsableBinding(binding, this.now())) {
      await this.reply(event, UNAVAILABLE_REPLY);
      return;
    }
    try {
      const handoff = await this.controller.createScheduledTaskRunHandoff({
        actor: actorFromBinding(binding),
        params: { taskRunId: payload.taskRunId },
      });
      const data = handoff.data;
      if (
        data.created_by !== binding.userId ||
        data.context.enterprise_id !== binding.enterpriseId ||
        !data.message
      ) {
        throw new Error("scheduled_task_handoff_scope_mismatch");
      }
      const started = await this.startMessageRun(event, binding, data.message, {
        ...bindingContext(binding),
        ...data.context,
        enterprise_id: binding.enterpriseId,
        source: "scheduled_task_handoff",
      });
      if (started) return;
    } catch {
      // The replacement result card already removed the original button.
    }
    await this.replyCard(
      event,
      payload.taskRunId,
      createScheduledTaskHandoffRetryCard(payload.taskRunId)
    );
  }

  private async processClearRequest(
    event: FeishuInboundEventRecord,
    chatType: "p2p" | "group"
  ): Promise<void> {
    const binding = await this.store.getUserBindingByFeishu(
      event.tenantKey,
      event.openId
    );
    const groupPolicy = chatType === "group"
      ? await this.store.getGroupPolicyByChat(event.tenantKey, event.chatId)
      : null;
    const mayClearGroup = Boolean(
      groupPolicy?.status === "active" &&
      binding && isActiveBinding(binding, this.now()) &&
      groupPolicy.enabledByUserId === binding.userId
    );
    if (chatType === "group" ? !mayClearGroup : !isUsableBinding(binding, this.now())) {
      await this.reply(event, UNAVAILABLE_REPLY);
      return;
    }
    const conversation = await this.store.getConversation({
      tenantKey: event.tenantKey,
      openId: chatType === "group" ? GROUP_CONVERSATION_OPEN_ID : event.openId,
      chatId: event.chatId,
    });
    if (!conversation) {
      await this.reply(event, "当前会话已经是空的，下一条消息将作为新对话开始。");
      return;
    }
    await this.replyCard(
      event,
      conversation.sessionId,
      createClearConfirmationCardSpec(
        conversation.sessionId,
        Boolean(conversation.activeRunId)
      )
    );
  }

  private async processClearAction(
    event: FeishuInboundEventRecord,
    payload: Extract<MinimalInboundPayload, { kind: "clear_action" }>
  ): Promise<void> {
    const binding = await this.store.getUserBindingByFeishu(
      event.tenantKey,
      event.openId
    );
    const groupPolicy = await this.store.getGroupPolicyByChat(event.tenantKey, event.chatId);
    const isGroup = Boolean(groupPolicy);
    if (!binding || (isGroup ? !isActiveBinding(binding, this.now()) || groupPolicy!.enabledByUserId !== binding.userId : !isUsableBinding(binding, this.now()))) {
      throw new Error("clear_binding_unavailable");
    }
    if (payload.action === "cancel") return;

    const conversationKey: FeishuConversationKey = {
      tenantKey: event.tenantKey,
      openId: isGroup ? GROUP_CONVERSATION_OPEN_ID : event.openId,
      chatId: event.chatId,
    };
    const conversation = await this.store.getConversation(conversationKey);
    if (!conversation || conversation.sessionId !== payload.sessionId) {
      await this.reply(event, "该会话已经清空，无需重复操作。");
      return;
    }
    const scope: SessionScope = {
      channel: "feishu",
      conversationKey: `${event.appId}:${event.tenantKey}:${event.chatId}`,
    };
    const actor = isGroup && groupPolicy
      ? actorFromGroupPolicyAdmin(binding, groupPolicy)
      : actorFromBinding(binding);
    await this.controller.clearSession({
      actor,
      params: { sessionId: payload.sessionId },
      scope,
    });
    const removed = await this.store.deleteConversation(
      conversationKey,
      payload.sessionId
    );
    if (!removed) {
      const current = await this.store.getConversation(conversationKey);
      if (current?.sessionId === payload.sessionId) {
        throw new Error("clear_conversation_unlink_failed");
      }
    }
    await this.reply(event, "会话已清空，下一条消息将作为新对话开始。");
  }

  private async processApprovalAction(
    event: FeishuInboundEventRecord,
    payload: Extract<MinimalInboundPayload, { kind: "approval_action" }>
  ): Promise<void> {
    if (!this.approvalStore) throw new Error("approval_store_unavailable");
    const validation = await validateFeishuApprovalAction({
      store: this.store,
      approvalStore: this.approvalStore,
      groupAuthorizationService: this.groupAuthorizationService,
      input: {
        tenantKey: event.tenantKey,
        openId: event.openId,
        chatId: event.chatId,
        messageId: event.messageId,
        approvalId: payload.approvalId,
      },
      now: this.now(),
    });
    if (!validation.ok) {
      throw new FeishuInboundActionRejected(validation.code);
    }
    const { approval, binding, groupAccess } = validation;
    if (approval.status !== "pending") return;
    await this.controller.decideApproval({
      actor: groupAccess
        ? actorFromGroupBinding(binding, groupAccess.policy, groupAccess.grant)
        : actorFromBinding(binding),
      params: { approvalId: approval.approvalId },
      body: {
        decision: payload.decision,
      },
    });
  }

  private async reply(event: FeishuInboundEventRecord, text: string): Promise<void> {
    const timestamp = this.now().toISOString();
    const record: FeishuOutboxRecord = {
      outboxId: feishuOutboxIdForEvent(event.eventId),
      dedupeKey: `inbound:${event.eventId}:reply`,
      operation: "reply_text",
      target: { chatId: event.chatId, messageId: event.messageId },
      payload: { text },
      sequence: 0,
      status: "pending",
      attempts: 0,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.store.enqueueOutbox(record);
  }

  private async replyCard(
    event: FeishuInboundEventRecord,
    sessionId: string,
    card: Record<string, unknown>
  ): Promise<void> {
    const timestamp = this.now().toISOString();
    await this.store.enqueueOutbox({
      outboxId: feishuOutboxIdForEvent(event.eventId),
      dedupeKey: `inbound:${event.eventId}:reply`,
      operation: "reply_card",
      target: { chatId: event.chatId, messageId: event.messageId },
      payload: { session_id: sessionId, card },
      sequence: 0,
      status: "pending",
      attempts: 0,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }
}

interface LifecycleServer {
  listening?: boolean;
  once(event: "listening" | "close", listener: () => void): unknown;
}

export function attachFeishuInboxLifecycle(
  server: LifecycleServer,
  worker: FeishuInboxWorker
): void {
  const start = () => worker.start();
  if (server.listening) start();
  else server.once("listening", start);
  server.once("close", () => worker.stop());
}

export function feishuOutboxIdForEvent(eventId: string): string {
  return `fo_${createHash("sha256").update(eventId, "utf8").digest("hex").slice(0, 32)}`;
}

export function feishuRunIdForEvent(appId: string, eventId: string): string {
  const digest = createHash("sha256")
    .update(`${appId}:${eventId}`, "utf8")
    .digest("hex")
    .slice(0, 48);
  return `run_fs_${digest}`;
}

function readMinimalPayload(payload: Record<string, unknown>): MinimalInboundPayload {
  if (
    payload.kind === "message" &&
    (Object.keys(payload).length === 2 || Object.keys(payload).length === 3) &&
    typeof payload.text === "string" &&
    payload.text.length >= 1 && payload.text.length <= 8000 &&
    (payload.chatType === undefined || payload.chatType === "p2p" || payload.chatType === "group")
  ) {
    return { kind: "message", text: payload.text, chatType: payload.chatType === "group" ? "group" : "p2p" };
  }
  if (
    payload.kind === "bind" &&
    (Object.keys(payload).length === 2 || Object.keys(payload).length === 3) &&
    typeof payload.codeHash === "string" &&
    /^[a-f0-9]{64}$/.test(payload.codeHash) && (payload.chatType === undefined || payload.chatType === "p2p")
  ) {
    return { kind: "bind", codeHash: payload.codeHash, chatType: "p2p" };
  }
  if (payload.kind === "bind_invalid" && (Object.keys(payload).length === 1 || Object.keys(payload).length === 2) &&
      (payload.chatType === undefined || payload.chatType === "p2p")) {
    return { kind: "bind_invalid", chatType: "p2p" };
  }
  if (payload.kind === "clear_request" && (Object.keys(payload).length === 1 || Object.keys(payload).length === 2) &&
      (payload.chatType === undefined || payload.chatType === "p2p" || payload.chatType === "group")) {
    return { kind: "clear_request", chatType: payload.chatType === "group" ? "group" : "p2p" };
  }
  if (payload.kind === "group_enable" && Object.keys(payload).length === 2 && payload.chatType === "group") {
    return { kind: "group_enable", chatType: "group" };
  }
  if (payload.kind === "group_bind_forbidden" && Object.keys(payload).length === 2 && payload.chatType === "group") {
    return { kind: "group_bind_forbidden", chatType: "group" };
  }
  if (
    payload.kind === "clear_action" &&
    Object.keys(payload).length === 3 &&
    (payload.action === "confirm" || payload.action === "cancel") &&
    typeof payload.sessionId === "string" &&
    payload.sessionId.length >= 1 &&
    payload.sessionId.length <= 64
  ) {
    return {
      kind: "clear_action",
      action: payload.action,
      sessionId: payload.sessionId,
    };
  }
  if (
    payload.kind === "approval_action" &&
    Object.keys(payload).length === 3 &&
    typeof payload.approvalId === "string" &&
    payload.approvalId.length > 0 &&
    payload.approvalId.length <= 64 &&
    (payload.decision === "approved" || payload.decision === "rejected")
  ) {
    return {
      kind: "approval_action",
      approvalId: payload.approvalId,
      decision: payload.decision,
    };
  }
  if (
    payload.kind === "scheduled_task_handoff" &&
    Object.keys(payload).length === 2 &&
    typeof payload.taskRunId === "string" &&
    payload.taskRunId.length >= 1 &&
    payload.taskRunId.length <= 64
  ) {
    return {
      kind: "scheduled_task_handoff",
      taskRunId: payload.taskRunId,
    };
  }
  throw new Error("invalid_minimal_payload");
}

function isUsableBinding(
  binding: FeishuUserBindingRecord | null,
  now: Date
): binding is FeishuUserBindingRecord {
  return Boolean(
    binding &&
      binding.status === "active" &&
      Date.parse(binding.snapshotExpiresAt) > now.getTime() &&
      binding.rolesSnapshot.includes("enterprise_admin")
  );
}

function isActiveBinding(
  binding: FeishuUserBindingRecord,
  now: Date
): boolean {
  return binding.status === "active" && Date.parse(binding.snapshotExpiresAt) > now.getTime();
}

function actorFromBinding(binding: FeishuUserBindingRecord): RequestActor {
  return {
    tenantId: SHARED_SESSION_TENANT_ID,
    userId: binding.userId,
    username: binding.username,
    enterpriseId: binding.enterpriseId,
    roles: [...binding.rolesSnapshot],
    authMode: "internal",
    sourceSystem: "feishu",
  };
}

function actorFromGroupBinding(
  binding: FeishuUserBindingRecord,
  policy: FeishuGroupPolicyRecord,
  grant: FeishuGroupMemberGrantRecord
): RequestActor {
  return {
    ...actorFromBinding(binding),
    groupDelegation: {
      groupPolicyId: policy.policyId,
      memberGrantId: grant.grantId,
      delegatedByUserId: policy.enabledByUserId,
      policyRevision: policy.revision,
    },
  };
}

function actorFromGroupPolicyAdmin(
  binding: FeishuUserBindingRecord,
  policy: FeishuGroupPolicyRecord
): RequestActor {
  return {
    ...actorFromBinding(binding),
    groupDelegation: {
      groupPolicyId: policy.policyId,
      memberGrantId: `admin_${policy.policyId}`.slice(0, 64),
      delegatedByUserId: policy.enabledByUserId,
      policyRevision: policy.revision,
    },
  };
}

function bindingContext(binding: FeishuUserBindingRecord): Record<string, unknown> {
  return {
    enterprise_id: binding.enterpriseId,
  };
}
