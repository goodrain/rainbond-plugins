// @vitest-environment node
import type * as Lark from "@larksuiteoapi/node-sdk";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryFeishuStore } from "../../stores/feishu-store.js";
import {
  registerFeishuEventDispatcher,
  type FeishuMessageReceiveHandler,
} from "./event-dispatcher.js";

const APP_ID = "cli_0123456789abcdef";
const NOW = new Date("2026-07-21T08:00:00.000Z");

function validEvent(overrides: Record<string, unknown> = {}) {
  return {
    event_id: "event-1",
    event_type: "im.message.receive_v1",
    app_id: APP_ID,
    tenant_key: "tenant-1",
    sender: {
      sender_id: { open_id: "ou_user_1" },
      sender_type: "user",
      tenant_key: "tenant-1",
    },
    message: {
      message_id: "om_message_1",
      create_time: "1784620800000",
      chat_id: "oc_chat_1",
      chat_type: "p2p",
      message_type: "text",
      content: JSON.stringify({ text: "  查看应用状态 \n", ignored: "not-persisted" }),
    },
    ignored_top_level: "not-persisted",
    ...overrides,
  };
}

function captureHandler() {
  let handler: FeishuMessageReceiveHandler | undefined;
  let cardHandler: ((raw: unknown) => Promise<unknown>) | undefined;
  const eventDispatcher = {
    register(handles: Pick<Lark.EventHandles, "im.message.receive_v1"> & Record<string, any>) {
      handler = handles["im.message.receive_v1"] || handler;
      cardHandler = handles["card.action.trigger"] || cardHandler;
      return this;
    },
  };
  return {
    eventDispatcher,
    getHandler: () => handler!,
    getCardHandler: () => cardHandler!,
  };
}

