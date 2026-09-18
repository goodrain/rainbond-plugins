// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createCopilotController as createBaseCopilotController } from "../../../src/server/controllers/copilot-controller";
import type { SkillRouter } from "../../../src/server/skills/skill-router";
import { createInMemorySessionStore } from "../../../src/server/stores/session-store";

function createCopilotController(deps: Record<string, unknown> = {}) {
  return createBaseCopilotController({
    enableRainbondAppAssistantWorkflow: true,
    ...deps,
  });
}

const actor = {
  tenantId: "team-a",
  userId: "u_1",
  username: "alice",
  sourceSystem: "rainbond-ui" as const,
  roles: [],
  enterpriseId: "eid-1",
};

const appContext = {
  enterprise_id: "eid-1",
  app_id: "1",
  team_name: "team-a",
  region_name: "region-a",
  page: "/team/team-a/region/region-a/apps/1",
};

function fixedSkillRouter(
  skillId: string,
  input: Record<string, unknown> = {}
): SkillRouter {
  return {
    route: vi.fn(async () => ({ skillId, input })),
  };
}

async function createSessionAndRun(params: {
  controller: ReturnType<typeof createBaseCopilotController>;
  message: string;
  context?: Record<string, unknown>;
}) {
  const session = await params.controller.createSession({
    actor,
    body: { context: params.context ?? appContext },
  });
  const run = await params.controller.createMessageRun({
    actor,
    params: { sessionId: session.data.session_id },
    body: { message: params.message, stream: true },
  });
  const streamParams = {
    sessionId: session.data.session_id,
    runId: run.data.run_id,
  };
  let stream = await params.controller.streamRunEvents({
    actor,
    params: streamParams,
    query: { after_sequence: "0" },
  });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (
      stream.events.some(
        (event) =>
          event.type === "chat.message.completed" ||
          (event.type === "run.status" &&
            ["done", "error", "cancelled"].includes(
              String(event.data.status)
            ))
      )
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    stream = await params.controller.streamRunEvents({
      actor,
      params: streamParams,
      query: { after_sequence: "0" },
    });
  }
  return { session, run, stream };
}

