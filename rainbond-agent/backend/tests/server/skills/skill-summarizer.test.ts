// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initializeSkillRegistry } from "../../../src/server/skills/skill-registry";
import { createSkillSummarizer } from "../../../src/server/skills/skill-summarizer";
import { executeCompiledWorkflow } from "../../../src/server/workflows/compiled-executor";
import type { SkillRouterClient } from "../../../src/server/skills/skill-router";
import { makeScriptedLoopLLMClient } from "../workflows/test-helpers";

beforeAll(async () => {
  await initializeSkillRegistry();
});

const baseActor = {
  tenantId: "team-a",
  tenantName: "team-a",
  userId: "u_1",
  username: "alice",
  sourceSystem: "rainbond-ui" as const,
  roles: [],
  enterpriseId: "eid-1",
};

const baseScope = {
  teamName: "team-a",
  regionName: "region-a",
  appId: "1",
};

describe("skill summarizer", () => {
  it("calls the LLM with skill narrative + tool outputs and returns its content", async () => {
    const llmClient: SkillRouterClient = {
      chat: vi.fn().mockResolvedValue({
        content:
          "### Problem Judgment\nbuild log shows npm exited non-zero\n\n### Follow-up Advice\nhand off to code/build",
        finish_reason: "stop",
      }),
    };

    const summarizer = createSkillSummarizer({ llmClient });

    const result = await summarizer.summarize({
      skillId: "rainbond-fullstack-troubleshooter",
      skillName: "Rainbond Fullstack Troubleshooter",
      skillNarrative:
        "## Output format\nReply must include `### Problem Judgment`.",
      userMessage: "构建报错了",
      skillInput: { service_id: "svc-7", inspection_mode: "build_logs" },
      toolOutputs: [
        {
          name: "rainbond_get_component_build_logs",
          output: { lines: ["npm ERR! exited with code 1"] },
        },
      ],
    });

    expect(result).toContain("Problem Judgment");
    expect(result).toContain("hand off to code/build");

    const messages = (llmClient.chat as any).mock.calls[0][0];
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("Rainbond Fullstack Troubleshooter");
    expect(messages[0].content).toContain("Reply must include `### Problem Judgment`");
    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toContain("构建报错了");
    expect(messages[1].content).toContain("rainbond_get_component_build_logs");
    expect(messages[1].content).toContain("npm ERR!");
  });

  it("falls back to a placeholder string when the LLM returns nothing", async () => {
    const llmClient: SkillRouterClient = {
      chat: vi.fn().mockResolvedValue({ content: "", finish_reason: "stop" }),
    };
    const summarizer = createSkillSummarizer({ llmClient });
    const result = await summarizer.summarize({
      skillId: "x",
      skillName: "x",
      skillNarrative: "x",
      skillInput: {},
      toolOutputs: [],
    });
    expect(result).toMatch(/LLM 未返回/);
  });

  // Troubleshooter migrated to narrative-only — no compiled stages.
  // These three tests covered compiled-executor's summarizer integration;
  // re-target at a synthetic stage-bearing skill in follow-up.
  it.skip("compiled-executor wires the summarizer into the summarize stage", async () => {
    const llmContent =
      "### Problem Judgment\nsource build still running\n\n### Follow-up Advice\nwait";
    const summarizer = {
      summarize: vi.fn().mockResolvedValue(llmContent),
    };

    const callTool = vi.fn(async (name: string) => ({
      isError: false,
      structuredContent: { ok: true, _tool: name },
      content: [],
    }));

    const loopLLMClient = makeScriptedLoopLLMClient([
      {
        tool_calls: [
          {
            id: "lc1",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_build_logs",
              arguments: JSON.stringify({
                service_id: "svc-7",
                event_id: "evt-42",
              }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "lc2",
            type: "function" as const,
            function: {
              name: "stop_loop",
              arguments: JSON.stringify({ reason: "done" }),
            },
          },
        ],
        content: null,
      },
    ]);

    const result = await executeCompiledWorkflow({
      skillId: "rainbond-fullstack-troubleshooter",
      actor: baseActor,
      candidateScope: baseScope,
      input: {
        service_id: "svc-7",
        event_id: "evt-42",
        inspection_mode: "build_logs",
      },
      userMessage: "构建报错了",
      summarizer,
      client: { callTool },
      loopLLMClient,
      publishToolTrace: vi.fn(async () => {}),
    });

    expect(summarizer.summarize).toHaveBeenCalledTimes(1);
    expect(result.summary).toBe(llmContent);

    const summarizerCall = summarizer.summarize.mock.calls[0][0];
    expect(summarizerCall.skillId).toBe("rainbond-fullstack-troubleshooter");
    expect(summarizerCall.userMessage).toBe("构建报错了");
    expect(summarizerCall.skillInput).toMatchObject({
      service_id: "svc-7",
      inspection_mode: "build_logs",
    });
    expect(summarizerCall.toolOutputs.map((t: any) => t.name)).toContain(
      "rainbond_get_component_build_logs"
    );
  });

  it.skip("compiled-executor falls back to placeholder summary when no summarizer wired", async () => {
    const callTool = vi.fn(async (name: string) => ({
      isError: false,
      structuredContent: { ok: true, _tool: name },
      content: [],
    }));

    const loopLLMClient = makeScriptedLoopLLMClient([
      {
        tool_calls: [
          {
            id: "lc1",
            type: "function" as const,
            function: {
              name: "stop_loop",
              arguments: JSON.stringify({ reason: "no-op" }),
            },
          },
        ],
        content: null,
      },
    ]);

    const result = await executeCompiledWorkflow({
      skillId: "rainbond-fullstack-troubleshooter",
      actor: baseActor,
      candidateScope: baseScope,
      input: { service_id: "svc-7" },
      client: { callTool },
      loopLLMClient,
      publishToolTrace: vi.fn(async () => {}),
    });

    expect(result.summary).toMatch(/已通过编译型流程执行/);
  });

  it.skip("compiled-executor swallows summarizer errors and keeps the placeholder summary", async () => {
    const summarizer = {
      summarize: vi.fn().mockRejectedValue(new Error("upstream timeout")),
    };
    const callTool = vi.fn(async (name: string) => ({
      isError: false,
      structuredContent: { ok: true, _tool: name },
      content: [],
    }));

    const loopLLMClient = makeScriptedLoopLLMClient([
      {
        tool_calls: [
          {
            id: "lc1",
            type: "function" as const,
            function: {
              name: "stop_loop",
              arguments: JSON.stringify({ reason: "no-op" }),
            },
          },
        ],
        content: null,
      },
    ]);

    const result = await executeCompiledWorkflow({
      skillId: "rainbond-fullstack-troubleshooter",
      actor: baseActor,
      candidateScope: baseScope,
      input: { service_id: "svc-7" },
      summarizer,
      client: { callTool },
      loopLLMClient,
      publishToolTrace: vi.fn(async () => {}),
    });

    expect(summarizer.summarize).toHaveBeenCalled();
    expect(result.summary).toMatch(/已通过编译型流程执行/);
  });

  it("includes per-tool args block when args are provided", async () => {
    const captured: { messages: unknown } = { messages: null };
    const llmClient: SkillRouterClient = {
      chat: vi.fn(async (messages) => {
        captured.messages = messages;
        return { content: "ok", finish_reason: "stop" };
      }),
    };
    const summarizer = createSkillSummarizer({ llmClient });

    await summarizer.summarize({
      skillId: "rainbond-fullstack-troubleshooter",
      skillName: "Troubleshooter",
      skillNarrative: "narrative",
      skillInput: {},
      toolOutputs: [
        {
          name: "rainbond_get_component_pods",
          args: { service_id: "svc-a" },
          output: { items: [] },
        },
      ],
    });

    const userMessage = (captured.messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === "user"
    );
    expect(userMessage?.content).toContain("调用参数：");
    expect(userMessage?.content).toContain("svc-a");
  });

  it("omits args and 结果 labels when no args are provided", async () => {
    const captured: { messages: unknown } = { messages: null };
    const llmClient: SkillRouterClient = {
      chat: vi.fn(async (messages) => {
        captured.messages = messages;
        return { content: "ok", finish_reason: "stop" };
      }),
    };
    const summarizer = createSkillSummarizer({ llmClient });

    await summarizer.summarize({
      skillId: "test",
      skillName: "Test",
      skillNarrative: "narrative",
      skillInput: {},
      toolOutputs: [
        {
          name: "rainbond_get_app_detail",
          output: { group_name: "demo" },
        },
      ],
    });

    const userMessage = (captured.messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === "user"
    );
    expect(userMessage?.content).not.toContain("调用参数：");
    expect(userMessage?.content).not.toContain("结果：");
    expect(userMessage?.content).toContain("rainbond_get_app_detail");
  });
});
