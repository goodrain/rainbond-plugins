// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BlockEventSequenceAllocator } from "../../../src/server/events/event-sequence-allocator.js";
import { PersistedEventPublisher } from "../../../src/server/events/persisted-event-publisher.js";
import { createSseBroker } from "../../../src/server/events/sse-broker.js";
import { InMemoryRunResumer } from "../../../src/server/runtime/run-resumer.js";
import { CopilotApprovalService } from "../../../src/server/services/copilot-approval-service.js";
import { createInMemoryApprovalPolicyStore } from "../../../src/server/stores/approval-policy-store.js";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store.js";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store.js";
import { createInMemoryRunStore, createRunRecord } from "../../../src/server/stores/run-store.js";
import {
  createInMemorySessionStore,
  createSessionRecord,
} from "../../../src/server/stores/session-store.js";
import type { RequestActor } from "../../../src/shared/types.js";

const feishuActor: RequestActor = {
  tenantId: "shared",
  userId: "u-1",
  username: "admin",
  enterpriseId: "ent-1",
  sourceSystem: "feishu",
  roles: ["enterprise_admin"],
  authMode: "internal",
};

const webActor: RequestActor = {
  ...feishuActor,
  sourceSystem: "rainbond-ui",
  authMode: "user_jwt",
};

async function fixture(actor: RequestActor = feishuActor) {
  const sessionStore = createInMemorySessionStore();
  const runStore = createInMemoryRunStore();
  const approvalStore = createInMemoryApprovalStore();
  const approvalPolicyStore = createInMemoryApprovalPolicyStore();
  const eventStore = createInMemoryEventStore();
  const broker = createSseBroker(eventStore);
  const eventPublisher = new PersistedEventPublisher(
    broker,
    undefined,
    undefined,
    new BlockEventSequenceAllocator(eventStore, { blockSize: 16 })
  );
  const runResumer = new InMemoryRunResumer();
  const service = new CopilotApprovalService({
    approvalStore,
    approvalPolicyStore,
    runStore,
    sessionStore,
    eventPublisher,
    broker,
    runResumer,
  });
  await sessionStore.create(
    createSessionRecord({
      sessionId: "cs-1",
      tenantId: actor.tenantId,
      userId: actor.userId,
      sourceSystem: actor.sourceSystem,
      pendingWorkflowAction: {
        kind: "mcp_tool",
        toolName: "rainbond_update_component",
        toolCallId: "tc-1",
        requiresApproval: true,
        risk: "low",
        description: "更新组件",
        arguments: {
          team_name: "team-1",
          region_name: "rainbond",
          app_id: 9,
          service_id: "svc-1",
          operation: "update",
        },
      },
    })
  );
  await runStore.create(
    createRunRecord({
      runId: "run-1",
      tenantId: actor.tenantId,
      sessionId: "cs-1",
      status: "pending",
    })
  );
  runResumer.register(actor.tenantId, "run-1", async () => {});
  return {
    service,
    approvalStore,
    approvalPolicyStore,
    sessionStore,
    runStore,
    eventStore,
  };
}