describe("Feishu event dispatcher", () => {
  it("accepts only mentioned group messages and strips the bot mention placeholder", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({ appId: APP_ID, store, eventDispatcher: captured.eventDispatcher, now: () => NOW });
    await captured.getHandler()(validEvent({
      message: {
        ...validEvent().message,
        chat_type: "group",
        mentions: [{ key: "@_user_1" }],
        content: JSON.stringify({ text: "@_user_1 查看团队" }),
      },
    }) as never);
    await expect(store.getInboundEvent("event-1")).resolves.toMatchObject({
      payload: { kind: "message", text: "查看团队", chatType: "group" },
    });

    await captured.getHandler()(validEvent({
      event_id: "event-unmentioned",
      message: { ...validEvent().message, chat_type: "group" },
    }) as never);
    await expect(store.getInboundEvent("event-unmentioned")).resolves.toBeNull();
  });

  it("registers group enable and never persists a group binding code", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({ appId: APP_ID, store, eventDispatcher: captured.eventDispatcher, now: () => NOW });
    const groupMessage = (eventId: string, text: string) => validEvent({
      event_id: eventId,
      message: {
        ...validEvent().message,
        message_id: `message-${eventId}`,
        chat_type: "group",
        mentions: [{ key: "@_user_1" }],
        content: JSON.stringify({ text: `@_user_1 ${text}` }),
      },
    });
    await captured.getHandler()(groupMessage("group-enable", "/enable-group") as never);
    await captured.getHandler()(groupMessage("group-bind", "/bind RB-AAAA-BBBB") as never);
    await expect(store.getInboundEvent("group-enable")).resolves.toMatchObject({ payload: { kind: "group_enable" } });
    const bind = await store.getInboundEvent("group-bind");
    expect(bind?.payload).toEqual({ kind: "group_bind_forbidden", chatType: "group" });
    expect(JSON.stringify(bind)).not.toContain("RB-AAAA-BBBB");
  });
  it("persists a minimal validated p2p user text event before acknowledging", async () => {
    const store = createInMemoryFeishuStore();
    const enqueue = vi.spyOn(store, "enqueueInboundEvent");
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await expect(captured.getHandler()(validEvent() as never)).resolves.toBeUndefined();

    expect(enqueue).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledWith({
      appId: APP_ID,
      eventId: "event-1",
      eventType: "im.message.receive_v1",
      tenantKey: "tenant-1",
      openId: "ou_user_1",
      chatId: "oc_chat_1",
      messageId: "om_message_1",
      payload: { kind: "message", text: "查看应用状态" },
      status: "pending",
      attempts: 0,
      availableAt: NOW.toISOString(),
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
  });

  it("does not acknowledge when durable inbox persistence fails", async () => {
    const store = createInMemoryFeishuStore();
    store.enqueueInboundEvent = vi.fn(async () => {
      throw new Error("durable inbox unavailable");
    });
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await expect(captured.getHandler()(validEvent() as never)).rejects.toThrow(
      "durable inbox unavailable"
    );
  });

  it("acknowledges duplicate event ids while the store keeps one inbox row", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getHandler()(validEvent() as never);
    await expect(captured.getHandler()(validEvent() as never)).resolves.toBeUndefined();

    await expect(store.getInboundEvent("event-1")).resolves.toMatchObject({
      eventId: "event-1",
      payload: { kind: "message", text: "查看应用状态" },
    });
  });

  it("persists only a hash for binding commands", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getHandler()(
      validEvent({
        message: {
          ...validEvent().message,
          content: JSON.stringify({ text: "/bind RB-AAAA-BBBB" }),
        },
      }) as never
    );

    const persisted = await store.getInboundEvent("event-1");
    expect(persisted?.payload).toEqual({
      kind: "bind",
      codeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(persisted)).not.toContain("RB-AAAA-BBBB");
  });

  it("persists an exact /clear command without forwarding it to the model", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getHandler()(
      validEvent({
        message: {
          ...validEvent().message,
          content: JSON.stringify({ text: "  /CLEAR  " }),
        },
      }) as never
    );

    await expect(store.getInboundEvent("event-1")).resolves.toMatchObject({
      payload: { kind: "clear_request" },
    });
  });

  it("does not persist malformed binding command text", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getHandler()(
      validEvent({
        message: {
          ...validEvent().message,
          content: JSON.stringify({ text: "/bind RB-RAW-SECRET" }),
        },
      }) as never
    );

    const persisted = await store.getInboundEvent("event-1");
    expect(persisted?.payload).toEqual({ kind: "bind_invalid" });
    expect(JSON.stringify(persisted)).not.toContain("RB-RAW-SECRET");
  });

  it.each([
    ["wrong app", { app_id: "cli_ffffffffffffffff" }],
    ["wrong event type", { event_type: "im.message.recalled_v1" }],
    ["group chat", { message: { ...validEvent().message, chat_type: "group" } }],
    ["bot sender", { sender: { ...validEvent().sender, sender_type: "app" } }],
    ["image", { message: { ...validEvent().message, message_type: "image" } }],
    ["missing open id", { sender: { sender_type: "user", sender_id: {} } }],
    ["malformed content", { message: { ...validEvent().message, content: "{" } }],
    ["non-text content", { message: { ...validEvent().message, content: "{}" } }],
    [
      "blank text",
      { message: { ...validEvent().message, content: JSON.stringify({ text: "   " }) } },
    ],
    [
      "oversized text",
      { message: { ...validEvent().message, content: JSON.stringify({ text: "x".repeat(8001) }) } },
    ],
  ])("ignores unsupported or malformed %s events", async (_name, overrides) => {
    const store = createInMemoryFeishuStore();
    const enqueue = vi.spyOn(store, "enqueueInboundEvent");
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await expect(
      captured.getHandler()(validEvent(overrides as Record<string, unknown>) as never)
    ).resolves.toBeUndefined();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("persists a minimal approval card action without callback tokens", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });
    const callbackCard = await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      token: "callback-token-never-persist",
      context: {
        open_message_id: "om_card_1",
        open_chat_id: "oc_chat_1",
      },
      operator: { open_id: "ou_user_1" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "approve_once",
          approval_id: "ap_123",
        },
      },
    });
    expect(callbackCard).toEqual({
      toast: { type: "info", content: "审批请求已提交，正在处理" },
    });

    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted[0]).toMatchObject({
      eventType: "card.action.trigger",
      tenantKey: "tenant-1",
      openId: "ou_user_1",
      chatId: "oc_chat_1",
      messageId: "om_card_1",
      payload: {
        kind: "approval_action",
        approvalId: "ap_123",
        decision: "approved",
      },
    });
    expect(JSON.stringify(persisted)).not.toContain("callback-token-never-persist");
  });

  it("keeps the approval card actionable when another member clicks it", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    const approvalActionPreflight = vi.fn(async () => ({
      allowed: false as const,
      code: "approval_actor_mismatch" as const,
    }));
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      approvalActionPreflight,
      now: () => NOW,
    });

    const callback = await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      context: {
        open_message_id: "om_card_1",
        open_chat_id: "oc_chat_1",
      },
      operator: { open_id: "ou_other_member" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "approve_once",
          approval_id: "ap_123",
        },
      },
    });

    expect(approvalActionPreflight).toHaveBeenCalledWith({
      tenantKey: "tenant-1",
      openId: "ou_other_member",
      chatId: "oc_chat_1",
      messageId: "om_card_1",
      approvalId: "ap_123",
    });
    expect(callback).toEqual({
      toast: { type: "error", content: "仅操作发起人可以确认该审批" },
    });
    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted[0]?.payload).toMatchObject({
      kind: "approval_action",
      approvalId: "ap_123",
    });
  });

  it("persists a scheduled-task handoff action and closes the result button", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    const callbackCard = await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      context: {
        open_message_id: "om_task_card",
        open_chat_id: "oc_chat_1",
      },
      operator: { open_id: "ou_user_1" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "scheduled_task_handoff",
          task_run_id: "tr_123",
        },
      },
    });

    expect(callbackCard).toMatchObject({
      toast: { type: "success", content: "正在创建定时任务处置对话" },
      card: { type: "raw", data: { schema: "2.0" } },
    });
    expect(JSON.stringify(callbackCard)).not.toContain("scheduled_task_handoff");
    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted[0]).toMatchObject({
      eventType: "card.action.trigger",
      payload: { kind: "scheduled_task_handoff", taskRunId: "tr_123" },
    });
  });

  it("accepts the SDK-documented top-level card context fallback", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      open_message_id: "om_card_legacy",
      open_chat_id: "oc_chat_legacy",
      operator: { open_id: "ou_user_1" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "reject",
          approval_id: "ap_legacy",
        },
      },
    });

    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted[0]).toMatchObject({
      chatId: "oc_chat_legacy",
      messageId: "om_card_legacy",
      payload: {
        kind: "approval_action",
        approvalId: "ap_legacy",
        decision: "rejected",
      },
    });
  });

  it("persists a scoped clear confirmation and immediately closes its buttons", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    const callbackCard = await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      context: {
        open_message_id: "om_clear_card",
        open_chat_id: "oc_chat_1",
      },
      operator: { open_id: "ou_user_1" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "clear_conversation_confirm",
          session_id: "cs_feishu_old",
        },
      },
    });

    expect(callbackCard).toMatchObject({
      toast: { type: "success", content: "正在清空会话" },
      card: { type: "raw", data: { schema: "2.0" } },
    });
    expect(JSON.stringify(callbackCard)).not.toContain("clear_conversation_confirm");

    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted[0]).toMatchObject({
      eventType: "card.action.trigger",
      tenantKey: "tenant-1",
      openId: "ou_user_1",
      chatId: "oc_chat_1",
      messageId: "om_clear_card",
      payload: {
        kind: "clear_action",
        action: "confirm",
        sessionId: "cs_feishu_old",
      },
    });
  });

  it("ignores removed remember-policy approval actions", async () => {
    const store = createInMemoryFeishuStore();
    const captured = captureHandler();
    registerFeishuEventDispatcher({
      appId: APP_ID,
      store,
      eventDispatcher: captured.eventDispatcher,
      now: () => NOW,
    });

    await captured.getCardHandler()({
      app_id: APP_ID,
      tenant_key: "tenant-1",
      context: {
        open_message_id: "om_card_1",
        open_chat_id: "oc_chat_1",
      },
      operator: { open_id: "ou_user_1" },
      action: {
        tag: "button",
        value: {
          version: 1,
          action: "approve_session_all",
          approval_id: "ap_123",
        },
      },
    });

    const persisted = await store.leaseInboundEvents({
      now: NOW.toISOString(),
      leaseUntil: new Date(NOW.getTime() + 30_000).toISOString(),
      limit: 1,
    });
    expect(persisted).toEqual([]);
  });
});
