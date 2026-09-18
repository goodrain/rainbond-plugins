// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createApprovalRecord,
  createInMemoryApprovalStore,
} from "../../stores/approval-store.js";
import { createEventRecord, createInMemoryEventStore } from "../../stores/event-store.js";
import { createInMemoryFeishuStore } from "../../stores/feishu-store.js";
import { createRunRecord, InMemoryRunStore } from "../../stores/run-store.js";
import {
  createSessionRecord,
  InMemorySessionStore,
} from "../../stores/session-store.js";
import { FeishuCardProjector } from "./card-projector.js";
import {
  attachFeishuCardRecoveryLifecycle,
  FeishuCardRecoveryWorker,
} from "./card-recovery-worker.js";

const timestamp = "2026-07-21T08:00:00.000Z";
const key = { tenantKey: "tenant-1", openId: "ou-1", chatId: "oc-1" };

describe("FeishuCardRecoveryWorker", () => {
  it("replays durable events that were not mirrored into the outbox", async () => {
    const feishuStore = createInMemoryFeishuStore();
    const eventStore = createInMemoryEventStore();
    const approvalStore = createInMemoryApprovalStore();
    const runStore = new InMemoryRunStore();
    const sessionStore = new InMemorySessionStore();
    await feishuStore.createConversation({
      ...key,
      sessionId: "session-1",
      activeRunId: "run-1",
      cardSequence: 0,
      lastEventSequence: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await runStore.create(createRunRecord({
      runId: "run-1",
      tenantId: "shared",
      sessionId: "session-1",
      messageText: "question",
      status: "completed",
      startedAt: timestamp,
      finishedAt: timestamp,
    }));
    await sessionStore.create(createSessionRecord({
      sessionId: "session-1",
      tenantId: "shared",
      userId: "user-1",
      channel: "feishu",
      conversationKey: "app:tenant:chat",
      sourceSystem: "feishu",
      priorTurnMessages: [{ role: "assistant", content: "durable final answer" }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const payload = {
      type: "chat.message.completed",
      tenantId: "shared",
      sessionId: "session-1",
      runId: "run-1",
      sequence: 1,
      timestamp,
      data: { content: "durable final answer" },
    };
    await eventStore.append(createEventRecord({
      tenantId: "shared",
      sessionId: "session-1",
      runId: "run-1",
      sequence: 1,
      eventType: payload.type,
      payload,
      createdAt: timestamp,
    }));
    const projector = new FeishuCardProjector({
      store: feishuStore,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });
    const workerOptions = {
      store: feishuStore,
      eventStore,
      runStore,
      sessionStore,
      approvalStore,
      projector,
    };
    const worker = new FeishuCardRecoveryWorker(workerOptions);

    expect(await worker.runOnce()).toBe(1);
    expect(await feishuStore.getLatestCardOutbox("session-1", "run-1"))
      .toMatchObject({
        operation: "update_card",
        payload: {
          answer: "durable final answer",
          terminal: true,
          status: "done",
        },
      });
  });

  it("reissues a previously sent pending approval card once after restart", async () => {
    const feishuStore = createInMemoryFeishuStore();
    const eventStore = createInMemoryEventStore();
    const approvalStore = createInMemoryApprovalStore();
    const runStore = new InMemoryRunStore();
    const sessionStore = new InMemorySessionStore();
    await feishuStore.createConversation({
      ...key,
      sessionId: "session-approval",
      activeRunId: "run-approval",
      cardId: "card-approval",
      messageId: "message-approval",
      cardSequence: 1,
      lastEventSequence: 5,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await feishuStore.enqueueOutbox({
      outboxId: "outbox-original-approval",
      dedupeKey: "card:session-approval:run-approval:event:5",
      operation: "update_card",
      target: {
        ...key,
        sessionId: "session-approval",
        runId: "run-approval",
      },
      payload: {
        answer: "",
        tools: [],
        status: "waiting_approval",
        terminal: false,
        approval: {
          approval_id: "approval-1",
          risk: "medium",
          description: "移除 Pod 标签",
        },
        replace_card: true,
        content: "等待审批",
        summary: "Rainbond 助手正在处理",
      },
      sequence: 1,
      status: "sent",
      attempts: 1,
      availableAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await runStore.create(createRunRecord({
      runId: "run-approval",
      tenantId: "shared",
      sessionId: "session-approval",
      messageText: "remove label",
      status: "waiting_approval",
      startedAt: timestamp,
    }));
    await approvalStore.create(createApprovalRecord({
      approvalId: "approval-1",
      tenantId: "shared",
      sessionId: "session-approval",
      runId: "run-approval",
      skillId: "rainbond_kube_patch_resource",
      description: "移除 Pod 标签",
      risk: "medium",
      requestedBy: "user-1",
      requestedAt: timestamp,
      source: "feishu",
    }));
    const projector = new FeishuCardProjector({
      store: feishuStore,
      cardUpdateIntervalMs: 500,
      deferNonTerminal: true,
    });
    const workerOptions = {
      store: feishuStore,
      eventStore,
      runStore,
      sessionStore,
      approvalStore,
      projector,
    };
    const worker = new FeishuCardRecoveryWorker(workerOptions);

    expect(await worker.runOnce()).toBe(1);
    expect(await feishuStore.getLatestCardOutbox(
      "session-approval",
      "run-approval"
    )).toMatchObject({
      operation: "update_card",
      sequence: 2,
      status: "pending",
      payload: {
        status: "waiting_approval",
        replace_card: true,
        approval: {
          approval_id: "approval-1",
          risk: "medium",
          description: "移除 Pod 标签",
        },
      },
    });
    expect((await feishuStore.getConversation(key))?.lastEventSequence).toBe(5);

    await projector.project({
      type: "approval.resolved",
      tenantId: "shared",
      sessionId: "session-approval",
      runId: "run-approval",
      sequence: 6,
      timestamp,
      data: {
        approval_id: "approval-1",
        status: "approved",
      },
    });

    expect(await feishuStore.getLatestCardOutbox(
      "session-approval",
      "run-approval"
    )).toMatchObject({
      payload: {
        approval: null,
        rotate_card: true,
        status: "running",
      },
    });
    expect((await feishuStore.getConversation(key))?.lastEventSequence).toBe(6);

    await worker.runOnce();
    expect((await feishuStore.getConversation(key))?.cardSequence).toBe(3);
  });

  it("starts after listen and stops on close", () => {
    const listeners = new Map<string, () => void>();
    const worker = { start: vi.fn(), stop: vi.fn() };
    attachFeishuCardRecoveryLifecycle(
      { once: (name, listener) => listeners.set(name, listener) },
      worker
    );
    listeners.get("listening")?.();
    listeners.get("close")?.();
    expect(worker.start).toHaveBeenCalledOnce();
    expect(worker.stop).toHaveBeenCalledOnce();
  });
});
