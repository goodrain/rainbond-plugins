// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { RequestActor } from "../../shared/types.js";
import { CopilotRunService } from "../services/copilot-run-service.js";
import { CopilotSessionService } from "../services/copilot-session-service.js";
import { createInMemoryRunStore } from "../stores/run-store.js";
import { createInMemorySessionStore } from "../stores/session-store.js";
import { WorkflowExecutor } from "./executor.js";

const groupActor: RequestActor = {
  tenantId: "shared",
  userId: "7",
  username: "employee",
  enterpriseId: "eid",
  sourceSystem: "feishu",
  authMode: "internal",
  roles: [],
  groupDelegation: {
    groupPolicyId: "policy-1",
    memberGrantId: "grant-7",
    delegatedByUserId: "1",
    policyRevision: 2,
  },
};

describe("WorkflowExecutor Feishu group ownership", () => {
  it("routes a run owned by the matching synthetic group principal", async () => {
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const session = await new CopilotSessionService(sessionStore).createSession(
      {
        actor: groupActor,
        scope: { channel: "feishu", conversationKey: "cli:tenant:chat" },
      }
    );
    const run = await new CopilotRunService(runStore, sessionStore).createRun({
      actor: groupActor,
      sessionId: session.sessionId,
      message: "status",
    });
    const executor = new WorkflowExecutor({
      eventPublisher: { publish: vi.fn() } as never,
      sessionStore,
      runStore,
      enableRainbondAppAssistantWorkflow: false,
    });

    await expect(
      executor.execute({
        actor: groupActor,
        sessionId: session.sessionId,
        runId: run.runId,
        message: "status",
      })
    ).resolves.toBe(false);
  });

  it("rejects a group actor delegated by a different policy", async () => {
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const session = await new CopilotSessionService(sessionStore).createSession(
      {
        actor: groupActor,
        scope: { channel: "feishu", conversationKey: "cli:tenant:chat" },
      }
    );
    const run = await new CopilotRunService(runStore, sessionStore).createRun({
      actor: groupActor,
      sessionId: session.sessionId,
      message: "status",
    });
    const executor = new WorkflowExecutor({
      eventPublisher: { publish: vi.fn() } as never,
      sessionStore,
      runStore,
      enableRainbondAppAssistantWorkflow: false,
    });
    const otherActor: RequestActor = {
      ...groupActor,
      groupDelegation: {
        ...groupActor.groupDelegation!,
        groupPolicyId: "policy-2",
      },
    };

    await expect(
      executor.execute({
        actor: otherActor,
        sessionId: session.sessionId,
        runId: run.runId,
        message: "status",
      })
    ).rejects.toThrow("Session not found");
  });
});

import { initializeSkillRegistry } from "../skills/skill-registry.js";
import { buildServerSystemPrompt } from "../runtime/server-system-prompt.js";

describe("narrative skill continuation", () => {
  async function run(message: string, continuation = true) {
    await initializeSkillRegistry({
      rootDir: "./skills-src/rainbond",
      reload: true,
    });
    let session: any = {
      tenantId: "shared",
      sessionId: "s",
      userId: "u",
      context: { teamName: "default", regionName: "rainbond" },
      pendingWorkflowContinuation: continuation
        ? {
            workflowId: "rainbond-app-assistant",
            selectedWorkflow: "rainbond-app-assistant",
            activeSkillIds: ["rainbond-app-assistant", "rainbond-ai-assistant"],
            summary: "",
          }
        : undefined,
    };
    const publish = vi.fn(async () => undefined);
    const executor = new WorkflowExecutor({
      enableRainbondAppAssistantWorkflow: true,
      eventPublisher: { publish } as never,
      sessionStore: {
        getById: async () => session,
        update: async (next: any) => {
          session = next;
        },
      } as never,
      runStore: { getById: async () => ({ runId: "r" }) } as never,
    });
    await executor.execute({
      actor: {
        tenantId: "shared",
        userId: "u",
        username: "admin",
        sourceSystem: "test",
        roles: [],
      } as RequestActor,
      sessionId: "s",
      runId: "r",
      message,
    });
    return { session, publish };
  }
  it.each([
    "选择方案 A：用已就绪的 Qwen3-4B 立即部署（推荐）",
    "那就部署千问3-1.7B",
    "改用 GPU 部署",
  ])(
    "preserves AI skill and module index for continuation %s",
    async (message) => {
      const { session, publish } = await run(message);
      expect(session.pendingWorkflowContinuation.activeSkillIds).toContain(
        "rainbond-ai-assistant"
      );
      const prompt = await buildServerSystemPrompt({
        activeSkillIds: session.pendingWorkflowContinuation.activeSkillIds,
      });
      expect(prompt).toContain("### Skill: `rainbond-ai-assistant`");
      expect(prompt).toContain("`references/instance-deployment.md`");
      expect(publish).not.toHaveBeenCalled();
    }
  );
  it("routes a new task without inheriting AI manuals", async () => {
    const { session } = await run("换个项目，帮我部署 Redis");
    expect(session.pendingWorkflowContinuation.activeSkillIds).toEqual([
      "rainbond-app-assistant",
    ]);
  });
  it("does not treat a selection without prior skills as an established continuation", async () => {
    const { session } = await run("选择方案 A：立即部署", false);
    expect(session.pendingWorkflowContinuation.activeSkillIds).toEqual([
      "rainbond-app-assistant",
    ]);
  });
});
