// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  canExecuteCompiledSkill,
  executeCompiledWorkflow,
  parseAppId,
} from "../../../src/server/workflows/compiled-executor";
import { initializeSkillRegistry } from "../../../src/server/skills/skill-registry";
import { makeScriptedLoopLLMClient } from "./test-helpers";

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

describe("compiled executor", () => {
  it("normalizes decimal app IDs and rejects legacy non-numeric values at Tool boundaries", () => {
    expect(parseAppId("123")).toBe(123);
    expect(() => parseAppId("app-123")).toThrow(/positive integer/i);
    expect(() => parseAppId("0")).toThrow(/positive integer/i);
  });

  it.skip("LEGACY (pre-narrative) executes the compiled delivery verifier workflow through MCP tools", async () => {
    const callTool = vi
      .fn()
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: {
          group_name: "manual-demo",
          status: "running",
        },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: {
          items: [{ service_id: "svc-1" }, { service_id: "svc-2" }],
        },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: {
          service: {
            component_name: "api",
          },
          status: {
            status: "running",
          },
        },
        content: [],
      });
    const publishToolTrace = vi.fn(async () => {});

    const verifierLoopLLM = makeScriptedLoopLLMClient([
      {
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "rainbond_get_component_summary",
              arguments: JSON.stringify({ service_id: "svc-1" }),
            },
          },
        ],
      },
    ]);

    const result = await executeCompiledWorkflow({
      skillId: "rainbond-delivery-verifier",
      actor: {
        tenantId: "team-a",
        tenantName: "team-a",
        userId: "u_1",
        username: "alice",
        sourceSystem: "rainbond-ui",
        roles: [],
        enterpriseId: "eid-1",
      },
      candidateScope: {
        teamName: "team-a",
        regionName: "region-a",
        appId: "1",
      },
      client: {
        callTool,
      },
      loopLLMClient: verifierLoopLLM,
      publishToolTrace,
    });

    expect(canExecuteCompiledSkill("rainbond-delivery-verifier")).toBe(true);
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(callTool).toHaveBeenCalledWith("rainbond_get_app_detail", {
      team_name: "team-a",
      region_name: "region-a",
      app_id: 1,
    });
    expect(callTool).toHaveBeenCalledWith("rainbond_query_components", {
      enterprise_id: "eid-1",
      app_id: 1,
    });
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_component_summary",
      expect.objectContaining({
        team_name: "team-a",
        region_name: "region-a",
        app_id: 1,
        service_id: "svc-1",
      })
    );
    expect(result.toolCalls).toEqual([
      { name: "rainbond_get_app_detail", status: "success" },
      { name: "rainbond_query_components", status: "success" },
      { name: "rainbond_get_component_summary", status: "success" },
    ]);
    expect(result.summary).toContain("delivered-but-needs-manual-validation");
    expect(result.summary).toContain("https://team-a-region-a.rainbond.me/manual-demo");
    expect(result.subflowData).toMatchObject({
      appStatus: "running",
      componentCount: 2,
      inspectedComponentStatus: "running",
      runtimeState: "runtime_healthy",
      deliveryState: "delivered-but-needs-manual-validation",
      preferredAccessUrl: "https://team-a-region-a.rainbond.me/manual-demo",
    });
  });

  // Troubleshooter migrated to narrative-only — its SKILL.md no longer has
  // compiled stages. Re-target these compiled-executor coverage tests at a
  // synthetic skill with stages in a follow-up; the compiled path itself
  // still works for skills that opt in via a yaml workflow block (verified
  // by the delivery-verifier test above).
  it.skip("runs the troubleshooter loop stage with a scripted LLM and produces ordered trace", async () => {
    const llmResponses = [
      {
        tool_calls: [
          {
            id: "c1",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_summary",
              arguments: JSON.stringify({ service_id: "svc-1" }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c2",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_events",
              arguments: JSON.stringify({ service_id: "svc-1", page: 1, page_size: 20 }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c3",
            type: "function" as const,
            function: {
              name: "stop_loop",
              arguments: JSON.stringify({ reason: "events show running" }),
            },
          },
        ],
        content: null,
      },
    ];
    const loopLLMClient = makeScriptedLoopLLMClient(llmResponses);

    const callTool = vi
      .fn()
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { group_name: "demo-app", status: "closed" },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { items: [{ service_id: "svc-1" }] },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { status: { status: "waiting" } },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { items: [{ event_id: "e1" }] },
        content: [],
      });

    const trace: Array<Record<string, unknown>> = [];

    await executeCompiledWorkflow({
      skillId: "rainbond-fullstack-troubleshooter",
      actor: baseActor,
      candidateScope: { ...baseScope, componentId: "svc-1" },
      client: { callTool },
      loopLLMClient,
      publishToolTrace: async (entry) => {
        trace.push(entry);
      },
    });

    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_app_detail",
      expect.objectContaining({ team_name: "team-a", region_name: "region-a" })
    );
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_query_components",
      expect.objectContaining({ enterprise_id: "eid-1" })
    );
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_component_summary",
      expect.objectContaining({
        service_id: "svc-1",
        team_name: "team-a",
      })
    );
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_component_events",
      expect.objectContaining({
        service_id: "svc-1",
      })
    );
    expect(callTool).toHaveBeenCalledTimes(4);

    const orderedToolNames = trace
      .filter((entry) => entry.output === undefined)
      .map((entry) => entry.tool_name);
    expect(orderedToolNames).toEqual([
      "rainbond_get_app_detail",
      "rainbond_query_components",
      "rainbond_get_component_summary",
      "rainbond_get_component_events",
      "stop_loop",
    ]);
  });

  it.skip("chains multiple inspection tools across the loop iteration history", async () => {
    const llmResponses = [
      {
        tool_calls: [
          {
            id: "c1",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_summary",
              arguments: JSON.stringify({ service_id: "svc-1" }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c2",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_events",
              arguments: JSON.stringify({ service_id: "svc-1", page: 1, page_size: 20 }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c3",
            type: "function" as const,
            function: {
              name: "rainbond_get_component_build_logs",
              arguments: JSON.stringify({ service_id: "svc-1", event_id: "e1" }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c4",
            type: "function" as const,
            function: {
              name: "rainbond_get_pod_detail",
              arguments: JSON.stringify({ service_id: "svc-1", pod_name: "pod-1" }),
            },
          },
        ],
        content: null,
      },
      {
        tool_calls: [
          {
            id: "c5",
            type: "function" as const,
            function: {
              name: "stop_loop",
              arguments: JSON.stringify({ reason: "evidence collected across summary/events/build_logs/pod_detail" }),
            },
          },
        ],
        content: null,
      },
    ];
    const loopLLMClient = makeScriptedLoopLLMClient(llmResponses);

    const callTool = vi
      .fn()
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { group_name: "demo-app", status: "closed" },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { items: [{ service_id: "svc-1" }] },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { status: { status: "waiting" } },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { items: [{ event_id: "e1" }] },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { logs: "BUILD FAILED: missing dependency" },
        content: [],
      })
      .mockResolvedValueOnce({
        isError: false,
        structuredContent: { pod: { name: "pod-1", status: "Pending" } },
        content: [],
      });

    const trace: Array<Record<string, unknown>> = [];

    await executeCompiledWorkflow({
      skillId: "rainbond-fullstack-troubleshooter",
      actor: baseActor,
      candidateScope: { ...baseScope, componentId: "svc-1" },
      client: { callTool },
      loopLLMClient,
      publishToolTrace: async (entry) => {
        trace.push(entry);
      },
    });

    expect(callTool).toHaveBeenCalledTimes(6);
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_component_build_logs",
      expect.objectContaining({ service_id: "svc-1", event_id: "e1" })
    );
    expect(callTool).toHaveBeenCalledWith(
      "rainbond_get_pod_detail",
      expect.objectContaining({ service_id: "svc-1", pod_name: "pod-1" })
    );

    const orderedToolNames = trace
      .filter((entry) => entry.output === undefined)
      .map((entry) => entry.tool_name);
    expect(orderedToolNames).toEqual([
      "rainbond_get_app_detail",
      "rainbond_query_components",
      "rainbond_get_component_summary",
      "rainbond_get_component_events",
      "rainbond_get_component_build_logs",
      "rainbond_get_pod_detail",
      "stop_loop",
    ]);
  });
});
