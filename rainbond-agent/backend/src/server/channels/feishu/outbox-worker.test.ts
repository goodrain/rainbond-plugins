// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createInMemoryFeishuStore, type FeishuOutboxRecord } from "../../stores/feishu-store.js";
import { FeishuApiError } from "./cardkit-adapter.js";
import { FeishuOutboxWorker, attachFeishuOutboxLifecycle } from "./outbox-worker.js";

const config = {
  enabled: true,
  appId: "cli_app",
  appSecret: "never-log",
  bindingCodeTtlMs: 600_000,
  identitySnapshotTtlMs: 86_400_000,
  cardUpdateIntervalMs: 500,
  inboxWorkerConcurrency: 2,
  outboxWorkerConcurrency: 2,
  maxAttempts: 2,
  bindingCodeRateLimitPerMinute: 3,
  bindAttemptLimitPerTenMinutes: 5,
  messageRateLimitPerMinute: 10,
};

function record(overrides: Partial<FeishuOutboxRecord> = {}): FeishuOutboxRecord {
  return {
    outboxId: "outbox-1",
    dedupeKey: "reply-1",
    operation: "reply_text",
    target: { chatId: "oc_1", messageId: "om_in" },
    payload: { text: "safe reply" },
    sequence: 0,
    status: "pending",
    attempts: 0,
    availableAt: "2026-07-21T08:00:00.000Z",
    createdAt: "2026-07-21T08:00:00.000Z",
    updatedAt: "2026-07-21T08:00:00.000Z",
    ...overrides,
  };
}

