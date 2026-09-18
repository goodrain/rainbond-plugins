import { buildExecutionScopeCandidate } from "./context-resolver.js";
import type { ExecutionScopeCandidate } from "./types.js";
import type { RequestActor } from "../../shared/types.js";
import type { SkillRouter } from "../skills/skill-router.js";
import { logWorkflowDebug } from "./workflow-debug.js";

// Top-level routing for the Rainbond app-assistant entry workflow.
//
// Per docs/plans/2026-04-29-narrative-skill-architecture-decision.md, skill
// selection is exclusively a job for the LLM-backed skill router driven by
// SKILL.md descriptions and intents. This module no longer contains the
// keyword-regex sub-flow allowlists that used to live here; routing decisions
// are pure data (skill metadata) plus one LLM call. When the router cannot
// pick a concrete skill we fall back to the rainbond-app-assistant narrative
// itself so the unified LLM loop can drive the conversation (including
// asking the user for missing context).

export type AppAssistantWorkflowStage =
  | "resolve-context"
  | "select-subflow";

export type AppAssistantNextAction =
  | "request_context"
  | "delegate_to_skill"
  | "narrative_fallback";

export interface AppAssistantResult {
  workflowId: "rainbond-app-assistant";
  workflowStage: AppAssistantWorkflowStage;
  nextAction: AppAssistantNextAction;
  summary: string;
  candidateScope: ExecutionScopeCandidate;
  selectedWorkflow?: string;
  skillInput?: Record<string, unknown>;
  routedBy?: "llm" | "narrative_fallback";
}

export interface ExecuteRainbondAppAssistantInput {
  message: string;
  actor: RequestActor;
  sessionContext?: Record<string, unknown>;
  skillRouter?: SkillRouter;
}

const NARRATIVE_FALLBACK_SKILL_ID = "rainbond-app-assistant";

function buildUiScopeFromSessionContext(
  sessionContext: Record<string, unknown> = {}
): ExecutionScopeCandidate {
  const rawAppId = sessionContext.appId || sessionContext.app_id;
  const rawComponentId =
    sessionContext.componentId || sessionContext.component_id;

  return {
    teamName:
      typeof sessionContext.teamName === "string"
        ? sessionContext.teamName
        : typeof sessionContext.team_name === "string"
          ? sessionContext.team_name
          : undefined,
    regionName:
      typeof sessionContext.regionName === "string"
        ? sessionContext.regionName
        : typeof sessionContext.region_name === "string"
          ? sessionContext.region_name
          : undefined,
    appId: typeof rawAppId === "string" ? rawAppId : undefined,
    componentId:
      typeof rawComponentId === "string" ? rawComponentId : undefined,
  };
}

export async function executeRainbondAppAssistant(
  input: ExecuteRainbondAppAssistantInput
): Promise<AppAssistantResult> {
  const candidateScope = buildExecutionScopeCandidate({
    explicit: {},
    uiContext: buildUiScopeFromSessionContext(input.sessionContext),
    priorScope: {
      teamName: input.actor.tenantName || input.actor.tenantId,
    },
  });

  if (input.skillRouter) {
    try {
      const choice = await input.skillRouter.route({
        message: input.message,
        sessionContext: input.sessionContext,
        actor: input.actor,
      });
      if (choice && choice.skillId) {
        logWorkflowDebug("workflow.route.llm_router", {
          selectedWorkflow: choice.skillId,
          inputKeys: Object.keys(choice.input || {}),
        });
        return {
          workflowId: "rainbond-app-assistant",
          workflowStage: "select-subflow",
          nextAction: "delegate_to_skill",
          summary: `LLM 路由器选择了 ${choice.skillId}。`,
          candidateScope,
          selectedWorkflow: choice.skillId,
          skillInput: choice.input,
          routedBy: "llm",
        };
      }
      logWorkflowDebug("workflow.route.llm_router_no_choice", {
        message: input.message,
      });
    } catch (error) {
      logWorkflowDebug("workflow.route.llm_router_error", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // No router decision (router missing, threw, or chose nothing). Hand off to
  // the rainbond-app-assistant narrative; the unified LLM loop will pick up
  // SKILL.md as the system prompt and drive the conversation, including
  // requesting any missing scope from the user. We still mark the workflow
  // stage as "resolve-context" when team/app are absent so the executor does
  // not stamp an incomplete verifiedScope onto the session.
  const scopeIncomplete = !candidateScope.teamName || !candidateScope.appId;
  return {
    workflowId: "rainbond-app-assistant",
    workflowStage: scopeIncomplete ? "resolve-context" : "select-subflow",
    nextAction: scopeIncomplete ? "request_context" : "narrative_fallback",
    summary: scopeIncomplete
      ? "当前会话尚未确定团队或应用上下文，转交 rainbond-app-assistant narrative 由 LLM 引导用户补全。"
      : "未匹配到具体子 skill，转交 rainbond-app-assistant narrative 由 LLM 自行判断下一步。",
    candidateScope,
    selectedWorkflow: NARRATIVE_FALLBACK_SKILL_ID,
    routedBy: "narrative_fallback",
  };
}
