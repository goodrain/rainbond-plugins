// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCopilotController } from "../../../src/server/controllers/copilot-controller";
import { ServerLlmExecutor } from "../../../src/server/runtime/server-llm-executor";
import { createInMemoryRunStore } from "../../../src/server/stores/run-store";
import { createInMemorySessionStore } from "../../../src/server/stores/session-store";
import {
  createInMemoryApprovalPolicyStore,
} from "../../../src/server/stores/approval-policy-store";

async function waitForEvents(
  controller: ReturnType<typeof createCopilotController>,
  actor: any,
  params: { sessionId: string; runId: string },
  afterSequence: string,
  predicate: (events: Array<{ type: string; data: Record<string, any> }>) => boolean
) {
  let lastStream = await controller.streamRunEvents({
    actor,
    params,
    query: { after_sequence: afterSequence },
  });

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate(lastStream.events as any)) {
      return lastStream;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    lastStream = await controller.streamRunEvents({
      actor,
      params,
      query: { after_sequence: afterSequence },
    });
  }

  return lastStream;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("copilot event stream", () => {
  const mockActionAdapter = {
    getComponentStatus: vi.fn(async (input: { name: string }) => ({
      name: input.name,
      status: "running",
      memory: 1024,
    })),
    getComponentLogs: vi.fn(async (input: { name: string; lines?: number }) => ({
      name: input.name,
      logs: Array.from({ length: input.lines || 20 }, (_, index) => `log-${index + 1}`),
    })),
    restartComponent: vi.fn(async (input: { name: string }) => ({
      name: input.name,
      status: "running",
    })),
    scaleComponentMemory: vi.fn(async (input: { name: string; memory: number }) => ({
      name: input.name,
      memory: input.memory,
    })),
  };

  it("uses llm-generated assistant content for general chat when an llm client is provided", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "你好！我是 Rainbond Copilot，我可以帮你检查组件状态、查看日志和处理审批操作。",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "你好", stream: true },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message.completed")
    );

    expect(llmClient.chat).toHaveBeenCalled();
    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "chat.message.started",
      "chat.message.delta",
      "chat.message.completed",
      "chat.message",
      "run.status",
    ]);
    expect(
      stream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: "你好！我是 Rainbond Copilot，我可以帮你检查组件状态、查看日志和处理审批操作。",
    });
  });

  it("emits a fixed suggested-actions event when the assistant reply contains multiple plans", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: [
          "当前建议优先走方案A。",
          "",
          "<RB_SUGGESTED_ACTIONS>",
          "{",
          '  "summary": "后续建议",',
          '  "actions": [',
          "    {",
          '      "action_id": "sa_scale_component_memory",',
          '      "option_key": "A",',
          '      "label": "调回合理资源",',
          '      "description": "将组件调整到 250m CPU / 512MB 内存",',
          '      "recommended": true',
          "    },",
          "    {",
          '      "option_key": "B",',
          '      "label": "先抓日志",',
          '      "description": "先查看最近 200 行日志再决定是否修复"',
          "    }",
          "  ]",
          "}",
          "</RB_SUGGESTED_ACTIONS>",
          "",
        ].join("\n"),
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "帮我给出修复方案", stream: true },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.suggested_actions")
    );

    const suggestedEvent = stream.events.find(
      (event) => event.type === "chat.suggested_actions"
    );
    const assistantMessage = stream.events.find(
      (event) => event.type === "chat.message"
    );
    expect(suggestedEvent).toBeTruthy();
    expect(assistantMessage?.data.content).not.toContain("<RB_SUGGESTED_ACTIONS>");
    expect(suggestedEvent?.data).toMatchObject({
      summary: "后续建议",
      actions: [
        expect.objectContaining({
          actionId: "sa_scale_component_memory",
          optionKey: "A",
          label: "调回合理资源",
          description: "将组件调整到 250m CPU / 512MB 内存",
          recommended: true,
          source: "llm_structured",
        }),
        expect.objectContaining({
          actionId: "structured:B",
          optionKey: "B",
          label: "先抓日志",
          description: "先查看最近 200 行日志再决定是否修复",
          source: "llm_structured",
        }),
      ],
    });
  });

  it("emits assistant message started, delta, and completed events for streamed llm text", async () => {
    const llmClient = {
      streamChat: vi.fn(async (_messages, _tools, onChunk) => {
        await onChunk?.("你好");
        await onChunk?.("，");
        await onChunk?.("Rainbond");
        return {
          content: "你好，Rainbond",
          finish_reason: "stop",
        };
      }),
      chat: vi.fn(async () => ({
        content: "fallback",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient: llmClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "你好", stream: true },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message")
    );

    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "chat.message.started",
      "chat.message.delta",
      "chat.message.delta",
      "chat.message.delta",
      "chat.message.completed",
      "chat.message",
      "run.status",
    ]);
    expect(stream.events[1].data).toMatchObject({
      message_id: expect.any(String),
      role: "assistant",
    });
    expect(stream.events[2].data).toMatchObject({
      message_id: stream.events[1].data.message_id,
      delta: "你好",
    });
    expect(stream.events[5].data).toMatchObject({
      message_id: stream.events[1].data.message_id,
      content: "你好，Rainbond",
    });
    expect(stream.events[6].data).toMatchObject({
      message_id: stream.events[1].data.message_id,
      content: "你好，Rainbond",
    });
    expect(llmClient.streamChat).toHaveBeenCalled();
  });

  it("persists streamed assistant text into the next turn context when final response content is empty", async () => {
    const llmClient = {
      streamChat: vi.fn(async (messages, _tools, onChunk) => {
        if (llmClient.streamChat.mock.calls.length === 1) {
          await onChunk?.("请选择 ruoyi-admin、ruoyi-ui，或两者都要。");
          return {
            content: "",
            finish_reason: "stop",
          };
        }

        const transcript = messages
          .map((message: any) => `${message.role}:${message.content}`)
          .join("\n");
        return {
          content: transcript.includes("请选择 ruoyi-admin、ruoyi-ui，或两者都要。")
            ? "已选择两个模块"
            : "缺少上下文",
          finish_reason: "stop",
        };
      }),
      chat: vi.fn(async () => ({
        content: "fallback",
        finish_reason: "stop",
      })),
    };
    const controller = createCopilotController({
      llmClient: llmClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({ actor, body: {} });
    const firstRun = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "部署 RuoYi-Vue", stream: true },
    });
    await waitForEvents(
      controller,
      actor,
      { sessionId: session.data.session_id, runId: firstRun.data.run_id },
      "0",
      (events) => events.some((event) => event.type === "run.status" && event.data.status === "done")
    );

    const secondRun = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "两个都要", stream: true },
    });
    const secondStream = await waitForEvents(
      controller,
      actor,
      { sessionId: session.data.session_id, runId: secondRun.data.run_id },
      "0",
      (events) => events.some((event) => event.type === "run.status" && event.data.status === "done")
    );

    expect(llmClient.streamChat).toHaveBeenCalledTimes(2);
    expect(
      secondStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      content: "已选择两个模块",
    });
  });

  it("tries the llm multi-step executor before falling back to the legacy planner when llm is not explicitly disabled", async () => {
    const executeSpy = vi
      .spyOn(ServerLlmExecutor.prototype, "execute")
      .mockResolvedValueOnce(true);

    const controller = createCopilotController({
      actionAdapter: mockActionAdapter as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });

    await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message:
          "新增一个环境变量BB=w,然后将手动伸缩内存改为1GB,cpu改为1Core，然后建立快照，最后关闭这个应用",
        stream: true,
      },
    });

    expect(executeSpy).toHaveBeenCalled();
    expect(mockActionAdapter.scaleComponentMemory).not.toHaveBeenCalled();

    executeSpy.mockRestore();
  });

  it("injects current session context into the llm prompt and enriches query tool inputs from context", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_team_apps_1",
              type: "function",
              function: {
                name: "rainbond_get_team_apps",
                arguments: JSON.stringify({}),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_team_apps",
          description: "Get application list under the specified team and region.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
            required: ["team_name", "region_name"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [],
          total: 0,
          page: 1,
          page_size: 20,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "jabrm8l6",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "jabrm8l6",
          region_name: "rainbond",
          page: "/team/jabrm8l6/region/rainbond/index",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "请帮我查看当前团队的应用列表", stream: true },
    });

    await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(llmClient.chat.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining("team_name: jabrm8l6"),
        }),
        expect.objectContaining({
          role: "system",
          content: expect.stringContaining("region_name: rainbond"),
        }),
      ])
    );
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_get_team_apps",
      expect.objectContaining({
        team_name: "jabrm8l6",
        region_name: "rainbond",
      }),
      expect.anything()
    );
    expect(llmClient.chat.mock.calls[0][1]).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          function: expect.objectContaining({
            name: "rainbond_query_teams",
          }),
        }),
        expect.objectContaining({
          function: expect.objectContaining({
            name: "rainbond_query_regions",
          }),
        }),
        expect.objectContaining({
          function: expect.objectContaining({
            name: "rainbond_query_apps",
          }),
        }),
      ])
    );
  });

  it("preserves reasoning_content across tool call continuations", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          reasoning_content: "先确认当前团队应用列表，再决定下一步。",
          tool_calls: [
            {
              id: "tool_team_apps_reasoning_1",
              type: "function",
              function: {
                name: "rainbond_get_team_apps",
                arguments: JSON.stringify({}),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "已完成查询。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_team_apps",
          description: "Get application list under the specified team and region.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
            required: ["team_name", "region_name"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [],
          total: 0,
          page: 1,
          page_size: 20,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "jabrm8l6",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "jabrm8l6",
          region_name: "rainbond",
          page: "/team/jabrm8l6/region/rainbond/index",
        },
      },
    });

    await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "请帮我查看当前团队的应用列表", stream: true },
    });

    const secondCallMessages = llmClient.chat.mock.calls[1][0];
    expect(secondCallMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          reasoning_content: "先确认当前团队应用列表，再决定下一步。",
          tool_calls: [
            expect.objectContaining({
              function: expect.objectContaining({
                name: "rainbond_get_team_apps",
              }),
            }),
          ],
        }),
      ])
    );
  });

  it("routes enterprise mutable MCP tool calls into approval flow", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_region_update_1",
            type: "function",
            function: {
              name: "rainbond_update_region",
              arguments: JSON.stringify({
                region_name: "rainbond",
                desc: "agent",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_query_regions",
          description: "Query regions.",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
        {
          name: "rainbond_update_region",
          description: "Update cluster metadata.",
          inputSchema: {
            type: "object",
            properties: {
              region_name: { type: "string" },
              desc: { type: "string" },
            },
            required: ["region_name"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          page: "/enterprise/clusters",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "把默认集群的集群简介修改为 agent", stream: true },
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message.completed")
    );

    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);
    expect(stream.events[1]).toMatchObject({
      type: "approval.requested",
      data: {
        description: "将集群 rainbond 的简介修改为 agent",
        risk: "medium",
        level_label: "警告",
        scope: "enterprise",
        scope_label: "企业级",
      },
    });
    expect(queryToolClient.callTool).not.toHaveBeenCalled();
  });

  it("routes team-level create_app MCP tool calls into approval flow", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_create_app_1",
            type: "function",
            function: {
              name: "rainbond_create_app",
              arguments: JSON.stringify({
                app_name: "agent-demo",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_team_apps",
          description: "Get team apps.",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
        {
          name: "rainbond_create_app",
          description: "Create application",
          inputSchema: {
            type: "object",
            properties: {
              app_name: { type: "string" },
            },
            required: ["app_name"],
          },
        },
      ]),
      callTool: vi.fn(async (name: string) => {
        if (name === "rainbond_get_app_detail") {
          return {
            isError: false,
            structuredContent: {
              group_name: "中文应用",
              app_id: 134,
            },
            content: [],
          };
        }
        return {
          isError: false,
          structuredContent: {},
          content: [],
        };
      }),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "demo-team",
          region_name: "rainbond",
          page: "/team/demo-team/region/rainbond/index",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "创建一个名为 agent-demo 的应用", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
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
        description: "创建应用 agent-demo",
        risk: "medium",
        level_label: "警告",
        scope: "team",
        scope_label: "团队级",
      },
    });
    expect(queryToolClient.callTool).not.toHaveBeenCalled();
  });

  it("executes low-risk app-level mutable MCP tools directly", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_check_helm_1",
              type: "function",
              function: {
                name: "rainbond_check_helm_app",
                arguments: JSON.stringify({
                  repo_name: "bitnami",
                  chart_name: "nginx",
                  name: "demo-nginx",
                  version: "1.0.0",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_check_helm_app",
          description: "Check helm application information before generating template or deployment.",
          // The real Console MCP schema for rainbond_check_helm_app accepts
          // team_name / region_name / app_id; declaring them lets the
          // executor's enrichQueryToolInput inject context-derived values.
          // Tools whose schema omits these fields do NOT get them injected
          // (see commit 211a32b — "only inject context fields the tool
          // declares" — which fixed the Console NoneType crash on
          // get_component_build_logs).
          inputSchema: {
            type: "object",
            properties: {
              repo_name: { type: "string" },
              chart_name: { type: "string" },
              name: { type: "string" },
              version: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
            },
            required: ["repo_name", "chart_name", "name", "version"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          chart_name: "nginx",
          name: "demo-nginx",
          version: "1.0.0",
          checked: true,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "demo-team",
          region_name: "rainbond",
          app_id: "134",
          page: "/team/demo-team/region/rainbond/apps/134/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "校验这个 Helm 应用参数", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "chat.trace",
      "chat.trace",
      "chat.message",
      "run.status",
    ]);
    expect(stream.events[1].data).toMatchObject({
      trace_id: expect.any(String),
      tool_name: "rainbond_check_helm_app",
    });
    expect(stream.events[2].data).toMatchObject({
      trace_id: stream.events[1].data.trace_id,
      tool_name: "rainbond_check_helm_app",
    });
    // The third argument is CallToolOptions (signal/timeoutMs), threaded
    // by the run-loop abort closure (P0-3 step 1). Match it loosely so the
    // assertion only validates name + enriched args.
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_check_helm_app",
      expect.objectContaining({
        repo_name: "bitnami",
        chart_name: "nginx",
        name: "demo-nginx",
        version: "1.0.0",
        team_name: "demo-team",
        region_name: "rainbond",
        app_id: 134,
      }),
      expect.anything()
    );
  });

  it("routes high-risk app-level mutable MCP tools into approval flow", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_delete_app_1",
            type: "function",
            function: {
              name: "rainbond_delete_app",
              arguments: JSON.stringify({
                app_id: 134,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_delete_app",
          description: "Delete an application.",
          inputSchema: {
            type: "object",
            properties: {
              app_id: { type: "integer" },
            },
            required: ["app_id"],
          },
        },
      ]),
      callTool: vi.fn(async (name: string) => {
        if (name === "rainbond_get_app_detail") {
          return {
            isError: false,
            structuredContent: {
              group_name: "中文应用",
              app_id: 134,
            },
            content: [],
          };
        }
        return {
          isError: false,
          structuredContent: {},
          content: [],
        };
      }),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "demo-team",
          region_name: "rainbond",
          app_id: "134",
          page: "/team/demo-team/region/rainbond/apps/134/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "删除当前应用", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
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
        description: "删除应用 中文应用，该操作可能不可逆",
        risk: "high",
        level_label: "危险",
        scope: "app",
        scope_label: "应用级",
      },
    });
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_get_app_detail",
      {
        team_name: "demo-team",
        region_name: "rainbond",
        app_id: 134,
      }
    );
  });

  it("executes low-risk component summary mutable MCP tools directly", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_component_probe_summary_1",
              type: "function",
              function: {
                name: "rainbond_manage_component_probe",
                arguments: JSON.stringify({
                  operation: "summary",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_probe",
          description: "Manage component probes.",
          // Declare context fields so enrichQueryToolInput injects them.
          // Without this, only 'operation' would arrive at the call site.
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              enterprise_id: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
            required: ["operation"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          probe_count: 1,
          operation: "summary",
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "demo-team",
          region_name: "rainbond",
          app_id: "134",
          component_id: "svc-1",
          page: "/team/demo-team/region/rainbond/apps/134/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "查看当前组件的探针概况", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "chat.trace",
      "chat.trace",
      "chat.message",
      "run.status",
    ]);
    // Third arg is CallToolOptions (signal/timeoutMs) from the run-loop
    // abort closure (P0-3 step 1); match it loosely.
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_manage_component_probe",
      {
        operation: "summary",
        enterprise_id: "ent_123",
        team_name: "demo-team",
        region_name: "rainbond",
        app_id: 134,
        service_id: "svc-1",
      },
      expect.anything()
    );
  });

  it("routes component operate_app actions into component-scoped approval flow", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_component_restart_1",
            type: "function",
            function: {
              name: "rainbond_operate_app",
              arguments: JSON.stringify({
                action: "restart",
                service_ids: ["svc-1"],
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_operate_app",
          description: "Batch operate application components.",
          inputSchema: {
            type: "object",
            properties: {
              action: { type: "string" },
              service_ids: {
                type: "array",
                items: { type: "string" },
              },
            },
            required: ["action"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "demo-team",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "demo-team",
          region_name: "rainbond",
          app_id: "134",
          component_id: "svc-1",
          page: "/team/demo-team/region/rainbond/apps/134/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "重启当前组件", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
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
        description: "重启组件 svc-1",
        risk: "medium",
        level_label: "警告",
        scope: "component",
        scope_label: "组件级",
      },
    });
    // The mutating tool itself MUST NOT execute before approval. The
    // service-id resolver may invoke rainbond_query_components silently
    // to validate service_ids before queuing approval — that's expected
    // and not a violation of the approval gate.
    const callsToOperateApp = queryToolClient.callTool.mock.calls.filter(
      ([toolName]) => toolName === "rainbond_operate_app"
    );
    expect(callsToOperateApp).toHaveLength(0);
  });

  it("keeps follow-up mutable tool actions from the same sentence instead of dropping the second one", async () => {
    const sessionStore = createInMemorySessionStore();
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_env_1",
            type: "function",
            function: {
              name: "rainbond_manage_component_envs",
              arguments: JSON.stringify({
                operation: "upsert",
                envs: [
                  {
                    name: "MYSQL_HOST",
                    attr_name: "MYSQL_HOST",
                    attr_value: "db.default",
                  },
                ],
              }),
            },
          },
          {
            id: "tool_port_1",
            type: "function",
            function: {
              name: "rainbond_manage_component_ports",
              arguments: JSON.stringify({
                operation: "enable_outer",
                port: 8080,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component envs.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              envs: { type: "array" },
            },
          },
        },
        {
          name: "rainbond_manage_component_ports",
          description: "Manage component ports.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              port: { type: "integer" },
            },
          },
        },
      ]),
      callTool: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === "rainbond_manage_component_envs") {
          return {
            isError: false,
            structuredContent: {
              updated: true,
              service_id: input.service_id,
            },
            content: [],
          };
        }
        return {
          isError: false,
          structuredContent: {
            updated: true,
            service_id: input.service_id,
          },
          content: [],
        };
      }),
    };

    const controller = createCopilotController({
      llmClient,
      sessionStore,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "team-a",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "12",
          component_id: "svc-direct",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "把 MYSQL_HOST 改成 db.default，并且把 8080 端口开放到外网",
        stream: true,
      },
    });

    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const storedSessionAfterQueue = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    expect(storedSessionAfterQueue?.pendingWorkflowAction).toMatchObject({
      toolName: "rainbond_manage_component_envs",
      followUpActions: [
        expect.objectContaining({
          toolName: "rainbond_manage_component_ports",
          requiresApproval: true,
        }),
      ],
    });

    const firstApprovalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId: firstApprovalId },
      body: { decision: "approved", comment: "先执行第一步" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const resumedAfterFirstApproval = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    expect(resumedAfterFirstApproval.events.map((event) => event.type)).toContain(
      "approval.requested"
    );

    const storedSessionAfterFirstApproval = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    expect(storedSessionAfterFirstApproval?.pendingWorkflowAction).toMatchObject({
      toolName: "rainbond_manage_component_ports",
    });
  });

  it("persists a non-approval follow-up before execution and preserves a terminal run", async () => {
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    let releaseFollowUp: (() => void) | undefined;
    const followUpStarted = new Promise<void>((resolve) => {
      releaseFollowUp = resolve;
    });
    let completeFollowUp: (() => void) | undefined;
    const followUpResult = new Promise<any>((resolve) => {
      completeFollowUp = () =>
        resolve({
          isError: false,
          structuredContent: { service: { status: "running" } },
          content: [],
        });
    });
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: null,
          tool_calls: [
            {
              id: "tool_mutation",
              type: "function",
              function: {
                name: "rainbond_manage_component_envs",
                arguments: JSON.stringify({
                  operation: "upsert",
                  envs: [{ name: "MODE", attr_value: "safe" }],
                }),
              },
            },
            {
              id: "tool_follow_up",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: "{}",
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValue({ content: "done", finish_reason: "stop" }),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component envs.",
          inputSchema: { type: "object", properties: {} },
        },
        {
          name: "rainbond_get_component_summary",
          description: "Get component summary.",
          inputSchema: { type: "object", properties: {} },
        },
      ]),
      callTool: vi.fn(async (name: string) => {
        if (name === "rainbond_get_component_summary") {
          releaseFollowUp?.();
          return followUpResult;
        }
        return {
          isError: false,
          structuredContent: { updated: true },
          content: [],
        };
      }),
    };
    const controller = createCopilotController({
      llmClient,
      sessionStore,
      runStore,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "team-a",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
    };
    const session = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          region_name: "region-a",
          component_id: "svc-1",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "更新配置后检查组件", stream: true },
    });
    const initial = await waitForEvents(
      controller,
      actor,
      { sessionId: session.data.session_id, runId: run.data.run_id },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    await controller.decideApproval({
      actor,
      params: { approvalId: initial.events.find((event) => event.type === "approval.requested")!.data.approval_id },
      body: { decision: "approved" },
    });
    await followUpStarted;

    await expect(
      sessionStore.getById(session.data.session_id, actor.tenantId)
    ).resolves.toMatchObject({
      pendingWorkflowAction: {
        toolName: "rainbond_get_component_summary",
        toolCallId: "tool_follow_up",
      },
    });

    const running = await runStore.getById(run.data.run_id, actor.tenantId);
    await runStore.update({
      ...running!,
      status: "failed",
      errorMessage: "external recovery stopped this run",
      finishedAt: new Date().toISOString(),
    });
    completeFollowUp?.();
    await vi.waitFor(async () => {
      await expect(
        sessionStore.getById(session.data.session_id, actor.tenantId)
      ).resolves.toMatchObject({ pendingWorkflowAction: undefined });
    });
    await expect(
      runStore.getById(run.data.run_id, actor.tenantId)
    ).resolves.toMatchObject({
      status: "failed",
      errorMessage: "external recovery stopped this run",
    });
  });

  it("continues the llm tool loop after approval using the approved tool result", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_mutate_1",
              type: "function",
              function: {
                name: "rainbond_manage_component_envs",
                arguments: JSON.stringify({
                  operation: "upsert",
                  envs: [
                    {
                      name: "MYSQL_HOST",
                      attr_name: "MYSQL_HOST",
                      attr_value: "db.default",
                    },
                  ],
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_summary_1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({}),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "环境变量已更新，组件当前状态正常。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component envs.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              envs: { type: "array" },
            },
          },
        },
        {
          name: "rainbond_get_component_summary",
          description: "Get component summary.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
          },
        },
      ]),
      callTool: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === "rainbond_manage_component_envs") {
          return {
            isError: false,
            structuredContent: {
              updated: true,
              service_id: input.service_id,
            },
            content: [],
          };
        }

        return {
          isError: false,
          structuredContent: {
            service: {
              component_name: "svc-direct",
              min_memory: 1024,
            },
            status: {
              status: "running",
            },
          },
          content: [],
        };
      }),
    };

    const controller = createCopilotController({
      llmClient,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "team-a",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "12",
          component_id: "svc-direct",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "把 MYSQL_HOST 改成 db.default，改完后帮我确认组件状态",
        stream: true,
      },
    });

    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "执行并继续" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const resumedStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      () => llmClient.chat.mock.calls.length >= 3
    );

    expect(llmClient.chat).toHaveBeenCalledTimes(3);
    expect(llmClient.chat.mock.calls[1][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "assistant",
          tool_calls: [
            expect.objectContaining({
              id: "tool_mutate_1",
              function: expect.objectContaining({
                name: "rainbond_manage_component_envs",
              }),
            }),
          ],
        }),
        expect.objectContaining({
          role: "tool",
          name: "rainbond_manage_component_envs",
          tool_call_id: "tool_mutate_1",
        }),
      ])
    );
    expect(resumedStream.events.at(-1)).toMatchObject({
      type: "run.status",
      data: { status: "done" },
    });
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("svc-direct"),
    });
  });

  it("resumes an approved Feishu tool call in the original conversation scope", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_feishu_mutate_1",
              type: "function",
              function: {
                name: "rainbond_manage_component_envs",
                arguments: JSON.stringify({
                  operation: "upsert",
                  envs: [
                    {
                      name: "FEISHU_TEST",
                      attr_name: "FEISHU_TEST",
                      attr_value: "enabled",
                    },
                  ],
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "飞书审批后的操作已执行。",
          finish_reason: "stop",
        }),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component envs.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              envs: { type: "array" },
            },
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: { updated: true },
        content: [],
      })),
    };
    const controller = createCopilotController({
      llmClient,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "enterprise-feishu",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-feishu",
      userId: "feishu-user-1",
      username: "feishu-user-1",
      sourceSystem: "feishu",
      authMode: "internal" as const,
      roles: ["enterprise_admin"],
    };
    const scope = {
      channel: "feishu" as const,
      conversationKey: "cli:enterprise-feishu:chat-1",
    };

    const session = await controller.createSession({
      actor,
      scope,
      body: {
        context: {
          source: "feishu",
          enterprise_id: "eid-feishu",
          team_name: "team-a",
          region_name: "region-a",
          app_id: "12",
          component_id: "svc-direct",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      scope,
      params: { sessionId: session.data.session_id },
      body: { message: "添加环境变量", stream: true },
    });
    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const approvalId = initialStream.events.find(
      (event) => event.type === "approval.requested"
    )?.data.approval_id;
    expect(approvalId).toBeTruthy();
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "飞书卡片确认" },
    });

    const resumedStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      (events) =>
        events.some(
          (event) =>
            event.type === "run.status" && event.data.status === "done"
        )
    );

    expect(queryToolClient.callTool).toHaveBeenCalledTimes(1);
    expect(llmClient.chat).toHaveBeenCalledTimes(2);
    expect(resumedStream.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "chat.message.completed",
          data: expect.objectContaining({
            content: expect.stringContaining("已执行"),
          }),
        }),
        expect.objectContaining({
          type: "run.status",
          data: expect.objectContaining({ status: "done" }),
        }),
      ])
    );
  });

  it("does not request another approval when the llm repeats a successfully approved component delete", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_delete_1",
              type: "function",
              function: {
                name: "rainbond_delete_component",
                arguments: JSON.stringify({
                  service_id: "svc-ui",
                  service_cname: "ruoyi-ui",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_delete_2",
              type: "function",
              function: {
                name: "rainbond_delete_component",
                arguments: JSON.stringify({
                  service_id: "svc-ui",
                  service_cname: "ruoyi-ui",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "ruoyi-ui 已删除，未重复执行删除。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_delete_component",
          description: "Delete component.",
          inputSchema: {
            type: "object",
            properties: {
              service_id: { type: "string" },
              service_cname: { type: "string" },
            },
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          deleted: true,
          service_id: "svc-ui",
          service_cname: "ruoyi-ui",
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "team-a",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "12",
          component_id: "svc-ui",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "删除重复组件 ruoyi-ui",
        stream: true,
      },
    });

    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const approvalId = initialStream.events.find(
      (event) => event.type === "approval.requested"
    )?.data.approval_id;
    expect(approvalId).toBeTruthy();

    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "删除重复组件" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const resumedStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      String(initialStream.events.at(-1)?.sequence ?? 0),
      (events) => events.some((event) => event.type === "run.status" && event.data.status === "done")
    );

    const requestedApprovals = [
      ...initialStream.events,
      ...resumedStream.events,
    ].filter((event) => event.type === "approval.requested");
    expect(requestedApprovals).toHaveLength(1);
    expect(
      queryToolClient.callTool.mock.calls.filter(
        ([name]) => name === "rainbond_delete_component"
      )
    ).toHaveLength(1);
    expect(llmClient.chat).toHaveBeenCalledTimes(3);
  });

  it("resumes the llm loop after multiple approved actions so it can continue planning later steps", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_start_1",
              type: "function",
              function: {
                name: "rainbond_operate_app",
                arguments: JSON.stringify({
                  action: "start",
                }),
              },
            },
            {
              id: "tool_env_1",
              type: "function",
              function: {
                name: "rainbond_manage_component_envs",
                arguments: JSON.stringify({
                  operation: "upsert",
                  envs: [
                    {
                      name: "CC",
                      attr_name: "CC",
                      attr_value: "ff",
                    },
                  ],
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_snapshot_1",
              type: "function",
              function: {
                name: "rainbond_create_app_version_snapshot",
                arguments: JSON.stringify({
                  version: "v1.0.3",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "三个步骤都已完成。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_operate_app",
          description: "Operate app.",
          inputSchema: {
            type: "object",
            properties: {
              action: { type: "string" },
            },
          },
        },
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component envs.",
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              envs: { type: "array" },
            },
          },
        },
        {
          name: "rainbond_create_app_version_snapshot",
          description: "Create app version snapshot.",
          inputSchema: {
            type: "object",
            properties: {
              version: { type: "string" },
            },
          },
        },
      ]),
      callTool: vi.fn(async (name: string, input: Record<string, unknown>) => {
        if (name === "rainbond_operate_app") {
          return {
            isError: false,
            structuredContent: {
              action: "start",
              app_id: input.app_id,
            },
            content: [],
          };
        }

        if (name === "rainbond_manage_component_envs") {
          return {
            isError: false,
            structuredContent: {
              updated: true,
              service_id: input.service_id,
            },
            content: [],
          };
        }

        return {
          isError: false,
          structuredContent: {
            snapshot: {
              version: "v1.0.3",
            },
          },
          content: [],
        };
      }),
    };

    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const controller = createCopilotController({
      llmClient,
      queryToolClientFactory: async () => queryToolClient as any,
      sessionStore,
      runStore,
    });
    const actor = {
      tenantId: "team-a",
      tenantName: "team-a",
      regionName: "region-a",
      enterpriseId: "eid-1",
      userId: "u_1",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: [],
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          team_name: "team-a",
          region_name: "region-a",
          app_id: "134",
          component_id: "svc-direct",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "启动当前应用并添加环境变量CC=ff,最后建立一个新的快照",
        stream: true,
      },
    });

    const firstStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });
    const firstApprovalId = firstStream.events[1].data.approval_id;
    const runAfterFirstPause = await runStore.getById(run.data.run_id, actor.tenantId);
    expect(runAfterFirstPause?.executionState?.pendingApprovals[0]).toMatchObject({
      toolName: "rainbond_operate_app",
      toolCallId: "tool_start_1",
    });

    await controller.decideApproval({
      actor,
      params: { approvalId: firstApprovalId },
      body: { decision: "approved", comment: "先启动" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    const secondApprovalStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      (events) => events.some((event) => event.type === "approval.requested")
    );
    const secondApprovalId = secondApprovalStream.events.find(
      (event) => event.type === "approval.requested"
    ).data.approval_id;
    const runAfterSecondPause = await runStore.getById(run.data.run_id, actor.tenantId);
    expect(runAfterSecondPause?.executionState?.pendingApprovals[0]).toMatchObject({
      toolName: "rainbond_manage_component_envs",
      toolCallId: "tool_env_1",
    });
    expect(runAfterSecondPause?.executionState?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "tool",
          name: "rainbond_operate_app",
          tool_call_id: "tool_start_1",
        }),
      ])
    );

    await controller.decideApproval({
      actor,
      params: { approvalId: secondApprovalId },
      body: { decision: "approved", comment: "再改环境变量" },
    });

    const finalStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      String(secondApprovalStream.events.at(-1).sequence),
      (events) =>
        llmClient.chat.mock.calls.length >= 3 &&
        events.some((event) => event.type === "run.status")
    );

    expect(llmClient.chat).toHaveBeenCalledTimes(3);
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_create_app_version_snapshot",
      expect.objectContaining({
        version: "v1.0.3",
      }),
      expect.anything()
    );
    expect(finalStream.events.at(-1)).toMatchObject({
      type: "run.status",
      data: { status: "done" },
    });
  });

  it("routes snapshot rollback requests into approval with the resolved snapshot version id", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [
            { version_id: 39, version: "1.0.3" },
            { version_id: 38, version: "1.0.2" },
            { version_id: 37, version: "1.0.1" },
          ],
          total: 3,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          app_id: "158",
          page: "/team/kz5igqh4/region/rainbond/apps/158/version",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "回滚到1.0.2的快照版本", stream: true },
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
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_list_app_version_snapshots",
      {
        team_name: "kz5igqh4",
        region_name: "rainbond",
        app_id: 158,
      }
    );
    expect(stream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);
    expect(stream.events[1]).toMatchObject({
      type: "approval.requested",
      data: {
        description: "回滚当前应用到快照版本 1.0.2",
        risk: "high",
        level_label: "危险",
        scope: "app",
        scope_label: "应用级",
      },
    });
  });

  it("queues rollback-to-previous-version and close-app as pending approvals for version-center confirmation prompts", async () => {
    const sessionStore = createInMemorySessionStore();
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [
            { version_id: 39, version: "1.0.3" },
            { version_id: 38, version: "1.0.2" },
            { version_id: 37, version: "1.0.1" },
          ],
          total: 3,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
      sessionStore,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          app_id: "158",
          page: "/team/kz5igqh4/region/rainbond/apps/158/version",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "回滚快照到上一个版本后关闭整个应用", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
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
        description: "回滚当前应用到快照版本 1.0.2",
      },
    });

    const storedSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    expect(storedSession.data.pending_workflow_action).toMatchObject({
      tool_name: "rainbond_rollback_app_version_snapshot",
      requires_approval: true,
      arguments: expect.objectContaining({
        version_id: 38,
      }),
    });
    const internalSession = await sessionStore.getById(
      session.data.session_id,
      actor.tenantId
    );
    expect(internalSession?.pendingWorkflowAction?.followUpActions).toMatchObject([
      expect.objectContaining({
        toolName: "rainbond_operate_app",
        arguments: expect.objectContaining({
          action: "stop",
          app_id: 158,
        }),
      }),
    ]);
  });

  it("adds a generated k8s_app when creating a new app from a snapshot version", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_snapshot_copy_1",
            type: "function",
            function: {
              name: "rainbond_create_app_from_snapshot_version",
              arguments: JSON.stringify({
                source_app_id: 158,
                version_id: 39,
                target_app_name: "demo-mcp",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_create_app_from_snapshot_version",
          description: "Create a new app directly from a snapshot-generated hidden template.",
          // Declare team_name / region_name so enrichQueryToolInput
          // injects context-derived values into the queued approval
          // arguments (the assertion below requires both).
          inputSchema: {
            type: "object",
            properties: {
              source_app_id: { type: "integer" },
              version_id: { type: "integer" },
              target_app_name: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
            required: ["source_app_id", "version_id", "target_app_name"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          app_id: "158",
          page: "/team/kz5igqh4/region/rainbond/apps/158/version",
        },
      },
    });
    await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "基于1.0.3版本的快照新建一个demo-mcp的应用", stream: true },
    });

    const currentSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    const pendingAction = currentSession.data.pending_workflow_action as any;

    expect(pendingAction).toMatchObject({
      tool_name: "rainbond_create_app_from_snapshot_version",
      requires_approval: true,
      arguments: expect.objectContaining({
        team_name: "kz5igqh4",
        region_name: "rainbond",
        source_app_id: 158,
        version_id: 39,
        target_app_name: "demo-mcp",
      }),
    });
    expect(String(pendingAction.arguments.k8s_app)).toMatch(
      /^demo-mcp-[a-z0-9]{6}$/
    );
  });

  it("adds a generated k8s_app when creating a new app via rainbond_create_app", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_create_app_1",
            type: "function",
            function: {
              name: "rainbond_create_app",
              arguments: JSON.stringify({
                app_name: "pinpoint",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_create_app",
          description: "Create an application in the specified team and region.",
          inputSchema: {
            type: "object",
            properties: {
              app_name: { type: "string" },
              k8s_app: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
            required: ["team_name", "region_name", "app_name"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          page: "/team/kz5igqh4/region/rainbond/apps",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "创建一个名为 pinpoint 的应用", stream: true },
    });

    await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const currentSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    const pendingAction = currentSession.data.pending_workflow_action as any;

    expect(pendingAction).toMatchObject({
      tool_name: "rainbond_create_app",
      requires_approval: true,
      arguments: expect.objectContaining({
        team_name: "kz5igqh4",
        region_name: "rainbond",
        app_name: "pinpoint",
      }),
    });
    expect(String(pendingAction.arguments.k8s_app)).toMatch(
      /^pinpoint-[a-z0-9]{6}$/
    );
  });

  it("auto-retries rainbond_create_app with numeric suffix on name collision and surfaces rename_notice", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_create_app_collision_1",
              type: "function",
              function: {
                name: "rainbond_create_app",
                arguments: JSON.stringify({
                  app_name: "redis",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "原名 redis 已被占用，已用 redis-3 创建。",
          finish_reason: "stop",
        }),
    };

    const callToolCalls: Array<{ name: string; input: Record<string, unknown> }> =
      [];
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_create_app",
          description: "Create application",
          inputSchema: {
            type: "object",
            properties: {
              app_name: { type: "string" },
              k8s_app: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
            },
            required: ["team_name", "region_name", "app_name"],
          },
        },
      ]),
      callTool: vi.fn(
        async (name: string, input: Record<string, unknown>) => {
          callToolCalls.push({ name, input });
          const appName =
            typeof input.app_name === "string" ? input.app_name : "";
          if (appName === "redis" || appName === "redis-2") {
            return {
              isError: true,
              structuredContent: {
                status_code: 400,
                error_code: 400,
                msg: "app name exist",
                msg_show: "应用名称已存在",
              },
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    msg: "app name exist",
                    msg_show: "应用名称已存在",
                  }),
                },
              ],
            };
          }
          return {
            isError: false,
            structuredContent: {
              app_id: 999,
              app_name: appName,
              k8s_app: input.k8s_app,
            },
            content: [],
          };
        }
      ),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "ent_123",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "ent_123",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          page: "/team/kz5igqh4/region/rainbond/apps",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "创建一个名为 redis 的应用", stream: true },
    });

    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const approvalId = initialStream.events.find(
      (event) => event.type === "approval.requested"
    )?.data.approval_id;
    expect(approvalId).toBeTruthy();
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "ok" },
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.data?.status === "done")
    );

    // Three callTool invocations: redis (collision) → redis-2 (collision) → redis-3 (success).
    const createAppCalls = callToolCalls.filter(
      (call) => call.name === "rainbond_create_app"
    );
    expect(createAppCalls.length).toBe(3);
    expect(createAppCalls[0].input.app_name).toBe("redis");
    expect(createAppCalls[1].input.app_name).toBe("redis-2");
    expect(createAppCalls[2].input.app_name).toBe("redis-3");
    // Each retry must regenerate k8s_app so the k8s_app field stays unique.
    const k8sApps = createAppCalls.map((call) => call.input.k8s_app);
    expect(new Set(k8sApps).size).toBe(3);
    for (const k of k8sApps) {
      expect(String(k)).toMatch(/^redis(-[0-9]+)?-[a-z0-9]{6}$/);
    }

    // The annotated success result should reach the LLM with the rename
    // notice so the assistant tells the user about the rename.
    const followUpToolMessages = llmClient.chat.mock.calls[1][0].filter(
      (message: any) => message.role === "tool"
    );
    expect(followUpToolMessages.length).toBeGreaterThan(0);
    const lastToolMessage = followUpToolMessages.at(-1);
    expect(String(lastToolMessage.content)).toContain("rename_notice");
    expect(String(lastToolMessage.content)).toContain("redis-3");
    expect(String(lastToolMessage.content)).toContain(
      "original_requested_app_name"
    );
  });

  it("preserves explicitly provided GitHub proxy URL for source component approvals", async () => {
    // This test isolates URL preservation at the approval boundary. Source
    // profile preflight has its own focused gate tests and would otherwise
    // stop this synthetic one-call LLM script before approval is queued.
    vi.stubEnv("COPILOT_SOURCE_PROFILE_GATE", "off");
    const explicitProxyUrl =
      "https://ghfast.top/https://github.com/duxianwei520/react.git";
    const malformedUrl = "https////github.com/duxianwei520/react.git";
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "select_bootstrap_proxy_1",
              type: "function",
              function: {
                name: "select_skill_rainbond-fullstack-bootstrap",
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
              id: "tool_create_source_proxy_1",
              type: "function",
              function: {
                name: "rainbond_create_component_from_source",
                arguments: JSON.stringify({
                  code_from: "git",
                  service_cname: "react-demo",
                  git_url: malformedUrl,
                  code_version: "master",
                  is_deploy: true,
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_create_source_proxy_corrected_1",
              type: "function",
              function: {
                name: "rainbond_create_component_from_source",
                arguments: JSON.stringify({
                  code_from: "git",
                  service_cname: "react-demo",
                  git_url: explicitProxyUrl,
                  code_version: "master",
                  is_deploy: true,
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        }),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_create_component_from_source",
          description: "Create component from source.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              code_from: { type: "string" },
              service_cname: { type: "string" },
              git_url: { type: "string" },
              code_version: { type: "string" },
              is_deploy: { type: "boolean" },
            },
            required: [
              "team_name",
              "region_name",
              "app_id",
              "code_from",
              "service_cname",
              "git_url",
            ],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          app_id: "170",
          page: "/team/kz5igqh4/region/rainbond/apps/170/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: `通过源码创建 react-demo 组件，源码地址 ${explicitProxyUrl}`,
        stream: true,
      },
    });
    await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const currentSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    const pendingAction = currentSession.data.pending_workflow_action as any;

    expect(pendingAction).toMatchObject({
      tool_name: "rainbond_create_component_from_source",
      requires_approval: true,
      arguments: expect.objectContaining({
        git_url: explicitProxyUrl,
      }),
    });
    expect(pendingAction.arguments.git_url).not.toBe(malformedUrl);
    expect(queryToolClient.callTool).not.toHaveBeenCalled();
  });

  it("preserves explicitly provided GitHub proxy URL in build component repo_url approvals", async () => {
    const explicitProxyUrl =
      "https://ghfast.top/https://github.com/duxianwei520/react.git";
    const malformedUrl = "https////github.com/duxianwei520/react.git";
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_build_source_proxy_1",
            type: "function",
            function: {
              name: "rainbond_build_component",
              arguments: JSON.stringify({
                service_id: "gr2543a2",
                build_info: {
                  repo_url: malformedUrl,
                  branch: "master",
                },
                is_deploy: true,
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_build_component",
          description: "Build component.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
              build_info: {
                type: "object",
                properties: {
                  repo_url: { type: "string" },
                  branch: { type: "string" },
                },
              },
              is_deploy: { type: "boolean" },
            },
            required: ["team_name", "region_name", "app_id", "service_id"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {},
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "9tmvzlgs",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "9tmvzlgs",
          region_name: "rainbond",
          app_id: "170",
          page: "/team/9tmvzlgs/region/rainbond/apps/170/overview?type=components&componentID=gr2543a2",
          component_id: "gr2543a2",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: `构建并部署 gr2543a2，源码地址 ${explicitProxyUrl}`,
        stream: true,
      },
    });
    await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const currentSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    const pendingAction = currentSession.data.pending_workflow_action as any;

    expect(pendingAction).toMatchObject({
      tool_name: "rainbond_build_component",
      requires_approval: true,
      arguments: expect.objectContaining({
        build_info: expect.objectContaining({
          repo_url: explicitProxyUrl,
        }),
      }),
    });
    expect(pendingAction.arguments.build_info.repo_url).not.toBe(malformedUrl);
    expect(queryToolClient.callTool).not.toHaveBeenCalledWith(
      "rainbond_build_component",
      expect.anything(),
      expect.anything()
    );
  });

  it("resolves component alias to service_id before queuing component env approvals", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "",
        tool_calls: [
          {
            id: "tool_component_env_1",
            type: "function",
            function: {
              name: "rainbond_manage_component_envs",
              arguments: JSON.stringify({
                operation: "upsert",
                service_id: "backend",
                attr_name: "VV",
                attr_value: "dd",
                name: "VV",
              }),
            },
          },
        ],
        finish_reason: "tool_calls",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_manage_component_envs",
          description: "Manage component environment variables.",
          // Declare service_id and the rest of the scope fields so
          // enrichQueryToolInput injects componentId="backend" from the
          // session context. resolveComponentScopedInput then triggers
          // the alias-to-id resolution via rainbond_query_components.
          inputSchema: {
            type: "object",
            properties: {
              operation: { type: "string" },
              attr_name: { type: "string" },
              attr_value: { type: "string" },
              name: { type: "string" },
              service_id: { type: "string" },
              enterprise_id: { type: "string" },
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
            },
            required: ["operation"],
          },
        },
      ]),
      callTool: vi.fn(async (name: string) => {
        if (name === "rainbond_query_components") {
          return {
            isError: false,
            structuredContent: {
              items: [
                {
                  service_id: "svc-1",
                  service_alias: "backend",
                  service_cname: "backend",
                },
              ],
              total: 1,
            },
            content: [],
          };
        }

        return {
          isError: false,
          structuredContent: {},
          content: [],
        };
      }),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "kz5igqh4",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "kz5igqh4",
          region_name: "rainbond",
          app_id: "170",
          component_id: "backend",
          component_source: "route",
          page: "/team/kz5igqh4/region/rainbond/apps/170/overview",
        },
      },
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "给当前组件添加环境变量 VV=dd", stream: true },
    });
    await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    const currentSession = await controller.getSession({
      actor,
      params: { sessionId: session.data.session_id },
    });
    const pendingAction = currentSession.data.pending_workflow_action as any;

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_query_components",
      {
        enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
        app_id: 170,
        query: "backend",
        page: 1,
        page_size: 20,
      }
    );
    expect(pendingAction).toMatchObject({
      tool_name: "rainbond_manage_component_envs",
      requires_approval: true,
      arguments: expect.objectContaining({
        operation: "upsert",
        service_id: "svc-1",
        attr_name: "VV",
        attr_value: "dd",
        name: "VV",
      }),
    });
  });

  it("refreshes the server-side session context when a new message carries a more specific context", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_component_1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({}),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_component_summary",
          description: "Get an aggregated summary of the component.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
            required: ["team_name", "region_name", "app_id", "service_id"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          service: {
            component_name: "rainbond-copilot-dev",
            min_memory: 1024,
          },
          status: {
            status: "running",
          },
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
        },
      },
    });

    await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: {
        message: "请查看当前组件状态",
        stream: true,
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_get_component_summary",
      expect.objectContaining({
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
      }),
      expect.anything()
    );
  });

  it("exposes read-only rainbond mcp query tools to the llm and can answer with their results", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_query_1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({
                  team_name: "team-a",
                  region_name: "region-a",
                  app_id: 134,
                  service_id: "gr71871f",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_component_summary",
          description: "Get an aggregated summary of the component.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
            required: ["team_name", "region_name", "app_id", "service_id"],
          },
        },
        {
          name: "rainbond_create_app",
          description: "Create application",
          inputSchema: {
            type: "object",
            properties: {
              app_name: { type: "string" },
            },
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          service: {
            component_name: "rainbond-copilot-dev",
            min_memory: 1024,
          },
          status: {
            status: "running",
          },
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "请你查看 rainbond-copilot-dev 组件的状态", stream: true },
    });

    const stream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(queryToolClient.listTools).toHaveBeenCalledTimes(1);
    expect(llmClient.chat.mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          function: expect.objectContaining({
            name: "rainbond_get_component_summary",
          }),
        }),
      ])
    );
    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_get_component_summary",
      {
        team_name: "team-a",
        region_name: "region-a",
        app_id: 134,
        service_id: "gr71871f",
      },
      expect.anything()
    );
    expect(stream.events[3].data).toMatchObject({
      role: "assistant",
      content: "当前组件 rainbond-copilot-dev 状态为 running，当前配置内存 1024MB。",
    });
  });

  it.skip("routes current-component close confirmations to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          app_id: 134,
          action: "stop",
          service_ids: ["gr71871f"],
          result: [{ service_id: "gr71871f" }],
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "确认关闭", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "approval.requested")
    );

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认关闭" },
    });

    const resumedStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      (events) =>
        actionAdapter.restartComponent.mock.calls.length > 0 &&
        events.some((event) => event.type === "chat.message")
    );

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_operate_app",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        action: "stop",
        service_ids: ["gr71871f"],
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("gr71871f"),
    });
  });

  it.skip("routes current-component delete intents to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          deleted: true,
          service_id: "gr71871f",
          service_cname: "rainbond-copilot-dev",
          app_id: 134,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "删除当前组件", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认删除" },
    });

    const resumedStream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "3",
      () => actionAdapter.restartComponent.mock.calls.length > 0
    );

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_delete_component",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("rainbond-copilot-dev"),
    });
  });

  it.skip("routes current-component memory scaling intents to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          scaled: true,
          service_id: "gr71871f",
          new_memory: 2048,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "把当前组件内存调整到 2048MB", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认扩容" },
    });

    const resumedStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "3" },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_vertical_scale_component",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
        new_memory: 2048,
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("2048MB"),
    });
  });

  it.skip("routes current-component image change intents to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          image: "nginx:1.27",
          service_id: "gr71871f",
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "把当前组件镜像改成 nginx:1.27", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认改镜像" },
    });

    const resumedStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "3" },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_change_component_image",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
        image: "nginx:1.27",
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("nginx:1.27"),
    });
  });

  it.skip("routes current-component port operations to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          container_port: 8080,
          service_id: "gr71871f",
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "开启当前组件对内端口 8080", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认开端口" },
    });

    const resumedStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "3" },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_manage_component_ports",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
        operation: "enable_inner",
        port: 8080,
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("8080"),
    });
  });

  it.skip("routes current-component connection env creation to approval directly from session context", async () => {
    const llmClient = {
      chat: vi.fn(async () => ({
        content: "should not be called",
        finish_reason: "stop",
      })),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => []),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          created: true,
          service_id: "gr71871f",
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "rainbond-ui",
      roles: ["app_admin"],
      tenantName: "default",
      regionName: "rainbond",
      enterpriseId: "8948f3fcf66e0cd91bf1045e8ca4a965",
    };

    const session = await controller.createSession({
      actor,
      body: {
        context: {
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          team_name: "default",
          region_name: "rainbond",
          app_id: "134",
          component_id: "gr71871f",
          component_source: "query",
          resource: {
            type: "component",
            id: "gr71871f",
            name: "gr71871f",
          },
          page: "/team/default/region/rainbond/apps/134/overview",
        },
      },
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "给当前组件添加连接信息 MYSQL_HOST=db.default", stream: true },
    });

    expect(llmClient.chat).not.toHaveBeenCalled();

    const initialStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });

    expect(initialStream.events.map((event) => event.type)).toEqual([
      "run.status",
      "approval.requested",
      "run.status",
    ]);

    const approvalId = initialStream.events[1].data.approval_id;
    await controller.decideApproval({
      actor,
      params: { approvalId },
      body: { decision: "approved", comment: "确认添加连接信息" },
    });

    const resumedStream = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "3" },
    });

    expect(queryToolClient.callTool).toHaveBeenCalledWith(
      "rainbond_manage_component_connection_envs",
      {
        team_name: "default",
        region_name: "rainbond",
        app_id: 134,
        service_id: "gr71871f",
        operation: "create",
        attr_name: "MYSQL_HOST",
        attr_value: "db.default",
      }
    );
    expect(
      resumedStream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content: expect.stringContaining("MYSQL_HOST"),
    });
  });

  it("summarizes current user query results with the returned user information", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_user_1",
              type: "function",
              function: {
                name: "rainbond_get_current_user",
                arguments: JSON.stringify({}),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "已完成 rainbond_get_current_user 查询。这是我查询个人信息后，得到的内容。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_current_user",
          description: "Get current authenticated user information.",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          user_id: 1,
          nick_name: "admin",
          real_name: "",
          email: "admin@admin.com",
          enterprise_id: "8948f3fcf66e0cd91bf1045e8ca4a965",
          is_enterprise_admin: true,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "请查询当前登录用户信息", stream: true },
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message")
    );

    expect(
      stream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content:
        "当前登录用户是 admin，邮箱 admin@admin.com，企业 ID 8948f3fcf66e0cd91bf1045e8ca4a965，当前具有企业管理员权限。",
    });
  });

  it("appends result-grounded detail when the llm reply is too generic for list queries", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_list_1",
              type: "function",
              function: {
                name: "rainbond_query_components",
                arguments: JSON.stringify({
                  enterprise_id: "eid-1",
                  app_id: 134,
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "以下是查询结果。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_query_components",
          description: "Query components under the specified application.",
          inputSchema: {
            type: "object",
            properties: {
              enterprise_id: { type: "string" },
              app_id: { type: "integer" },
            },
            required: ["enterprise_id", "app_id"],
          },
        },
      ]),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          items: [
            {
              service_alias: "rainbond-copilot-dev",
            },
            {
              service_alias: "rainbond-copilot-api",
            },
          ],
          total: 2,
        },
        content: [],
      })),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "请帮我查询当前应用的组件列表", stream: true },
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message")
    );

    expect(
      stream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content:
        "已查询组件列表，当前返回 2 条记录，前几项包括：rainbond-copilot-dev、rainbond-copilot-api。",
    });
  });

  it("deduplicates repeated component queries and answers with a combined component info summary", async () => {
    const llmClient = {
      chat: vi
        .fn()
        .mockResolvedValueOnce({
          content: "",
          tool_calls: [
            {
              id: "tool_detail_1",
              type: "function",
              function: {
                name: "rainbond_get_component_detail",
                arguments: JSON.stringify({
                  team_name: "team-a",
                  region_name: "region-a",
                  app_id: 134,
                  service_id: "gr71871f",
                }),
              },
            },
            {
              id: "tool_summary_1",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({
                  team_name: "team-a",
                  region_name: "region-a",
                  app_id: 134,
                  service_id: "gr71871f",
                }),
              },
            },
            {
              id: "tool_detail_2",
              type: "function",
              function: {
                name: "rainbond_get_component_detail",
                arguments: JSON.stringify({
                  team_name: "team-a",
                  region_name: "region-a",
                  app_id: 134,
                  service_id: "gr71871f",
                }),
              },
            },
            {
              id: "tool_summary_2",
              type: "function",
              function: {
                name: "rainbond_get_component_summary",
                arguments: JSON.stringify({
                  team_name: "team-a",
                  region_name: "region-a",
                  app_id: 134,
                  service_id: "gr71871f",
                }),
              },
            },
          ],
          finish_reason: "tool_calls",
        })
        .mockResolvedValueOnce({
          content: "以下是查询结果。",
          finish_reason: "stop",
        }),
    };

    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_get_component_detail",
          description: "Get component detail.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
            required: ["team_name", "region_name", "app_id", "service_id"],
          },
        },
        {
          name: "rainbond_get_component_summary",
          description: "Get component summary.",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
              service_id: { type: "string" },
            },
            required: ["team_name", "region_name", "app_id", "service_id"],
          },
        },
      ]),
      callTool: vi
        .fn()
        .mockResolvedValueOnce({
          isError: false,
          structuredContent: {
            component_name: "rainbond-copilot-dev",
            service_alias: "gr71871f",
            status: "",
            access_infos: [{ url: "http://demo.example.com" }],
          },
          content: [],
        })
        .mockResolvedValueOnce({
          isError: false,
          structuredContent: {
            service: {
              component_name: "rainbond-copilot-dev",
              min_memory: 512,
              access_infos: [{ url: "http://demo.example.com" }],
            },
            status: {
              status: "running",
            },
          },
          content: [],
        }),
    };

    const controller = createCopilotController({
      llmClient,
      actionAdapter: mockActionAdapter as any,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_123",
      userId: "u_456",
      username: "alice",
      sourceSystem: "ops-console",
      roles: ["app_admin"],
    };

    const session = await controller.createSession({
      actor,
      body: {},
    });
    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "查询当前组件的相关信息", stream: true },
    });

    const stream = await waitForEvents(
      controller,
      actor,
      {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      "0",
      (events) => events.some((event) => event.type === "chat.message")
    );

    expect(queryToolClient.callTool).toHaveBeenCalledTimes(2);
    expect(
      stream.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({
      role: "assistant",
      content:
        "当前组件 rainbond-copilot-dev 状态为 running，当前配置内存 512MB。 当前可访问地址 http://demo.example.com。",
    });
  });

  it("does not complete the original run while an auto-approved tool is resuming", async () => {
    let releaseTool!: (value: any) => void;
    let markToolStarted!: () => void;
    const toolStarted = new Promise<void>((resolve) => {
      markToolStarted = resolve;
    });
    const delayedTool = new Promise<any>((resolve) => {
      releaseTool = resolve;
    });
    let llmCalls = 0;
    const llmClient = {
      chat: vi.fn(async () => {
        llmCalls += 1;
        if (llmCalls === 1) {
          return {
            content: null,
            finish_reason: "tool_calls" as const,
            tool_calls: [
              {
                id: "call-close",
                type: "function" as const,
                function: {
                  name: "rainbond_close_apps",
                  arguments: JSON.stringify({
                    team_name: "default",
                    region_name: "rainbond",
                    app_id: 44,
                  }),
                },
              },
            ],
          };
        }
        return {
          content: "应用停止操作已受理。",
          finish_reason: "stop" as const,
        };
      }),
    };
    const queryToolClient = {
      listTools: vi.fn(async () => [
        {
          name: "rainbond_close_apps",
          description: "Close an app",
          inputSchema: {
            type: "object",
            properties: {
              team_name: { type: "string" },
              region_name: { type: "string" },
              app_id: { type: "integer" },
            },
            required: ["team_name", "region_name", "app_id"],
          },
        },
      ]),
      callTool: vi.fn(async (name: string) => {
        if (name !== "rainbond_close_apps") {
          return { isError: false, structuredContent: {}, content: [] };
        }
        markToolStarted();
        return delayedTool;
      }),
    };
    const sessionStore = createInMemorySessionStore();
    const runStore = createInMemoryRunStore();
    const approvalPolicyStore = createInMemoryApprovalPolicyStore();
    const controller = createCopilotController({
      llmClient,
      sessionStore,
      runStore,
      approvalPolicyStore,
      queryToolClientFactory: async () => queryToolClient as any,
    });
    const actor = {
      tenantId: "t_auto",
      userId: "u_auto",
      username: "admin",
      enterpriseId: "ent_auto",
      sourceSystem: "rainbond-ui",
      authMode: "user_jwt",
      roles: ["enterprise_admin"],
    };
    const session = await controller.createSession({ actor, body: {} });
    await approvalPolicyStore.create({
      policyId: "policy-auto",
      tenantId: actor.tenantId,
      enterpriseId: actor.enterpriseId,
      userId: actor.userId,
      sessionId: session.data.session_id,
      kind: "session_all",
      maxRisk: "medium",
      source: "web",
      createdBy: actor.userId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    const run = await controller.createMessageRun({
      actor,
      params: { sessionId: session.data.session_id },
      body: { message: "停止这个应用", stream: true },
    });
    await toolStarted;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const inFlight = await runStore.getById(run.data.run_id, actor.tenantId);
    expect(inFlight).toMatchObject({ status: "running", finishedAt: undefined });
    const beforeRelease = await controller.streamRunEvents({
      actor,
      params: {
        sessionId: session.data.session_id,
        runId: run.data.run_id,
      },
      query: { after_sequence: "0" },
    });
    expect(
      beforeRelease.events.some(
        (event) =>
          event.type === "run.status" && event.data.status === "done"
      )
    ).toBe(false);

    releaseTool({
      isError: false,
      structuredContent: { accepted: true },
      content: [{ type: "text", text: '{"accepted":true}' }],
    });
    const completed = await waitForEvents(
      controller,
      actor,
      { sessionId: session.data.session_id, runId: run.data.run_id },
      "0",
      (events) =>
        events.some(
          (event) =>
            event.type === "run.status" && event.data.status === "done"
        )
    );

    expect(queryToolClient.callTool).toHaveBeenCalledTimes(1);
    expect(llmClient.chat).toHaveBeenCalledTimes(2);
    expect(
      completed.events.find((event) => event.type === "chat.message")?.data
    ).toMatchObject({ content: expect.stringContaining("操作已受理") });
    await expect(
      runStore.getById(run.data.run_id, actor.tenantId)
    ).resolves.toMatchObject({
      status: "completed",
      finishedAt: expect.any(String),
    });
  });

});
