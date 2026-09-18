// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { createInMemoryEventStore } from "../../../src/server/stores/event-store";
import { createInMemoryApprovalStore } from "../../../src/server/stores/approval-store";
import {
  InMemoryRunStore,
  type RunRecord,
} from "../../../src/server/stores/run-store";
import { createInMemorySessionStore } from "../../../src/server/stores/session-store";
import type {
  TelemetryClient,
  TelemetryEvent,
} from "../../../src/server/telemetry/types";

function createTelemetryRecorder() {
  const events: TelemetryEvent[] = [];
  const telemetry: TelemetryClient = {
    enqueue: vi.fn(async (event) => {
      events.push(event as TelemetryEvent);
    }),
    flush: vi.fn(async () => undefined),
    heartbeat: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
  return { events, telemetry };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class InsertGateRunStore extends InMemoryRunStore {
  readonly inserted = deferred();
  readonly releaseWinner = deferred();

  override async createIfAbsent(run: RunRecord): Promise<boolean> {
    const created = await super.createIfAbsent(run);
    if (created) {
      this.inserted.resolve();
      await this.releaseWinner.promise;
    }
    return created;
  }
}

describe("copilot controller session telemetry", () => {
  it("rejects an internal run id outside the trusted Feishu path", async () => {
    const controller = createCopilotController({ llmClient: null });
    const actor = {
      tenantId: "t_web",
      userId: "u_web",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [] as string[],
      authMode: "user_jwt" as const,
    };
    const session = await controller.createSession({ actor, body: {} });

    await expect(
      controller.createMessageRun({
        actor,
        params: { sessionId: session.data.session_id },
        body: { message: "status" },
        internalRunId: `run_fs_${"c".repeat(48)}`,
      })
    ).rejects.toThrow(/trusted Feishu scope/);
  });

  it("lets only the deterministic-run winner publish side effects and start execution", async () => {
    const runStore = new InsertGateRunStore();
    const eventStore = createInMemoryEventStore();
    const operationProjector = {
      createForRun: vi.fn(async () => undefined),
      projectEvent: vi.fn(async () => undefined),
    };
    const { events: telemetryEvents, telemetry } = createTelemetryRecorder();
    const llmClient = {
      chat: vi.fn(async () => ({ content: "done", finish_reason: "stop" })),
    };
    const controller = createCopilotController({
      runStore,
      eventStore,
      operationProjector: operationProjector as never,
      telemetry,
      llmClient: llmClient as never,
    });
    const actor = {
      tenantId: "shared",
      userId: "u_idempotent",
      username: "alice",
      sourceSystem: "feishu",
      roles: ["enterprise_admin"],
      authMode: "internal" as const,
    };
    const scope = {
      channel: "feishu" as const,
      conversationKey: "cli_a1:tenant-1:oc_idempotent",
    };
    const session = await controller.createSession({ actor, body: {}, scope });
    const internalRunId = `run_fs_${"b".repeat(48)}`;
    const request = {
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "status", stream: true },
      scope,
      internalRunId,
    };

    const winner = controller.createMessageRun(request);
    await runStore.inserted.promise;
    const loser = await controller.createMessageRun(request);

    expect(loser).toMatchObject({
      data: { run_id: internalRunId, session_id: session.data.session_id },
    });
    expect(telemetryEvents.filter((event) => event.run_id === internalRunId)).toHaveLength(0);
    expect(operationProjector.createForRun).not.toHaveBeenCalled();
    expect(await eventStore.listByRun(internalRunId, "shared")).toHaveLength(0);
    expect(llmClient.chat).not.toHaveBeenCalled();

    runStore.releaseWinner.resolve();
    await expect(winner).resolves.toMatchObject({ data: { run_id: internalRunId } });
    await vi.waitFor(() => expect(llmClient.chat).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(
        telemetryEvents.filter(
          (event) =>
            event.run_id === internalRunId &&
            (event.event_kind === "agent.run.created" ||
              event.event_kind === "agent.question.created")
        )
      ).toHaveLength(2)
    );
    expect(operationProjector.createForRun).toHaveBeenCalledTimes(1);
    const thinking = operationProjector.projectEvent.mock.calls.filter(
      ([event]) =>
        event.runId === internalRunId &&
        event.type === "run.status" &&
        event.data.status === "thinking"
    );
    expect(thinking).toHaveLength(1);
  });

  it("accepts a trusted internal Feishu scope while keeping Web isolated", async () => {
    const sessionStore = createInMemorySessionStore();
    const controller = createCopilotController({
      llmClient: null,
      sessionStore,
    });
    const actor = {
      tenantId: "shared",
      userId: "u_1",
      username: "alice",
      sourceSystem: "feishu",
      roles: ["enterprise_admin"],
      authMode: "internal" as const,
    };
    const scope = {
      channel: "feishu" as const,
      conversationKey: "cli_a1:tenant-1:oc_chat-1",
    };

    const web = await controller.createSession({ actor, body: {} });
    const first = await controller.createSession({ actor, body: {}, scope });
    const second = await controller.createSession({ actor, body: {}, scope });

    expect(first.data.session_id).not.toBe(web.data.session_id);
    expect(second.data.session_id).toBe(first.data.session_id);
    await expect(
      controller.createMessageRun({
        actor,
        params: { sessionId: first.data.session_id },
        body: { message: "check status" },
        scope,
      })
    ).resolves.toMatchObject({
      data: { session_id: first.data.session_id },
    });
  });

  it("creates a Feishu-scoped manual approval for a pending write action", async () => {
    const sessionStore = createInMemorySessionStore();
    const approvalStore = createInMemoryApprovalStore();
    const eventStore = createInMemoryEventStore();
    const controller = createCopilotController({
      llmClient: null,
      sessionStore,
      approvalStore,
      eventStore,
    });
    const actor = {
      tenantId: "shared",
      userId: "u_feishu_approval",
      username: "alice",
      enterpriseId: "ent-1",
      sourceSystem: "feishu",
      roles: ["enterprise_admin"],
      authMode: "internal" as const,
    };
    const scope = {
      channel: "feishu" as const,
      conversationKey: "cli_a1:tenant-1:oc_approval",
    };
    const session = await controller.createSession({
      actor,
      body: { context: { enterprise_id: "ent-1" } },
      scope,
    });
    const storedSession = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    await sessionStore.update({
      ...storedSession!,
      pendingWorkflowAction: {
        kind: "mcp_tool",
        toolName: "rainbond_kube_patch_resource",
        toolCallId: "tc_feishu_patch",
        requiresApproval: true,
        risk: "medium",
        description: "移除 Pod 标签",
        arguments: {
          operation: "patch",
          kind: "Pod",
          name: "ai-kube-smoke-test",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "继续", stream: true },
      scope,
      internalRunId: `run_fs_${"d".repeat(48)}`,
    });

    await vi.waitFor(async () => {
      const events = await eventStore.listByRun(run.data.run_id, actor.tenantId);
      expect(events.map((event) => event.eventType)).toContain("approval.requested");
    });
    const events = await eventStore.listByRun(run.data.run_id, actor.tenantId);
    const requested = events.find(
      (event) => event.eventType === "approval.requested"
    );
    expect(requested?.payload).toMatchObject({
      data: {
        skill_id: "rainbond_kube_patch_resource",
        source: "feishu",
      },
    });
  });

  it("keeps the wire contract and adds only the non-sensitive channel", async () => {
    const sessionStore = createInMemorySessionStore();
    const { events, telemetry } = createTelemetryRecorder();
    const controller = createCopilotController({
      llmClient: null,
      sessionStore,
      telemetry,
      telemetryHashSalt: "test-salt",
    });
    const actor = {
      tenantId: "t_1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [] as string[],
      authMode: "user_jwt" as const,
    };

    const result = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          chat_id: "oc_sensitive-chat",
          nested: {
            conversationKey: "app:tenant:chat-telemetry",
          },
        },
        channel: "feishu",
        conversation_key: "app:tenant:chat-telemetry",
      } as never,
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        event_kind: "agent.session.created",
        event_id: `evt_${result.data.session_id}_created`,
        session_id: result.data.session_id,
        user_id_hash: expect.any(String),
        payload: expect.objectContaining({ session_channel: "web" }),
      })
    );
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("conversation_key");
    expect(serialized).not.toContain("conversationKey");
    expect(serialized).not.toContain("chat_id");
    expect(serialized).not.toContain("app:tenant:chat-telemetry");
    expect(serialized).not.toContain("oc_sensitive-chat");
  });
});
