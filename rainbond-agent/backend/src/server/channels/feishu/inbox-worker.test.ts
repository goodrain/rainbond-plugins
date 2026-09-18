// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createInMemoryFeishuStore,
  type FeishuUserBindingRecord,
} from "../../stores/feishu-store.js";
import type { FeishuConfig } from "../../config/feishu-config.js";
import {
  createApprovalRecord,
  createInMemoryApprovalStore,
} from "../../stores/approval-store.js";
import {
  FeishuInboxWorker,
  feishuOutboxIdForEvent,
  feishuRunIdForEvent,
} from "./inbox-worker.js";
import { GroupAuthorizationService } from "./group-authorization-service.js";

const config: FeishuConfig = {
  enabled: true,
  appId: "cli_a1",
  appSecret: "not-persisted",
  bindingCodeTtlMs: 600_000,
  identitySnapshotTtlMs: 86_400_000,
  cardUpdateIntervalMs: 500,
  inboxWorkerConcurrency: 2,
  outboxWorkerConcurrency: 2,
  maxAttempts: 3,
  bindingCodeRateLimitPerMinute: 3,
  bindAttemptLimitPerTenMinutes: 2,
  messageRateLimitPerMinute: 1,
};

function event(overrides: Record<string, unknown> = {}) {
  const now = "2026-07-21T00:00:00.000Z";
  return {
    appId: "cli_a1",
    eventId: "evt_1",
    eventType: "im.message.receive_v1" as const,
    tenantKey: "tenant-1",
    openId: "ou_1",
    chatId: "oc_1",
    messageId: "om_1",
    payload: { kind: "message", text: "status" },
    status: "pending" as const,
    attempts: 0,
    availableAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function controller() {
  let started = false;
  return {
    createSession: vi.fn(async (_request: unknown) => ({ data: { session_id: "cs_feishu" } })),
    createMessageRun: vi.fn(async (request: { internalRunId?: string }) => {
      if (started) return { status: 409, body: { error: "run_in_progress" } };
      started = true;
      return {
        data: {
          session_id: "cs_feishu",
          run_id: request.internalRunId ?? "run_1",
        },
      };
    }),
    decideApproval: vi.fn(async () => ({ data: { status: "approved" } })),
    clearSession: vi.fn(async () => ({
      status: 202,
      body: {
        ack: true,
        cleared_at: "2026-07-21T00:01:00.000Z",
        degraded: false,
      },
    })),
    createScheduledTaskRunHandoff: vi.fn(async () => ({
      data: {
        task_id: "task-1",
        task_run_id: "tr-1",
        created_by: "u_1",
        message: "请处理定时任务异常",
        context: {
          enterprise_id: "eid-1",
          task_id: "task-1",
          task_run_id: "tr-1",
          source: "scheduled_task_handoff",
        },
        handoff_action: "handle_issue",
        handoff_label: "让 AI 处理",
      },
    })),
  };
}

async function bind(store: ReturnType<typeof createInMemoryFeishuStore>, overrides = {}) {
  const record: FeishuUserBindingRecord = {
    bindingId: "binding-1",
    tenantKey: "tenant-1",
    openId: "ou_1",
    userId: "u_1",
    username: "alice",
    enterpriseId: "eid-1",
    rolesSnapshot: ["enterprise_admin"],
    status: "active",
    snapshotExpiresAt: "2026-07-22T00:00:00.000Z",
    boundAt: "2026-07-21T00:00:00.000Z",
    updatedAt: "2026-07-21T00:00:00.000Z",
    ...overrides,
  };
  await store.createUserBinding(record);
  return record;
}

describe("FeishuInboxWorker", () => {
  it("registers a pending group and replies for a bound Feishu enterprise admin", async () => {
    const store = createInMemoryFeishuStore();
    await bind(store);
    const groups = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
      randomId: () => "group-1",
    });
    await store.enqueueInboundEvent(event({
      eventId: "evt_group_enable",
      payload: { kind: "group_enable", chatType: "group" },
    }));
    const worker = new FeishuInboxWorker({
      store,
      controller: controller(),
      bindingService: { consumeBindingCodeHash: vi.fn() },
      groupAuthorizationService: groups,
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    await expect(store.getGroupPolicyByChat("tenant-1", "oc_1")).resolves.toMatchObject({
      policyId: "group-1",
      enterpriseId: "eid-1",
      enabledByUserId: "u_1",
      status: "pending",
    });
    await expect(store.getInboundEvent("evt_group_enable")).resolves.toMatchObject({ status: "done" });
    await expect(store.getOutbox(feishuOutboxIdForEvent("evt_group_enable"))).resolves.toMatchObject({
      operation: "reply_text",
      payload: { text: expect.stringContaining("群聊已登记") },
    });
  });

  it("uses one shared group conversation while preserving the authorized requester", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    const employee = await bind(store, { rolesSnapshot: [] });
    let id = 0;
    const groups = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
      randomId: () => `group-${++id}`,
      resolveEmployee: async (_actor, userId) => ({ userId, enterpriseId: "eid-1" }),
    });
    const policy = await groups.registerPending({
      tenantId: "shared", userId: "admin-1", username: "admin", enterpriseId: "eid-1",
      sourceSystem: "rainbond-ui", authMode: "user_jwt", roles: ["enterprise_admin"],
    }, "tenant-1", "oc_1");
    await groups.configure({
      tenantId: "shared", userId: "admin-1", username: "admin", enterpriseId: "eid-1",
      sourceSystem: "rainbond-ui", authMode: "user_jwt", roles: ["enterprise_admin"],
    }, policy.policyId, { status: "active", memberUserIds: [employee.userId] });
    await store.enqueueInboundEvent(event({ payload: { kind: "message", text: "status", chatType: "group" } }));
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      groupAuthorizationService: groups,
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });
    await worker.runOnce();
    expect(api.createMessageRun).toHaveBeenCalledWith(expect.objectContaining({
      actor: expect.objectContaining({
        userId: "u_1",
        roles: [],
        groupDelegation: expect.objectContaining({ delegatedByUserId: "admin-1" }),
      }),
      body: expect.objectContaining({ context: expect.objectContaining({ feishu_requester_user_id: "u_1" }) }),
    }));
    await expect(store.getConversation({
      tenantKey: "tenant-1", openId: "__feishu_group__", chatId: "oc_1",
    })).resolves.toMatchObject({ sessionId: "cs_feishu" });
    await expect(store.getRunActor(feishuRunIdForEvent("cli_a1", "evt_1"))).resolves.toMatchObject({
      userId: "u_1",
      bindingId: "binding-1",
      groupPolicyId: policy.policyId,
      authorizationMode: "group_admin_delegate",
    });
  });
  it("starts a Feishu Agent run from a scheduled-task handoff card", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.enqueueInboundEvent(
      event({
        eventId: "evt_task_handoff",
        eventType: "card.action.trigger",
        messageId: "om_task_card",
        payload: { kind: "scheduled_task_handoff", taskRunId: "tr-1" },
      })
    );
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(api.createScheduledTaskRunHandoff).toHaveBeenCalledWith({
      actor: expect.objectContaining({ userId: "u_1", sourceSystem: "feishu" }),
      params: { taskRunId: "tr-1" },
    });
    expect(api.createMessageRun).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          message: "请处理定时任务异常",
          stream: true,
          context: expect.objectContaining({
            enterprise_id: "eid-1",
            task_run_id: "tr-1",
            source: "scheduled_task_handoff",
          }),
        },
      })
    );
    await expect(
      store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" })
    ).resolves.toMatchObject({ activeRunId: expect.stringMatching(/^run_fs_/) });
  });

  it("returns a retry card when a scheduled-task handoff cannot start", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    api.createScheduledTaskRunHandoff.mockRejectedValueOnce(new Error("temporary"));
    await bind(store);
    await store.enqueueInboundEvent(
      event({
        eventId: "evt_task_handoff_failed",
        eventType: "card.action.trigger",
        messageId: "om_task_card",
        payload: { kind: "scheduled_task_handoff", taskRunId: "tr-1" },
      })
    );
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    const response = await store.getOutbox(
      feishuOutboxIdForEvent("evt_task_handoff_failed")
    );
    expect(response).toMatchObject({ operation: "reply_card" });
    expect(JSON.stringify(response?.payload.card)).toContain("重新发起");
    expect(JSON.stringify(response?.payload.card)).toContain("scheduled_task_handoff");
    expect(await store.getInboundEvent("evt_task_handoff_failed")).toMatchObject({
      status: "done",
    });
  });
  it("turns /clear into a confirmation card without creating an LLM run", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.createConversation({
      tenantKey: "tenant-1",
      openId: "ou_1",
      chatId: "oc_1",
      sessionId: "cs_feishu",
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: "2026-07-21T00:00:00.000Z",
      updatedAt: "2026-07-21T00:00:00.000Z",
    });
    await store.enqueueInboundEvent(
      event({ payload: { kind: "clear_request" } })
    );
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(api.createMessageRun).not.toHaveBeenCalled();
    expect(api.clearSession).not.toHaveBeenCalled();
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_1"))).toMatchObject({
      operation: "reply_card",
      target: { chatId: "oc_1", messageId: "om_1" },
      payload: { session_id: "cs_feishu", card: { schema: "2.0" } },
    });
  });

  it("clears only the current Feishu session after confirmation", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.createConversation({
      tenantKey: "tenant-1",
      openId: "ou_1",
      chatId: "oc_1",
      sessionId: "cs_feishu",
      activeRunId: "run_active",
      cardSequence: 1,
      lastEventSequence: 3,
      createdAt: "2026-07-21T00:00:00.000Z",
      updatedAt: "2026-07-21T00:00:00.000Z",
    });
    await store.enqueueInboundEvent(
      event({
        eventId: "evt_clear_confirm",
        eventType: "card.action.trigger",
        messageId: "om_clear_card",
        payload: {
          kind: "clear_action",
          action: "confirm",
          sessionId: "cs_feishu",
        },
      })
    );
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(api.clearSession).toHaveBeenCalledWith({
      actor: expect.objectContaining({ userId: "u_1", sourceSystem: "feishu" }),
      params: { sessionId: "cs_feishu" },
      scope: {
        channel: "feishu",
        conversationKey: "cli_a1:tenant-1:oc_1",
      },
    });
    await expect(
      store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" })
    ).resolves.toBeNull();
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_clear_confirm"))).toMatchObject({
      operation: "reply_text",
      payload: { text: expect.stringContaining("会话已清空") },
    });
  });

  it("does not let a stale clear card delete a newer Feishu session", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.createConversation({
      tenantKey: "tenant-1",
      openId: "ou_1",
      chatId: "oc_1",
      sessionId: "cs_feishu_new",
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: "2026-07-21T00:00:00.000Z",
      updatedAt: "2026-07-21T00:00:00.000Z",
    });
    await store.enqueueInboundEvent(
      event({
        eventId: "evt_stale_clear",
        eventType: "card.action.trigger",
        payload: {
          kind: "clear_action",
          action: "confirm",
          sessionId: "cs_feishu_old",
        },
      })
    );
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(api.clearSession).not.toHaveBeenCalled();
    await expect(
      store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" })
    ).resolves.toMatchObject({ sessionId: "cs_feishu_new" });
  });

  it("decides an approval only for the bound card conversation", async () => {
    const store = createInMemoryFeishuStore();
    const approvalStore = createInMemoryApprovalStore();
    const api = controller();
    await bind(store);
    await store.createConversation({
      tenantKey: "tenant-1",
      openId: "ou_1",
      chatId: "oc_1",
      sessionId: "cs_feishu",
      activeRunId: "run_1",
      messageId: "om_card_1",
      cardId: "card_1",
      cardSequence: 1,
      lastEventSequence: 1,
      createdAt: "2026-07-21T00:00:00.000Z",
      updatedAt: "2026-07-21T00:00:00.000Z",
    });
    await approvalStore.create(
      createApprovalRecord({
        approvalId: "ap_1",
        tenantId: "shared",
        sessionId: "cs_feishu",
        runId: "run_1",
        skillId: "rainbond_update_component",
        description: "更新组件",
        risk: "low",
        requestedBy: "u_1",
        source: "feishu",
      })
    );
    await store.enqueueInboundEvent(
      event({
        eventId: "card_evt_1",
        eventType: "card.action.trigger",
        messageId: "om_card_1",
        payload: {
          kind: "approval_action",
          approvalId: "ap_1",
          decision: "approved",
        },
      })
    );
    const worker = new FeishuInboxWorker({
      store,
      approvalStore,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();
    expect(api.decideApproval).toHaveBeenCalledWith({
      actor: expect.objectContaining({ userId: "u_1", sourceSystem: "feishu" }),
      params: { approvalId: "ap_1" },
      body: {
        decision: "approved",
      },
    });

    const pending = await approvalStore.getById("ap_1", "shared");
    await approvalStore.resolvePending({
      ...pending!,
      status: "approved",
      resolvedBy: "u_1",
      resolvedAt: "2026-07-21T00:01:01.000Z",
    });
    await store.enqueueInboundEvent(
      event({
        eventId: "card_evt_2",
        eventType: "card.action.trigger",
        messageId: "om_card_1",
        payload: {
          kind: "approval_action",
          approvalId: "ap_1",
          decision: "approved",
        },
      })
    );
    await worker.runOnce();

    expect(api.decideApproval).toHaveBeenCalledTimes(1);
    expect(await store.getInboundEvent("card_evt_2")).toMatchObject({
      status: "done",
    });
  });

  it("does not retry when an authorized group member clicks another member's approval", async () => {
    const store = createInMemoryFeishuStore();
    const approvalStore = createInMemoryApprovalStore();
    const api = controller();
    const timestamp = "2026-07-21T00:00:00.000Z";
    const requester = await bind(store);
    const clicker = await bind(store, {
      bindingId: "binding-2",
      openId: "ou_2",
      userId: "u_2",
      username: "bob",
      rolesSnapshot: [],
    });
    await store.createGroupPolicy({
      policyId: "group-1",
      enterpriseId: "eid-1",
      tenantKey: "tenant-1",
      chatId: "oc_1",
      status: "active",
      grantMode: "enterprise_admin_equivalent",
      enabledByUserId: requester.userId,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await store.replaceGroupMemberGrants("group-1", [{
      grantId: "grant-2",
      groupPolicyId: "group-1",
      enterpriseId: "eid-1",
      userId: clicker.userId,
      bindingId: clicker.bindingId,
      status: "active",
      grantedByUserId: requester.userId,
      createdAt: timestamp,
      updatedAt: timestamp,
    }]);
    await store.createConversation({
      tenantKey: "tenant-1",
      openId: "__feishu_group__",
      chatId: "oc_1",
      sessionId: "cs_feishu",
      activeRunId: "run_1",
      messageId: "om_card_1",
      cardId: "card_1",
      cardSequence: 1,
      lastEventSequence: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await store.createRunActor({
      runId: "run_1",
      sessionId: "cs_feishu",
      bindingId: requester.bindingId,
      userId: requester.userId,
      openId: requester.openId,
      groupPolicyId: "group-1",
      memberGrantId: "grant-1",
      delegatedByUserId: requester.userId,
      policyRevision: 1,
      authorizationMode: "group_admin_delegate",
      createdAt: timestamp,
    });
    await approvalStore.create(createApprovalRecord({
      approvalId: "ap_1",
      tenantId: "shared",
      sessionId: "cs_feishu",
      runId: "run_1",
      skillId: "rainbond_operate_app",
      description: "启动应用",
      risk: "medium",
      requestedBy: requester.userId,
      source: "feishu",
    }));
    await store.enqueueInboundEvent(event({
      eventId: "card_evt_other_member",
      eventType: "card.action.trigger",
      openId: clicker.openId,
      messageId: "om_card_1",
      payload: {
        kind: "approval_action",
        approvalId: "ap_1",
        decision: "approved",
      },
    }));
    const groups = new GroupAuthorizationService({
      store,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const worker = new FeishuInboxWorker({
      store,
      approvalStore,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      groupAuthorizationService: groups,
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(api.decideApproval).not.toHaveBeenCalled();
    expect(await store.getInboundEvent("card_evt_other_member")).toMatchObject({
      status: "done",
      attempts: 1,
      lastError: "approval_actor_mismatch",
    });
    expect(warning).toHaveBeenCalledWith("[feishu] inbox action rejected", {
      eventId: "card_evt_other_member",
      eventType: "card.action.trigger",
      attempts: 1,
      errorCode: "approval_actor_mismatch",
    });
    warning.mockRestore();
  });

  it("does not create a polling timer when Feishu is disabled", () => {
    const setIntervalFn = vi.fn();
    const worker = new FeishuInboxWorker({
      store: createInMemoryFeishuStore(),
      controller: controller(),
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config: { ...config, enabled: false },
      setIntervalFn: setIntervalFn as never,
    });

    worker.start();

    expect(setIntervalFn).not.toHaveBeenCalled();
  });

  it("contains polling failures without logging the raw database error", async () => {
    let tick: (() => void) | undefined;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = createInMemoryFeishuStore();
    store.leaseInboundEvents = vi.fn(async () => {
      throw new Error("mysql password=super-secret");
    });
    const worker = new FeishuInboxWorker({
      store,
      controller: controller(),
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      setIntervalFn: ((callback: () => void) => {
        tick = callback;
        return 1 as never;
      }) as never,
    });

    worker.start();
    tick?.();
    await vi.waitFor(() => expect(warning).toHaveBeenCalledOnce());

    expect(JSON.stringify(warning.mock.calls)).toBe(
      '[["[feishu] inbox polling failed"]]'
    );
    warning.mockRestore();
  });

  it("builds its actor only from the binding and reuses the same chat session", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.enqueueInboundEvent(event());
    await store.enqueueInboundEvent(event({
      eventId: "evt_2",
      messageId: "om_2",
      payload: { kind: "message", text: "continue" },
    }));
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config: { ...config, messageRateLimitPerMinute: 10 },
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();
    await worker.runOnce();

    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.createSession).toHaveBeenCalledWith({
      actor: {
        tenantId: "shared",
        userId: "u_1",
        username: "alice",
        enterpriseId: "eid-1",
        roles: ["enterprise_admin"],
        authMode: "internal",
        sourceSystem: "feishu",
      },
      body: { context: { enterprise_id: "eid-1" } },
      scope: { channel: "feishu", conversationKey: "cli_a1:tenant-1:oc_1" },
    });
    expect(api.createMessageRun).toHaveBeenCalledTimes(1);
    expect((api.createMessageRun.mock.calls[0]?.[0] as any).scope).toEqual({
      channel: "feishu",
      conversationKey: "cli_a1:tenant-1:oc_1",
    });
    expect((api.createMessageRun.mock.calls[0]?.[0] as any).actor).not.toHaveProperty("authorization");
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_2"))).toMatchObject({
      payload: { text: expect.stringContaining("正在处理") },
    });
    const runId = feishuRunIdForEvent("cli_a1", "evt_1");
    expect((api.createMessageRun.mock.calls[0]?.[0] as any).internalRunId).toBe(runId);
    expect(await store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" }))
      .toMatchObject({ sessionId: "cs_feishu", activeRunId: runId });
    expect(await store.getLatestCardOutbox("cs_feishu", runId)).toMatchObject({
      operation: "create_card",
      payload: { status: "thinking", terminal: false },
    });
  });

  it("retries a post-run crash without creating or starting the same event twice", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    await store.enqueueInboundEvent(event());
    let current = new Date("2026-07-21T00:01:00.000Z");
    const complete = store.completeInboundEvent.bind(store);
    let crashAfterRun = true;
    store.completeInboundEvent = vi.fn(async (appId, eventId, updatedAt) => {
      if (crashAfterRun) {
        crashAfterRun = false;
        throw new Error("simulated crash after run creation");
      }
      return complete(appId, eventId, updatedAt);
    });
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config: { ...config, messageRateLimitPerMinute: 10 },
      now: () => current,
    });

    await worker.runOnce();
    expect(await store.getInboundEvent("evt_1")).toMatchObject({ status: "failed" });
    current = new Date("2026-07-21T00:01:02.000Z");
    await worker.runOnce();

    const runId = feishuRunIdForEvent("cli_a1", "evt_1");
    expect(api.createMessageRun).toHaveBeenCalledTimes(1);
    expect((api.createMessageRun.mock.calls[0]?.[0] as any).internalRunId).toBe(runId);
    expect(await store.getInboundEvent("evt_1")).toMatchObject({ status: "done" });
    expect(await store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" }))
      .toMatchObject({ activeRunId: runId });
    expect(await store.getLatestCardOutbox("cs_feishu", runId)).toMatchObject({
      operation: "create_card",
    });
  });

  it("rejects unbound, disabled, expired and non-admin snapshots without creating a run", async () => {
    const cases = [
      null,
      { status: "disabled" },
      { snapshotExpiresAt: "2026-07-20T00:00:00.000Z" },
      { rolesSnapshot: ["viewer"] },
    ];
    for (const [index, override] of cases.entries()) {
      const store = createInMemoryFeishuStore();
      const api = controller();
      if (override && "rolesSnapshot" in override) {
        const valid = await bind(store);
        store.getUserBindingByFeishu = vi.fn(async () => ({ ...valid, ...override })) as never;
      } else if (override) {
        await bind(store, override);
      }
      await store.enqueueInboundEvent(event({ eventId: `evt_${index}` }));
      const worker = new FeishuInboxWorker({
        store,
        controller: api,
        bindingService: { consumeBindingCodeHash: vi.fn() },
        config,
        now: () => new Date("2026-07-21T00:01:00.000Z"),
      });
      await worker.runOnce();
      expect(api.createMessageRun).not.toHaveBeenCalled();
      expect(await store.getOutbox(feishuOutboxIdForEvent(`evt_${index}`))).toMatchObject({ operation: "reply_text" });
    }
  });

  it("rate limits ordinary messages before creating a second run", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    await bind(store);
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });
    await store.enqueueInboundEvent(event());
    await worker.runOnce();
    await store.enqueueInboundEvent(event({ eventId: "evt_2", messageId: "om_2" }));
    await worker.runOnce();

    expect(api.createMessageRun).toHaveBeenCalledTimes(1);
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_2"))).toMatchObject({ operation: "reply_text" });
  });

  it("does not consume another rate-limit slot when retrying the same event", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    api.createMessageRun.mockRejectedValueOnce(new Error("temporary failure"));
    await bind(store);
    let current = new Date("2026-07-21T00:01:00.000Z");
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => current,
    });
    await store.enqueueInboundEvent(event());

    await worker.runOnce();
    current = new Date("2026-07-21T00:01:02.000Z");
    await worker.runOnce();
    await store.updateConversation(
      { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" },
      { activeRunId: null, updatedAt: current.toISOString() }
    );
    await store.enqueueInboundEvent(event({
      eventId: "evt_2",
      messageId: "om_2",
    }));
    await worker.runOnce();

    expect(api.createMessageRun).toHaveBeenCalledTimes(2);
    expect(await store.getInboundEvent("evt_1")).toMatchObject({ status: "done" });
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_2"))).toMatchObject({
      operation: "reply_text",
      payload: { text: expect.stringContaining("请求过于频繁") },
    });
  });

  it("returns a friendly reply when the controller reports an active run", async () => {
    const store = createInMemoryFeishuStore();
    const api = controller();
    api.createMessageRun.mockResolvedValueOnce({ status: 409, body: { error: "run_in_progress" } } as never);
    await bind(store);
    await store.enqueueInboundEvent(event());
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_1"))).toMatchObject({
      payload: { text: expect.stringContaining("正在处理") },
    });
  });

  it("uses a generic response and limits failed bind attempts per Feishu identity", async () => {
    const store = createInMemoryFeishuStore();
    const consumeBindingCodeHash = vi.fn(async () => {
      throw new Error("binding rejected");
    });
    const worker = new FeishuInboxWorker({
      store,
      controller: controller(),
      bindingService: { consumeBindingCodeHash },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });
    for (let i = 1; i <= 3; i += 1) {
      await store.enqueueInboundEvent(event({
        eventId: `evt_${i}`,
        messageId: `om_${i}`,
        payload: { kind: "bind", codeHash: "a".repeat(64) },
      }));
      await worker.runOnce();
    }

    expect(consumeBindingCodeHash).toHaveBeenCalledTimes(2);
    for (let i = 1; i <= 3; i += 1) {
      const outbox = await store.getOutbox(feishuOutboxIdForEvent(`evt_${i}`));
      expect(outbox?.payload).toEqual({ text: "绑定码无效或已过期，请在 Rainbond 控制台重新生成。" });
      expect(JSON.stringify(outbox)).not.toContain("RB-AAAA-BBBB");
    }
  });

  it("treats a retried bind event as success after the atomic binding already exists", async () => {
    const store = createInMemoryFeishuStore();
    await bind(store);
    await store.enqueueInboundEvent(event({ payload: { kind: "bind", codeHash: "a".repeat(64) } }));
    const consumeBindingCodeHash = vi.fn();
    const worker = new FeishuInboxWorker({
      store,
      controller: controller(),
      bindingService: { consumeBindingCodeHash },
      config,
      now: () => new Date("2026-07-21T00:01:00.000Z"),
    });

    await worker.runOnce();

    expect(consumeBindingCodeHash).not.toHaveBeenCalled();
    expect(await store.getOutbox(feishuOutboxIdForEvent("evt_1"))).toMatchObject({
      payload: { text: expect.stringContaining("绑定成功") },
    });
  });

  it("releases failed events with bounded errors and stops leasing after max attempts", async () => {
    const store = createInMemoryFeishuStore();
    await bind(store);
    await store.enqueueInboundEvent(event());
    const api = controller();
    api.createSession.mockRejectedValue(new Error("secret token and user text status"));
    let time = Date.parse("2026-07-21T00:01:00.000Z");
    const worker = new FeishuInboxWorker({
      store,
      controller: api,
      bindingService: { consumeBindingCodeHash: vi.fn() },
      config,
      now: () => new Date(time),
    });

    for (let i = 0; i < config.maxAttempts + 1; i += 1) {
      await worker.runOnce();
      time += 60_000;
    }

    const persisted = await store.getInboundEvent("evt_1");
    expect(persisted).toMatchObject({ status: "failed", attempts: config.maxAttempts });
    expect(persisted?.lastError).toBe("feishu_inbox_processing_failed");
    expect(api.createSession).toHaveBeenCalledTimes(config.maxAttempts);
  });
});
