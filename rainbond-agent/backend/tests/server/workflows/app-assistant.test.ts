// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { executeRainbondAppAssistant } from "../../../src/server/workflows/rainbond-app-assistant";
import { isWorkflowContinuationReferencePrompt } from "../../../src/server/workflows/executor";
import type { SkillRouter } from "../../../src/server/skills/skill-router";

const baseActor = {
  tenantId: "team-a",
  userId: "u_1",
  username: "alice",
  sourceSystem: "rainbond-ui",
  roles: [],
};

const fullScopeContext = {
  team_name: "team-a",
  region_name: "region-a",
  app_id: "1",
};

describe("workflow continuation prompt detection (legacy regex; slated for removal)", () => {
  // This regex is a leftover from the old prefab-subflow architecture. After
  // narrative-only skills + cross-turn priorTurnMessages persistence landed,
  // the LLM already inherits the previous run's context automatically; the
  // controller no longer needs a regex to detect "user wants to continue".
  // The case set is intentionally minimal — extending it would be hardcoding.
  // See docs/plans/2026-04-29-narrative-skill-architecture-decision.md
  // (anti-pattern: hard-coding skill names / phrases in runtime code) and
  // the follow-ups doc for the deletion plan.
  it("matches the existing canonical 继续 phrases", () => {
    expect(isWorkflowContinuationReferencePrompt("继续")).toBe(true);
    expect(isWorkflowContinuationReferencePrompt("继续排查")).toBe(true);
    expect(isWorkflowContinuationReferencePrompt("下一步")).toBe(true);
  });
});

describe("executeRainbondAppAssistant", () => {
  it("delegates to whichever skill the LLM router picks", async () => {
    const router: SkillRouter = {
      route: vi.fn().mockResolvedValue({
        skillId: "rainbond-fullstack-bootstrap",
        input: { topology_seed: "demo" },
      }),
    };

    const result = await executeRainbondAppAssistant({
      message: "帮我把这个项目跑起来",
      actor: baseActor,
      sessionContext: fullScopeContext,
      skillRouter: router,
    });

    expect(result).toMatchObject({
      workflowId: "rainbond-app-assistant",
      workflowStage: "select-subflow",
      nextAction: "delegate_to_skill",
      selectedWorkflow: "rainbond-fullstack-bootstrap",
      routedBy: "llm",
    });
    expect(result.skillInput).toEqual({ topology_seed: "demo" });
  });

  it("falls back to rainbond-app-assistant narrative when the router returns no choice", async () => {
    const router: SkillRouter = {
      route: vi.fn().mockResolvedValue(null),
    };

    const result = await executeRainbondAppAssistant({
      message: "你好",
      actor: baseActor,
      sessionContext: fullScopeContext,
      skillRouter: router,
    });

    expect(result).toMatchObject({
      workflowStage: "select-subflow",
      nextAction: "narrative_fallback",
      selectedWorkflow: "rainbond-app-assistant",
      routedBy: "narrative_fallback",
    });
  });

  it("falls back to narrative when the router throws", async () => {
    const router: SkillRouter = {
      route: vi.fn().mockRejectedValue(new Error("router unavailable")),
    };

    const result = await executeRainbondAppAssistant({
      message: "帮我看看这个组件",
      actor: baseActor,
      sessionContext: fullScopeContext,
      skillRouter: router,
    });

    expect(result.routedBy).toBe("narrative_fallback");
    expect(result.selectedWorkflow).toBe("rainbond-app-assistant");
  });

  it("marks the result resolve-context when team or app scope is missing so executor does not stamp partial scope", async () => {
    const result = await executeRainbondAppAssistant({
      message: "帮我看看",
      actor: baseActor,
      sessionContext: {},
    });

    expect(result).toMatchObject({
      workflowStage: "resolve-context",
      nextAction: "request_context",
      selectedWorkflow: "rainbond-app-assistant",
      routedBy: "narrative_fallback",
    });
  });

  it("falls back to narrative even without an LLM router available", async () => {
    const result = await executeRainbondAppAssistant({
      message: "随便聊聊",
      actor: baseActor,
      sessionContext: fullScopeContext,
    });

    expect(result.routedBy).toBe("narrative_fallback");
    expect(result.selectedWorkflow).toBe("rainbond-app-assistant");
  });
});