describe("copilot narrative workflow routing", () => {
  it("does not auto-route workflow prompts when the app-assistant workflow is disabled", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "暂不进入流程，直接按普通对话处理。",
        finish_reason: "stop",
      })),
    };
    const skillRouter = fixedSkillRouter("rainbond-app-version-assistant");
    const controller = createBaseCopilotController({ llmClient, skillRouter });

    const { stream } = await createSessionAndRun({
      controller,
      message: "给这个应用创建一个快照",
    });

    expect(llmClient.chat).toHaveBeenCalledTimes(1);
    expect(skillRouter.route).not.toHaveBeenCalled();
    expect(stream.events.map((event) => event.type)).not.toContain(
      "workflow.selected"
    );
    expect(stream.events.map((event) => event.type)).not.toContain(
      "workflow.completed"
    );
  });

  it.each([
    ["帮我把这个项目在 Rainbond 上跑起来", "rainbond-app-assistant"],
    ["按现有清单部署并创建应用拓扑", "rainbond-fullstack-bootstrap"],
    ["应用运行异常，帮我排查", "rainbond-fullstack-troubleshooter"],
    ["检查这个应用是否满足交付条件", "rainbond-delivery-verifier"],
    ["把本地应用模板安装到当前应用", "rainbond-template-installer"],
    ["给当前应用创建一个版本快照", "rainbond-app-version-assistant"],
  ])(
    "hands '%s' off to the selected narrative skill %s",
    async (message, skillId) => {
      const sessionStore = createInMemorySessionStore();
      const llmClient = {
        chat: vi.fn(async () => ({
          content: `已由 ${skillId} 处理。`,
          finish_reason: "stop",
        })),
      };
      const skillRouter = fixedSkillRouter(skillId, { requested: true });
      const controller = createCopilotController({
        llmClient,
        sessionStore,
        skillRouter,
      });

      const { session, stream } = await createSessionAndRun({
        controller,
        message,
      });

      expect(skillRouter.route).toHaveBeenCalledWith(
        expect.objectContaining({ message, actor })
      );
      expect(llmClient.chat).toHaveBeenCalledTimes(1);
      expect(stream.events.map((event) => event.type)).toContain(
        "workflow.selected"
      );
      expect(stream.events).toContainEqual(
        expect.objectContaining({
          type: "workflow.stage",
          data: expect.objectContaining({
            workflow_id: "rainbond-app-assistant",
            workflow_stage: "select-subflow",
            next_action: "delegate_to_skill",
          }),
        })
      );
      expect(stream.events.map((event) => event.type)).not.toContain(
        "workflow.completed"
      );
      expect(stream.events.at(-1)).toMatchObject({
        type: "run.status",
        data: { status: "done" },
      });

      const storedSession = await sessionStore.getById(
        session.data.session_id,
        actor.tenantId
      );
      expect(storedSession?.pendingWorkflowContinuation).toMatchObject({
        workflowId: "rainbond-app-assistant",
        selectedWorkflow: skillId,
        activeSkillIds: [skillId],
        nextAction: "delegate_to_skill",
        subflowData: { skillInput: { requested: true } },
        toolCalls: [],
      });

      const firstPrompt = llmClient.chat.mock.calls[0][0];
      expect(firstPrompt).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "system",
            content: expect.stringContaining("当前激活 Skill 指令"),
          }),
        ])
      );
    }
  );

  it("falls back to the app-assistant narrative when the router makes no selection", async () => {
    const sessionStore = createInMemorySessionStore();
    const skillRouter: SkillRouter = {
      route: vi.fn(async () => null),
    };
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "我会先确认目标与当前应用上下文。",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient,
      sessionStore,
      skillRouter,
    });

    const { session, stream } = await createSessionAndRun({
      controller,
      message: "你能做什么，有哪些流程？",
    });

    expect(llmClient.chat).toHaveBeenCalledTimes(1);
    expect(stream.events).toContainEqual(
      expect.objectContaining({
        type: "workflow.stage",
        data: expect.objectContaining({
          workflow_stage: "select-subflow",
          next_action: "narrative_fallback",
        }),
      })
    );
    expect(stream.events.map((event) => event.type)).not.toContain(
      "workflow.completed"
    );

    const storedSession = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    expect(storedSession?.pendingWorkflowContinuation).toMatchObject({
      selectedWorkflow: "rainbond-app-assistant",
      activeSkillIds: ["rainbond-app-assistant"],
      nextAction: "narrative_fallback",
    });
  });

  it("selects the platform-query narrative and executes its read-only tool through the unified LLM boundary", async () => {
    const sessionStore = createInMemorySessionStore();
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "select_platform_query_1",
              type: "function",
              function: {
                name: "select_skill_rainbond-platform-query",
                arguments: "{}",
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_enterprises_1",
              type: "function",
              function: {
                name: "rainbond_query_enterprises",
                arguments: "{}",
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "当前企业为 Demo Enterprise。",
          finish_reason: "stop",
        }),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_query_enterprises",
          description: "Query enterprises visible to the current user.",
          inputSchema: { type: "object", properties: {} },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [{ enterprise_id: "eid-1", enterprise_name: "Demo Enterprise" }],
          total: 1,
        },
        content: [],
      })),
    };
    const controller = createCopilotController({
      llmClient,
      sessionStore,
      queryToolClientFactory: async () => queryToolClient as any,
    });

    const { session, stream } = await createSessionAndRun({
      controller,
      message: "帮我查询当前企业的信息",
      context: {
        enterprise_id: "eid-1",
        team_name: "team-a",
        region_name: "region-a",
        app_id: "1",
      },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledTimes(1);
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_query_enterprises",
      {},
      expect.anything()
    );
    expect(llmClient.chat).toHaveBeenCalledTimes(3);
    expect(llmClient.chat.mock.calls[1][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining("Fixed query contract"),
        }),
      ])
    );
    const storedSession = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    expect(storedSession?.pendingWorkflowContinuation).toMatchObject({
      selectedWorkflow: "rainbond-platform-query",
      activeSkillIds: ["rainbond-platform-query"],
    });
    expect(stream.events.at(-1)).toMatchObject({
      type: "run.status",
      data: { status: "done" },
    });
  });

  it("keeps the selected narrative active for a short follow-up turn", async () => {
    const sessionStore = createInMemorySessionStore();
    const skillRouter = fixedSkillRouter("rainbond-fullstack-troubleshooter");
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "继续按排障流程处理。",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient,
      sessionStore,
      skillRouter,
    });

    const first = await createSessionAndRun({
      controller,
      message: "应用运行异常，帮我排查",
    });
    await controller.createMessageRun({
      actor,
      params: { sessionId: first.session.data.session_id },
      body: { message: "继续", stream: true },
    });

    expect(skillRouter.route).toHaveBeenCalledTimes(1);
    expect(llmClient.chat).toHaveBeenCalledTimes(2);
    expect(llmClient.chat.mock.calls[1][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining("Rainbond Fullstack Troubleshooter"),
        }),
        expect.objectContaining({ role: "user", content: "继续" }),
      ])
    );
  });

  it("treats affirmative replies as continuation for pending workflow actions", async () => {
    const sessionStore = createInMemorySessionStore();
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({ llmClient, sessionStore });
    const session = await controller.createSession({
      actor,
      body: { context: { ...appContext, app_id: "158" } },
    });
    const currentSession = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    await sessionStore.update({
      ...currentSession,
      pendingWorkflowAction: {
        kind: "mcp_tool",
        toolName: "rainbond_rollback_app_version_snapshot",
        requiresApproval: true,
        risk: "high",
        scope: "app",
        description: "回滚当前应用到快照版本 1.0.2",
        arguments: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: 158,
          version_id: 38,
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "是的", stream: true },
    });
    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();
    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);
  });
});