describe("FeishuOutboxWorker", () => {
  it("delivers a proactive scheduled-task card to a group chat", async () => {
    const store = createInMemoryFeishuStore();
    const card = { schema: "2.0", body: { elements: [] } };
    await store.enqueueOutbox(record({
      operation: "send_card",
      target: { chatId: "oc_group_1" },
      payload: { card, scheduled_task_run_id: "tr-1" },
    }));
    const adapter = {
      replyText: vi.fn(),
      sendCardToChat: vi.fn(async () => ({ messageId: "om_task" })),
      createCard: vi.fn(),
      sendCardReference: vi.fn(),
      updateCard: vi.fn(),
    };
    const onDelivered = vi.fn(async () => undefined);
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
      onDelivered,
    });

    await worker.runOnce();

    expect(adapter.sendCardToChat).toHaveBeenCalledWith({
      chatId: "oc_group_1",
      requestId: "outbox-1",
      card,
    });
    await expect(store.getOutbox("outbox-1")).resolves.toMatchObject({
      status: "sent",
    });
    expect(onDelivered).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "send_card" }),
      "2026-07-21T08:00:01.000Z"
    );
  });
  it("delivers a durable interactive reply card", async () => {
    const store = createInMemoryFeishuStore();
    const card = { schema: "2.0", body: { elements: [] } };
    await store.enqueueOutbox(record({
      operation: "reply_card",
      payload: { card, session_id: "session-1" },
    }));
    const adapter = {
      replyText: vi.fn(),
      replyCard: vi.fn(async () => ({ messageId: "om_clear_card" })),
      createCard: vi.fn(),
      sendCardReference: vi.fn(),
      updateCard: vi.fn(),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
    });

    await worker.runOnce();

    expect(adapter.replyCard).toHaveBeenCalledWith({
      chatId: "oc_1",
      messageId: "om_in",
      requestId: "outbox-1",
      card,
    });
    await expect(store.getOutbox("outbox-1")).resolves.toMatchObject({
      status: "sent",
    });
  });

  it("sends persisted text and card operations and records card ids before updates", async () => {
    const store = createInMemoryFeishuStore();
    await store.createConversation({
      tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1", sessionId: "session-1",
      cardSequence: 0, lastEventSequence: 0,
      createdAt: "2026-07-21T08:00:00.000Z", updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record());
    await store.startConversationRun({
      key: { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" },
      runId: "run-1",
      record: record({
        outboxId: "outbox-card", dedupeKey: "card:session-1:run-1:create", operation: "create_card",
        target: { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1", sessionId: "session-1", runId: "run-1" },
        payload: { content: "正在思考...", answer: "", tools: [], terminal: false, status: "thinking" },
      }),
    });
    const adapter = {
      replyText: vi.fn(async () => ({ messageId: "om_reply" })),
      createCard: vi.fn(async () => ({ cardId: "card_1" })),
      sendCardReference: vi.fn(async () => ({ messageId: "om_card" })),
      updateCard: vi.fn(async () => undefined),
    };
    const worker = new FeishuOutboxWorker({ store, adapter, config, now: () => new Date("2026-07-21T08:00:01.000Z") });

    expect(await worker.runOnce()).toBe(2);
    expect(adapter.replyText).toHaveBeenCalledWith(expect.objectContaining({ chatId: "oc_1", text: "safe reply" }));
    expect(adapter.createCard).toHaveBeenCalled();
    expect(adapter.sendCardReference).toHaveBeenCalledWith(expect.objectContaining({
      cardId: "card_1",
      requestId: "outbox-card",
    }));
    expect(await store.getConversation({ tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" }))
      .toMatchObject({ cardId: "card_1", messageId: "om_card" });
  });

  it("retries bounded failures without logging payloads and stops after max attempts", async () => {
    const store = createInMemoryFeishuStore();
    await store.enqueueOutbox(record({ payload: { text: "private chat text" } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const adapter = {
      replyText: vi.fn(async () => { throw new Error("secret token private chat text"); }),
      createCard: vi.fn(), sendCardReference: vi.fn(), updateCard: vi.fn(),
    };
    let now = Date.parse("2026-07-21T08:00:00.000Z");
    const worker = new FeishuOutboxWorker({ store, adapter, config, now: () => new Date(now) });

    await worker.runOnce();
    now += 2_000;
    await worker.runOnce();
    now += 60_000;
    await worker.runOnce();

    expect(adapter.replyText).toHaveBeenCalledTimes(2);
    expect(await store.getOutbox("outbox-1")).toMatchObject({ status: "failed", attempts: 2 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private chat text");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret token");
    warn.mockRestore();
  });

  it("persists and logs only the sanitized Feishu API error code", async () => {
    const store = createInMemoryFeishuStore();
    await store.enqueueOutbox(record({ payload: { text: "private chat text" } }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const adapter = {
      replyText: vi.fn(async () => {
        throw new FeishuApiError("message_reply", 230001);
      }),
      createCard: vi.fn(),
      sendCardReference: vi.fn(),
      updateCard: vi.fn(),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:00.000Z"),
    });

    await worker.runOnce();

    expect(await store.getOutbox("outbox-1")).toMatchObject({
      status: "failed",
      attempts: 1,
      lastError: "feishu_api_230001",
    });
    expect(warn).toHaveBeenCalledWith(
      "[feishu] outbox delivery failed",
      expect.objectContaining({
        errorCode: "feishu_api_230001",
        apiOperation: "message_reply",
      })
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private chat text");
    warn.mockRestore();
  });

  it("persists cardId before send and does not recreate a card after a send timeout", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key, sessionId: "session-1", cardSequence: 0, lastEventSequence: 0,
      createdAt: "2026-07-21T08:00:00.000Z", updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.startConversationRun({
      key, runId: "run-1",
      record: record({
        outboxId: "outbox-card", dedupeKey: "card:session-1:run-1:create", operation: "create_card",
        target: { ...key, sessionId: "session-1", runId: "run-1" },
        payload: { content: "正在思考...", answer: "", tools: [], terminal: false, status: "thinking" },
      }),
    });
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(async () => ({ cardId: "card_1" })),
      sendCardReference: vi.fn()
        .mockRejectedValueOnce(new Error("timeout"))
        .mockResolvedValueOnce({ messageId: "om_card" }),
      updateCard: vi.fn(),
    };
    let now = Date.parse("2026-07-21T08:00:00.000Z");
    const worker = new FeishuOutboxWorker({ store, adapter, config, now: () => new Date(now) });

    await worker.runOnce();
    expect(await store.getConversation(key)).toMatchObject({ cardId: "card_1" });
    now += 2_000;
    await worker.runOnce();

    expect(adapter.createCard).toHaveBeenCalledOnce();
    expect(adapter.sendCardReference).toHaveBeenCalledTimes(2);
    expect(await store.getConversation(key)).toMatchObject({ cardId: "card_1", messageId: "om_card" });
    expect(await store.getOutbox("outbox-card")).toMatchObject({ status: "sent" });
  });

  it("forwards the collapsible layout when replacing an active card", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card_1",
      messageId: "om_1",
      cardSequence: 1,
      lastEventSequence: 1,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "replace-diagnostic-card",
      dedupeKey: "card:session-1:run-1:event:2",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "| 检查项 | 诊断详情 |\n| --- | --- |\n| Pod | failed |",
        summary: "Rainbond 助手已完成诊断",
        collapsible: true,
        replace_card: true,
        terminal: false,
      },
      sequence: 2,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(),
      sendCardReference: vi.fn(),
      updateCard: vi.fn(async () => undefined),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
    });

    await worker.runOnce();

    expect(adapter.updateCard).toHaveBeenCalledWith({
      cardId: "card_1",
      sequence: 2,
      requestId: "replace-diagnostic-card",
      content: "| 检查项 | 诊断详情 |\n| --- | --- |\n| Pod | failed |",
      terminal: false,
      summary: "Rainbond 助手已完成诊断",
      replaceCard: true,
      collapsible: true,
      approval: undefined,
    });
  });

  it("rotates a closed approval card before continuing streamed output", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card_approval",
      messageId: "om_approval",
      cardSequence: 1,
      lastEventSequence: 2,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "rotate-card",
      dedupeKey: "card:session-1:run-1:event:2",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "**正在处理**\n\n正在继续执行。",
        summary: "Rainbond 助手正在处理",
        rotate_card: true,
        terminal: false,
        settled_card_content: "**审批已通过**\n\n**审批内容**\n更新组件副本数",
        settled_card_summary: "Rainbond 助手审批已通过",
      },
      sequence: 2,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(async () => ({ cardId: "card_stream" })),
      sendCardReference: vi.fn(async () => ({ messageId: "om_stream" })),
      updateCard: vi.fn(),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
    });

    await worker.runOnce();

    expect(adapter.updateCard).toHaveBeenCalledWith({
      cardId: "card_approval",
      sequence: 2,
      requestId: "rotate-card:settle",
      content: "**审批已通过**\n\n**审批内容**\n更新组件副本数",
      terminal: true,
      summary: "Rainbond 助手审批已通过",
      replaceCard: true,
    });
    expect(adapter.createCard).toHaveBeenCalledWith({
      content: "**正在处理**\n\n正在继续执行。",
    });
    expect(adapter.sendCardReference).toHaveBeenCalledWith(expect.objectContaining({
      cardId: "card_stream",
      requestId: "rotate-card",
    }));
    expect(await store.getConversation(key)).toMatchObject({
      cardId: "card_stream",
      messageId: "om_stream",
      activeRunId: "run-1",
    });
    expect(await store.getOutbox("rotate-card")).toMatchObject({ status: "sent" });
  });

  it("includes a following approval when rotating to a replacement card", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card_approval_1",
      messageId: "om_approval_1",
      cardSequence: 2,
      lastEventSequence: 3,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "rotate-next-approval",
      dedupeKey: "card:session-1:run-1:event:3",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "**等待审批**\n\n修改第二个组件",
        summary: "Rainbond 助手等待审批",
        rotate_card: true,
        replace_card: true,
        terminal: false,
        approval: {
          approval_id: "ap_2",
          risk: "high",
          description: "修改第二个组件",
        },
      },
      sequence: 3,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(async () => ({ cardId: "card_approval_2" })),
      sendCardReference: vi.fn(async () => ({ messageId: "om_approval_2" })),
      updateCard: vi.fn(),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
    });

    await worker.runOnce();

    expect(adapter.createCard).toHaveBeenCalledWith({
      content: "**等待审批**\n\n修改第二个组件",
      approval: { approvalId: "ap_2", risk: "high" },
      summary: "Rainbond 助手等待审批",
    });
    expect(await store.getConversation(key)).toMatchObject({
      cardId: "card_approval_2",
      messageId: "om_approval_2",
      activeRunId: "run-1",
    });
  });

  it("does not recreate a replacement card when sending it is retried", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card_approval",
      messageId: "om_approval",
      cardSequence: 1,
      lastEventSequence: 2,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "rotate-card",
      dedupeKey: "card:session-1:run-1:event:2",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "继续执行",
        summary: "Rainbond 助手正在处理",
        rotate_card: true,
        terminal: false,
      },
      sequence: 2,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(async () => ({ cardId: "card_stream" })),
      sendCardReference: vi.fn()
        .mockRejectedValueOnce(new Error("timeout"))
        .mockResolvedValueOnce({ messageId: "om_stream" }),
      updateCard: vi.fn(),
    };
    let now = Date.parse("2026-07-21T08:00:00.000Z");
    const worker = new FeishuOutboxWorker({ store, adapter, config, now: () => new Date(now) });

    await worker.runOnce();
    now += 2_000;
    await worker.runOnce();

    expect(adapter.createCard).toHaveBeenCalledOnce();
    expect(adapter.sendCardReference).toHaveBeenCalledTimes(2);
    expect(await store.getConversation(key)).toMatchObject({
      cardId: "card_stream",
      messageId: "om_stream",
    });
  });

  it("creates a closed replacement card and releases the run for an immediate failure", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card_approval",
      messageId: "om_approval",
      cardSequence: 2,
      lastEventSequence: 4,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "rotate-terminal",
      dedupeKey: "card:session-1:run-1:event:4",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "**执行失败**\n\nrainbond_kube_patch_resource: error",
        summary: "Rainbond 助手执行已结束",
        rotate_card: true,
        terminal: true,
      },
      sequence: 3,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(async () => ({ cardId: "card_failed" })),
      sendCardReference: vi.fn(async () => ({ messageId: "om_failed" })),
      updateCard: vi.fn(),
    };
    const worker = new FeishuOutboxWorker({
      store,
      adapter,
      config,
      now: () => new Date("2026-07-21T08:00:01.000Z"),
    });

    await worker.runOnce();

    expect(adapter.createCard).toHaveBeenCalledWith({
      content: "**执行失败**\n\nrainbond_kube_patch_resource: error",
      terminal: true,
      summary: "Rainbond 助手执行已结束",
    });
    expect(await store.getConversation(key)).toMatchObject({
      cardId: "card_failed",
      messageId: "om_failed",
      activeRunId: undefined,
    });
    expect(await store.getOutbox("rotate-terminal")).toMatchObject({ status: "sent" });
  });

  it("starts only after listen and stops on close", () => {
    const listeners = new Map<string, () => void>();
    const worker = { start: vi.fn(), stop: vi.fn() };
    attachFeishuOutboxLifecycle({ once: (name, listener) => listeners.set(name, listener) }, worker);
    expect(worker.start).not.toHaveBeenCalled();
    listeners.get("listening")?.();
    expect(worker.start).toHaveBeenCalledOnce();
    listeners.get("close")?.();
    expect(worker.stop).toHaveBeenCalledOnce();
  });

  it("releases the conversation when a terminal card update exhausts retries", async () => {
    const store = createInMemoryFeishuStore();
    const key = { tenantKey: "tenant-1", openId: "ou_1", chatId: "oc_1" };
    await store.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardId: "card-1",
      messageId: "om-card",
      cardSequence: 1,
      lastEventSequence: 2,
      createdAt: "2026-07-21T08:00:00.000Z",
      updatedAt: "2026-07-21T08:00:00.000Z",
    });
    await store.enqueueOutbox(record({
      outboxId: "terminal-update",
      dedupeKey: "card:session-1:run-1:event:2",
      operation: "update_card",
      target: { ...key, sessionId: "session-1", runId: "run-1" },
      payload: {
        content: "final",
        summary: "done",
        answer: "final",
        tools: [],
        terminal: true,
        status: "done",
      },
      sequence: 1,
    }));
    const adapter = {
      replyText: vi.fn(),
      createCard: vi.fn(),
      sendCardReference: vi.fn(),
      updateCard: vi.fn(async () => { throw new Error("permanent failure"); }),
    };
    let now = Date.parse("2026-07-21T08:00:00.000Z");
    const worker = new FeishuOutboxWorker({ store, adapter, config, now: () => new Date(now) });

    await worker.runOnce();
    now += 2_000;
    await worker.runOnce();

    expect(await store.getOutbox("terminal-update")).toMatchObject({
      status: "sent",
      attempts: config.maxAttempts,
      lastError: "feishu_outbox_attempts_exhausted",
    });
    expect(await store.getConversation(key)).toMatchObject({ activeRunId: undefined });
  });
});