describe("copilot session approval policies", () => {
  it("rejects remember-policy decisions from Feishu", async () => {
    const { service, approvalPolicyStore } = await fixture();
    const pending = await service.createPendingApproval({
      actor: feishuActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_update_component",
      description: "更新组件",
      risk: "low",
      source: "feishu",
    });

    await expect(
      service.decide(pending.approvalId, {
        actor: feishuActor,
        decision: "approved",
        rememberPolicy: { kind: "session_target_operation" },
      })
    ).rejects.toMatchObject({ code: "approval_policy_not_allowed" });
    await expect(
      approvalPolicyStore.list(feishuActor.tenantId, {
        sessionId: "cs-1",
        userId: feishuActor.userId,
      })
    ).resolves.toEqual([]);
  });

  it("does not auto-approve Feishu actions from legacy policies", async () => {
    const { service, approvalPolicyStore } = await fixture();
    await approvalPolicyStore.create({
      policyId: "legacy-feishu-policy",
      tenantId: feishuActor.tenantId,
      enterpriseId: feishuActor.enterpriseId!,
      userId: feishuActor.userId,
      sessionId: "cs-1",
      kind: "session_target_operation",
      targetKey: "service:svc-1",
      operationKey: "rainbond_update_component",
      maxRisk: "low",
      source: "feishu",
      createdBy: feishuActor.userId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    const approval = await service.createPendingApproval({
      actor: feishuActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_update_component",
      description: "更新组件",
      risk: "low",
      source: "feishu",
    });

    expect(approval).toMatchObject({ status: "pending" });
    expect(approval.decisionSource).toBeUndefined();
    expect(approval.policyId).toBeUndefined();
  });

  it("keeps Web session approval policies working", async () => {
    const { service, approvalPolicyStore } = await fixture(webActor);
    const pending = await service.createPendingApproval({
      actor: webActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_update_component",
      description: "更新组件",
      risk: "low",
      source: "web",
    });
    const decided = await service.decide(pending.approvalId, {
      actor: webActor,
      decision: "approved",
      rememberPolicy: { kind: "session_target_operation" },
    });

    expect(decided).toMatchObject({
      decisionSource: "web_once",
      policyId: expect.any(String),
    });
    await expect(
      approvalPolicyStore.list(webActor.tenantId, {
        sessionId: "cs-1",
        userId: webActor.userId,
      })
    ).resolves.toEqual([
      expect.objectContaining({
        source: "web",
        targetKey: "service:svc-1",
        operationKey: "rainbond_update_component",
        maxRisk: "medium",
      }),
    ]);
  });

  it("does not allow Web remember-policies for structured Kubernetes repairs", async () => {
    const { service, sessionStore } = await fixture(webActor);
    const session = await sessionStore.getById("cs-1", webActor.tenantId);
    await sessionStore.update({
      ...session!,
      pendingWorkflowAction: {
        kind: "mcp_tool",
        toolName: "rainbond_kube_manage_rollout",
        toolCallId: "tc-kube-1",
        requiresApproval: true,
        risk: "medium",
        description: "管理 Kubernetes 工作负载 default/Deployment/web",
        arguments: {
          context_id: "prod",
          namespace: "default",
          kind: "Deployment",
          name: "web",
          operation: "restart",
          precheck_hash: "precheck",
        },
      },
    });
    const pending = await service.createPendingApproval({
      actor: webActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_kube_manage_rollout",
      description: "管理 Kubernetes 工作负载 default/Deployment/web",
      risk: "medium",
      source: "web",
    });

    await expect(service.decide(pending.approvalId, {
      actor: webActor,
      decision: "approved",
      rememberPolicy: { kind: "session_operation" },
    })).rejects.toMatchObject({ code: "approval_policy_not_allowed" });
  });

  it("auto-approves a matching Web policy without publishing waiting_approval", async () => {
    const { service, approvalPolicyStore, eventStore, runStore } = await fixture(
      webActor
    );
    await approvalPolicyStore.create({
      policyId: "policy-existing",
      tenantId: webActor.tenantId,
      enterpriseId: webActor.enterpriseId!,
      userId: webActor.userId,
      sessionId: "cs-1",
      kind: "session_target_operation",
      targetKey: "service:svc-1",
      operationKey: "rainbond_update_component",
      maxRisk: "low",
      source: "web",
      createdBy: webActor.userId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    const approval = await service.createPendingApproval({
      actor: webActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_update_component",
      description: "更新组件",
      risk: "medium",
      source: "web",
    });

    expect(approval).toMatchObject({
      status: "approved",
      decisionSource: "policy",
      policyId: "policy-existing",
    });
    const events = await eventStore.listByRun("run-1", webActor.tenantId);
    expect(events.map((event) => event.eventType)).toEqual([
      "approval.requested",
      "approval.resolved",
    ]);
    expect(
      events.some(
        (event) =>
          event.eventType === "run.status" &&
          (event.payload as any)?.data?.status === "waiting_approval"
      )
    ).toBe(false);
    await expect(runStore.getById("run-1", webActor.tenantId)).resolves.toMatchObject({
      status: "running",
    });
  });

  it("creates a target policy from the persisted pending action when the ledger is unavailable", async () => {
    const { service, approvalPolicyStore, sessionStore } = await fixture(webActor);
    const pending = await service.createPendingApproval({
      actor: webActor,
      sessionId: "cs-1",
      runId: "run-1",
      skillId: "rainbond_update_component",
      description: "更新组件",
      risk: "low",
      source: "web",
    });
    const persistedSession = await sessionStore.getById("cs-1", webActor.tenantId);
    expect(persistedSession?.pendingWorkflowAction).toBeDefined();
    await sessionStore.update({
      ...persistedSession!,
      approvalLedger: undefined,
    });

    await expect(
      service.decide(pending.approvalId, {
        actor: webActor,
        decision: "approved",
        rememberPolicy: { kind: "session_target_operation" },
      })
    ).resolves.toMatchObject({ policyId: expect.any(String) });
    await expect(
      approvalPolicyStore.list(webActor.tenantId, {
        sessionId: "cs-1",
        userId: webActor.userId,
      })
    ).resolves.toEqual([
      expect.objectContaining({
        targetKey: "service:svc-1",
        operationKey: "rainbond_update_component",
      }),
    ]);
  });
});
