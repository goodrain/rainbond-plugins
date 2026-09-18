// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { BlockEventSequenceAllocator } from "../../../src/server/events/event-sequence-allocator.js";
import { PersistedEventPublisher } from "../../../src/server/events/persisted-event-publisher.js";
import { createSseBroker } from "../../../src/server/events/sse-broker.js";
import { RecoverableRunResumer } from "../../../src/server/runtime/run-resumer.js";
import { CopilotApprovalService } from "../../../src/server/services/copilot-approval-service.js";
import {
  createApprovalRecord,
  createInMemoryApprovalStore,
} from "../../../src/server/stores/approval-store.js";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store.js";
import { createInMemoryRunStore, createRunRecord } from "../../../src/server/stores/run-store.js";
import {
  createInMemorySessionStore,
  createSessionRecord,
} from "../../../src/server/stores/session-store.js";

describe("approval resume recovery", () => {
  it("keeps renewing the lease while a resumed action is still running", async () => {
    const approvalStore = createInMemoryApprovalStore();
    const runStore = createInMemoryRunStore();
    const sessionStore = createInMemorySessionStore();
    const eventStore = createInMemoryEventStore();
    const broker = createSseBroker(eventStore);
    const eventPublisher = new PersistedEventPublisher(broker);
    await approvalStore.create(
      createApprovalRecord({
        approvalId: "ap-long-wait",
        tenantId: "shared",
        sessionId: "cs-long-wait",
        runId: "run-long-wait",
        skillId: "rainbond_kube_patch_resource",
        description: "patch then wait",
        risk: "medium",
        requestedBy: "u-1",
        status: "approved",
        resumeState: "ready",
        resumeAttempts: 0,
      })
    );

    let finishResume: (() => void) | undefined;
    const fallback = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishResume = () => resolve(true);
        })
    );
    const renew = vi.spyOn(approvalStore, "renewResumeLease");
    const service = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer: new RecoverableRunResumer(fallback),
      resumeLeaseMs: 5_000,
      resumeHeartbeatMs: 10,
    });

    const recovering = service.recoverResumableApprovals();
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(renew).toHaveBeenCalled());
    finishResume?.();

    await expect(recovering).resolves.toBe(1);
    await expect(
      approvalStore.getById("ap-long-wait", "shared")
    ).resolves.toMatchObject({ resumeState: "completed", resumeAttempts: 1 });
  });

  it("leases a persisted scheduled-task approval to only one recovering replica", async () => {
    const approvalStore = createInMemoryApprovalStore();
    const runStore = createInMemoryRunStore();
    const sessionStore = createInMemorySessionStore();
    const eventStore = createInMemoryEventStore();
    const broker = createSseBroker(eventStore);
    const eventPublisher = new PersistedEventPublisher(
      broker,
      undefined,
      undefined,
      new BlockEventSequenceAllocator(eventStore, { blockSize: 16 })
    );
    await runStore.create(
      createRunRecord({
        runId: "run-scheduled",
        tenantId: "shared",
        sessionId: "cs-scheduled",
        status: "running",
      })
    );
    await approvalStore.create(
      createApprovalRecord({
        approvalId: "ap-scheduled",
        tenantId: "shared",
        sessionId: "cs-scheduled",
        runId: "run-scheduled",
        skillId: "rainbond_update_component",
        description: "update component",
        risk: "medium",
        requestedBy: "scheduled:run-scheduled",
        source: "scheduled_task",
        status: "approved",
        decisionSource: "scheduled_policy",
        resumeState: "ready",
        resumeAttempts: 0,
      })
    );

    const fallback = vi.fn(async () => {
      const run = await runStore.getById("run-scheduled", "shared");
      if (run) await runStore.update({ ...run, status: "completed" });
      return true;
    });
    const makeService = (resumeOwner: string) =>
      new CopilotApprovalService({
        approvalStore,
        runStore,
        sessionStore,
        eventPublisher,
        broker,
        runResumer: new RecoverableRunResumer(fallback),
        resumeOwner,
      });

    const recovered = await Promise.all([
      makeService("replica-1").recoverResumableApprovals(),
      makeService("replica-2").recoverResumableApprovals(),
    ]);

    expect(recovered.reduce((sum, value) => sum + value, 0)).toBe(1);
    expect(fallback).toHaveBeenCalledTimes(1);
    await expect(
      approvalStore.getById("ap-scheduled", "shared")
    ).resolves.toMatchObject({
      resumeState: "completed",
      resumeAttempts: 1,
      decisionSource: "scheduled_policy",
    });
    await expect(
      runStore.getById("run-scheduled", "shared")
    ).resolves.toMatchObject({ status: "completed" });
  });

  it("clears stale approval continuation after terminal resume failure", async () => {
    const approvalStore = createInMemoryApprovalStore();
    const runStore = createInMemoryRunStore();
    const sessionStore = createInMemorySessionStore();
    const eventStore = createInMemoryEventStore();
    const broker = createSseBroker(eventStore);
    const eventPublisher = new PersistedEventPublisher(
      broker,
      undefined,
      undefined,
      new BlockEventSequenceAllocator(eventStore, { blockSize: 16 })
    );
    const pendingAction = {
      toolName: "kubernetes_remove_label",
      toolCallId: "call-feishu",
      requiresApproval: true,
      risk: "high" as const,
      arguments: { name: "demo" },
    };
    const continuationMessages = [
      { role: "user" as const, content: "remove label" },
      {
        role: "assistant" as const,
        content: null,
        tool_calls: [
          {
            id: "call-feishu",
            type: "function" as const,
            function: {
              name: "kubernetes_remove_label",
              arguments: '{"name":"demo"}',
            },
          },
        ],
      },
    ];
    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs-feishu",
        tenantId: "shared",
        userId: "feishu-user",
        channel: "feishu",
        conversationKey: "cli:shared:chat",
        sourceSystem: "feishu",
        latestRunId: "run-feishu",
        pendingWorkflowAction: pendingAction,
        pendingLlmContinuation: {
          iteration: 1,
          messages: continuationMessages,
        },
        priorTurnMessages: continuationMessages,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run-feishu",
        tenantId: "shared",
        sessionId: "cs-feishu",
        status: "waiting_approval",
      })
    );
    await approvalStore.create(
      createApprovalRecord({
        approvalId: "ap-feishu",
        tenantId: "shared",
        sessionId: "cs-feishu",
        runId: "run-feishu",
        skillId: "kubernetes_remove_label",
        description: "remove label",
        risk: "high",
        requestedBy: "feishu-user",
        source: "feishu",
        status: "approved",
        decisionSource: "feishu_once",
        resumeState: "ready",
        resumeAttempts: 0,
      })
    );
    const service = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer: new RecoverableRunResumer(async () => {
        throw new Error("Session not found");
      }),
      resumeMaxAttempts: 1,
    });

    await expect(service.recoverResumableApprovals()).resolves.toBe(0);

    await expect(runStore.getById("run-feishu", "shared")).resolves.toMatchObject({
      status: "failed",
      errorMessage: "Session not found",
    });
    const repaired = await sessionStore.getById("cs-feishu", "shared");
    expect(repaired?.pendingWorkflowAction).toBeUndefined();
    expect(repaired?.pendingLlmContinuation).toBeUndefined();
    expect(repaired?.priorTurnMessages).toEqual([
      { role: "user", content: "remove label" },
    ]);
  });
});
