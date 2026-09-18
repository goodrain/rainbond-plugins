// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { BlockEventSequenceAllocator } from "../../../src/server/events/event-sequence-allocator";
import { PersistedEventPublisher } from "../../../src/server/events/persisted-event-publisher";
import { createSseBroker } from "../../../src/server/events/sse-broker";
import { InMemoryRunResumer } from "../../../src/server/runtime/run-resumer";
import { CopilotApprovalService } from "../../../src/server/services/copilot-approval-service";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryRunStore, createRunRecord } from "../../../src/server/stores/run-store";
import {
  createInMemorySessionStore,
  createSessionRecord,
} from "../../../src/server/stores/session-store";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

async function wait(ms) {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createTestEventPipeline() {
  const eventStore = createInMemoryEventStore();
  const broker = createSseBroker(eventStore);
  const eventPublisher = new PersistedEventPublisher(
    broker,
    undefined,
    undefined,
    new BlockEventSequenceAllocator(eventStore, { blockSize: 16 })
  );
  return { eventStore, broker, eventPublisher };
}

describe("copilot approval flow", () => {
  it("approves a pending approval and resumes the waiting run", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_123",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_123",
        tenantId: actor.tenantId,
        sessionId: "cs_123",
        messageText: "restart frontend-ui",
        status: "pending",
      })
    );

    runResumer.register(actor.tenantId, "run_123", async ({ runId }) => {
      const currentRun = await runStore.getById(runId, actor.tenantId);
      if (!currentRun) {
        throw new Error("Run not found");
      }

      await runStore.update({
        ...currentRun,
        status: "completed",
        finishedAt: "2026-04-20T12:00:00.000Z",
      });

      await eventPublisher.publish({
        type: "run.status",
        tenantId: actor.tenantId,
        sessionId: currentRun.sessionId,
        runId,
        sequence: 4,
        timestamp: "2026-04-20T12:00:00.000Z",
        data: { status: "done" },
      });
    });

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_123",
      runId: "run_123",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui 会导致短暂中断",
      risk: "high",
    });

    const pendingRun = await runStore.getById("run_123", actor.tenantId);
    expect(pendingRun?.status).toBe("waiting_approval");

    const decision = await controller.decideApproval({
      actor,
      params: { approvalId: approval.approvalId },
      body: { decision: "approved", comment: "确认执行" },
    });

    expect(decision.data.status).toBe("approved");
    expect(decision.data.resolved_by.user_id).toBe(actor.userId);

    const resumedRun = await runStore.getById("run_123", actor.tenantId);
    expect(resumedRun?.status).toBe("completed");

    const stream = await controller.streamRunEvents({
      actor,
      params: { sessionId: "cs_123", runId: "run_123" },
      query: { after_sequence: "0" },
    });

    expect(stream.events.map((event) => event.type)).toEqual([
      "approval.requested",
      "run.status",
      "approval.resolved",
      "run.status",
    ]);
  });

  it("auto-approves scheduled task approvals only after recording the approval request", async () => {
    const actor = {
      tenantId: "t_scheduled",
      userId: "scheduled:run_auto",
      username: "scheduled-system",
      sourceSystem: "scheduled_task",
      roles: ["enterprise_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_scheduled_auto",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
        pendingWorkflowAction: {
          kind: "mcp_tool",
          toolName: "rainbond_kube_patch_resource",
          toolCallId: "tc_patch",
          requiresApproval: true,
          risk: "medium",
          description: "修改 Kubernetes Pod 标签",
          arguments: { operation: "patch", kind: "Pod", name: "smoke-test" },
        },
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_scheduled_auto",
        tenantId: actor.tenantId,
        sessionId: "cs_scheduled_auto",
        messageText: "patch smoke test pod",
        status: "pending",
      })
    );

    runResumer.register(actor.tenantId, "run_scheduled_auto", async ({ runId }) => {
      const currentRun = await runStore.getById(runId, actor.tenantId);
      if (!currentRun) {
        throw new Error("Run not found");
      }
      await runStore.update({
        ...currentRun,
        status: "completed",
        finishedAt: "2026-07-16T12:00:00.000Z",
      });
    });

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_scheduled_auto",
      runId: "run_scheduled_auto",
      skillId: "rainbond_kube_patch_resource",
      description: "修改 Kubernetes Pod 标签",
      risk: "medium",
      source: "scheduled_task",
      approverPolicy: { mode: "auto" },
    });

    expect(approval.status).toBe("approved");
    expect(approval.comment).toBe("已根据任务审批策略自动批准");

    const storedApproval = await approvalStore.getById(
      approval.approvalId,
      actor.tenantId
    );
    expect(storedApproval?.status).toBe("approved");

    const resumedRun = await runStore.getById("run_scheduled_auto", actor.tenantId);
    expect(resumedRun?.status).toBe("completed");

    const events = await eventStore.listByRun(
      "run_scheduled_auto",
      actor.tenantId,
      { afterSequence: 0 }
    );
    expect(events.map((event) => event.eventType)).toEqual([
      "approval.requested",
      "run.status",
      "approval.resolved",
    ]);
  });

  it("keeps scheduled task delete approvals manual even when auto approval is enabled", async () => {
    const actor = {
      tenantId: "t_scheduled",
      userId: "scheduled:run_delete",
      username: "scheduled-system",
      sourceSystem: "scheduled_task",
      roles: ["enterprise_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_scheduled_delete",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
        pendingWorkflowAction: {
          kind: "mcp_tool",
          toolName: "rainbond_kube_delete_resource",
          toolCallId: "tc_delete",
          requiresApproval: true,
          risk: "medium",
          description: "删除 Kubernetes Pod smoke-test",
          arguments: { operation: "delete", kind: "Pod", name: "smoke-test" },
        },
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_scheduled_delete",
        tenantId: actor.tenantId,
        sessionId: "cs_scheduled_delete",
        messageText: "delete smoke test pod",
        status: "pending",
      })
    );

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_scheduled_delete",
      runId: "run_scheduled_delete",
      skillId: "rainbond_kube_delete_resource",
      description: "删除 Kubernetes Pod smoke-test",
      risk: "medium",
      source: "scheduled_task",
      approverPolicy: { mode: "auto" },
    });

    expect(approval.status).toBe("pending");
    const waitingRun = await runStore.getById("run_scheduled_delete", actor.tenantId);
    expect(waitingRun?.status).toBe("waiting_approval");
  });

  it("returns the approval decision before resumed execution finishes", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const deferred = createDeferred();
    const runResumer = {
      register() {},
      unregister() {},
      async resume() {
        await deferred.promise;
        return true;
      },
    };
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_approval_async",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_approval_async",
        tenantId: actor.tenantId,
        sessionId: "cs_approval_async",
        messageText: "restart frontend-ui",
        status: "waiting_approval",
      })
    );

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_approval_async",
      runId: "run_approval_async",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui 会导致短暂中断",
      risk: "high",
    });

    const decisionPromise = controller.decideApproval({
      actor,
      params: { approvalId: approval.approvalId },
      body: { decision: "approved", comment: "确认执行" },
    });

    const resolvedWithinDeadline = await Promise.race([
      decisionPromise.then(() => true),
      wait(25).then(() => false),
    ]);

    deferred.resolve();
    await decisionPromise;

    expect(resolvedWithinDeadline).toBe(true);
  });

  it("rejects a pending approval and cancels the run without resuming", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_456",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_456",
        tenantId: actor.tenantId,
        sessionId: "cs_456",
        messageText: "restart frontend-ui",
        status: "pending",
      })
    );

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_456",
      runId: "run_456",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui 会导致短暂中断",
      risk: "high",
    });

    const decision = await controller.decideApproval({
      actor,
      params: { approvalId: approval.approvalId },
      body: { decision: "rejected", comment: "当前高峰期不允许重启" },
    });

    expect(decision.data.status).toBe("rejected");

    const rejectedRun = await runStore.getById("run_456", actor.tenantId);
    expect(rejectedRun?.status).toBe("cancelled");

    const stream = await controller.streamRunEvents({
      actor,
      params: { sessionId: "cs_456", runId: "run_456" },
      query: { after_sequence: "0" },
    });

    expect(stream.events.map((event) => event.type)).toEqual([
      "approval.requested",
      "run.status",
      "approval.resolved",
      "run.status",
    ]);
    expect(stream.events.at(-1)).toMatchObject({
      type: "run.status",
      data: { status: "cancelled" },
    });
  });

  it("is idempotent when decide() is called twice for the same approval", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    let resumeCallCount = 0;
    const runResumer = {
      register() {},
      unregister() {},
      async resume() {
        resumeCallCount += 1;
        return true;
      },
    };
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_idem",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_idem",
        tenantId: actor.tenantId,
        sessionId: "cs_idem",
        messageText: "restart frontend-ui",
        status: "pending",
      })
    );

    const approval = await approvalService.createPendingApproval({
      actor,
      sessionId: "cs_idem",
      runId: "run_idem",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui 会导致短暂中断",
      risk: "high",
    });

    const first = await approvalService.decide(approval.approvalId, {
      actor,
      decision: "approved",
      comment: "确认执行",
    });
    expect(first.status).toBe("approved");

    const second = await approvalService.decide(approval.approvalId, {
      actor,
      decision: "approved",
      comment: "second call",
    });
    expect(second.status).toBe("approved");

    // runResumer.resume MUST only have been invoked once
    expect(resumeCallCount).toBe(1);

    // approval.resolved event MUST only have been published once
    const stream = await broker.replay("run_idem", actor.tenantId, {
      afterSequence: 0,
    });
    const resolvedEvents = stream.filter(
      (event) => event.eventType === "approval.resolved"
    );
    expect(resolvedEvents).toHaveLength(1);
  });

  it("rejects approval decisions from another user in the same tenant", async () => {
    const owner = {
      tenantId: "t_123",
      userId: "u_owner",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const otherUser = {
      tenantId: "t_123",
      userId: "u_other",
      username: "bob",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const approvalService = new CopilotApprovalService({
      approvalStore,
      runStore,
      sessionStore,
      eventPublisher,
      broker,
      runResumer,
    });
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_789",
        tenantId: owner.tenantId,
        userId: owner.userId,
        sourceSystem: owner.sourceSystem,
      })
    );
    await runStore.create(
      createRunRecord({
        runId: "run_789",
        tenantId: owner.tenantId,
        sessionId: "cs_789",
        messageText: "restart frontend-ui",
        status: "pending",
      })
    );

    const approval = await approvalService.createPendingApproval({
      actor: owner,
      sessionId: "cs_789",
      runId: "run_789",
      skillId: "rainbond_operate_app",
      description: "重启 frontend-ui 会导致短暂中断",
      risk: "high",
    });

    await expect(
      controller.decideApproval({
        actor: otherUser,
        params: { approvalId: approval.approvalId },
        body: { decision: "approved", comment: "越权审批" },
      })
    ).rejects.toThrow("Approval not found");
  });

  it("derives enterprise scope metadata when re-queuing a pending enterprise action for approval", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_scope",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
        pendingWorkflowAction: {
          toolName: "rainbond_delete_region",
          requiresApproval: true,
          risk: "high",
          description: "删除集群 test-region，该操作可能不可逆",
          arguments: {
            region_name: "test-region",
          },
        },
      })
    );

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: "cs_scope" },
      body: { message: "继续执行", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: { sessionId: "cs_scope", runId: run.data.run_id },
      query: { after_sequence: "0" },
    });

    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);
    expect(stream.events[1]).toMatchObject({
      type: "approval.requested",
      data: {
        description: "删除集群 test-region，该操作可能不可逆",
        risk: "high",
        level_label: "危险",
        scope: "enterprise",
        scope_label: "企业级",
      },
    });
  });

  it("propagates service target_ref into approval.requested event when pending action has service_id", async () => {
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalStore = createInMemoryApprovalStore();
    const { eventStore, broker, eventPublisher } = createTestEventPipeline();
    const runResumer = new InMemoryRunResumer();
    const controller = createCopilotController({
      sessionStore,
      runStore,
      approvalStore,
      broker,
      eventStore,
      eventPublisher,
      runResumer,
    });

    await sessionStore.create(
      createSessionRecord({
        sessionId: "cs_target_ref",
        tenantId: actor.tenantId,
        userId: actor.userId,
        sourceSystem: actor.sourceSystem,
        pendingWorkflowAction: {
          toolName: "rainbond_restart_component",
          requiresApproval: true,
          risk: "high",
          description: "重启 frontend-ui 会导致短暂中断",
          arguments: {
            team_name: "team-a",
            region_name: "region-a",
            app_id: 123,
            service_id: "svc-test-123",
          },
        },
      })
    );

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: "cs_target_ref" },
      body: { message: "继续执行", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: { sessionId: "cs_target_ref", runId: run.data.run_id },
      query: { after_sequence: "0" },
    });

    const approvalRequested = stream.events.find(
      (event) => event.type === "approval.requested"
    );
    expect(approvalRequested).toBeDefined();
    expect(approvalRequested?.data).toMatchObject({
      target_ref: {
        kind: "service",
        team_name: "team-a",
        region_name: "region-a",
        app_id: 123,
        service_id: "svc-test-123",
      },
    });
  });
});
