import type {
  ApprovalScope,
  RequestActor,
  RiskLevel,
} from "../../shared/types.js";
import { PersistedEventPublisher } from "../events/persisted-event-publisher.js";
import { resolveToolTimeout } from "../integrations/rainbond-mcp/tool-timeouts.js";
import { buildScopeSignature } from "./context-resolver.js";
import { buildPendingWorkflowActionCompletion } from "./pending-action-result.js";
import {
  canExecuteCompiledSkill,
  executeCompiledWorkflow,
} from "./compiled-executor.js";
import { executeRainbondAppAssistant } from "./rainbond-app-assistant.js";
import type { WorkflowRegistry } from "./registry.js";
import { createWorkflowRegistry } from "./registry.js";
import {
  normalizeSuggestedWorkflowActions,
  type SessionRecord,
  type SessionStore,
  type SuggestedWorkflowAction,
} from "../stores/session-store.js";
import type { RunStore } from "../stores/run-store.js";
import type { McpToolResult } from "../integrations/rainbond-mcp/types.js";
import type { CallToolOptions } from "../integrations/rainbond-mcp/client.js";
import {
  createRunExecutionState,
  type DeferredRunAction,
  type RunExecutionState,
} from "../runtime/run-execution-state.js";
import { logWorkflowDebug } from "./workflow-debug.js";
import type { SkillRouter } from "../skills/skill-router.js";
import type { WorkflowSummarizer } from "../skills/skill-summarizer.js";
import type { LoopLLMClient } from "./loop-runner.js";
import { extractSuggestedActionsFromText } from "../runtime/suggested-actions.js";
import { isSessionOwnedByActor } from "../services/copilot-session-service.js";

interface WorkflowExecutorDeps {
  eventPublisher: PersistedEventPublisher;
  sessionStore: SessionStore;
  runStore: RunStore;
  workflowRegistry?: WorkflowRegistry;
  workflowToolClientFactory?: WorkflowToolClientFactory;
  enableRainbondAppAssistantWorkflow?: boolean;
  skillRouter?: SkillRouter;
  workflowSummarizer?: WorkflowSummarizer;
  loopLLMClient?: LoopLLMClient;
}

export interface ExecuteWorkflowParams {
  actor: RequestActor;
  sessionId: string;
  runId: string;
  message: string;
}

interface WorkflowToolClient {
  callTool<T = unknown>(
    name: string,
    arguments_: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T>>;
  // Optional MCP tools/list passthrough. compiled-executor uses this to
  // surface real per-tool descriptions and inputSchemas to the loop LLM.
  listTools?: () => Promise<import("../integrations/rainbond-mcp/types.js").McpToolDefinition[]>;
}

export type WorkflowToolClientFactory = (params: {
  actor: RequestActor;
  sessionId: string;
}) => Promise<WorkflowToolClient> | WorkflowToolClient;

// Routing gate: a skill runs through the unified server-llm-executor
// (narrative path) whenever its SKILL.md ships no yaml workflow stages.
// Skills that DO ship stages still route through compiled-executor. There
// is no longer any keyword/skill-name allowlist between the router output
// and execution — that lookup was the prior architecture's main source of
// "skill changes require TS edits" friction.
//
// See docs/plans/2026-04-29-narrative-skill-architecture-decision.md and
// docs/plans/2026-04-30-rainbond-skills-sync-workflow.md for context.


function isAppAssistantPrompt(message: string): boolean {
  return /(rainbond.+跑起来|在 rainbond 上跑起来|部署|修复|恢复服务|卡在哪|排查|探针|probe|端口|port|存储|挂载|volume|autoscaler|伸缩|连接信息|helm|chart|模板|template|市场|安装到当前应用|快照|snapshot|发布|publish|回滚|rollback|版本中心|version center|交付|验收|验证|verify|访问地址|url|你能做什么|可以做什么|有哪些流程|有哪些能力|有哪些工作流|workflow|skill|技能|((这个|当前)?(组件|应用).*(怎么了|怎么回事|什么问题|有问题|出问题|啥情况))|((what'?s|what is).*(wrong|issue))|((component|app).*(wrong|issue)))/i.test(
    message
  );
}

export function isContinueWorkflowActionPrompt(message: string): boolean {
  const normalized = (message || "").trim();
  if (!normalized) {
    return false;
  }

  return /^(继续执行|确认执行|继续|立即执行|execute|confirm|run now|是的|是|好的|好|可以|行|没问题|没错|对)$/i.test(
    normalized
  );
}

export function isWorkflowContinuationReferencePrompt(message: string): boolean {
  const normalized = (message || "").trim();
  if (!normalized) {
    return false;
  }

  if (isContinueWorkflowActionPrompt(normalized)) {
    return true;
  }

  return /^(继续排查|继续诊断|继续处理|往下看|下一步|走方案\s*[abAB]|方案\s*[abAB]|按方案\s*[abAB]|选方案\s*[abAB]|选择方案\s*[a-zA-Z一二三四1234]|走这个|按这个|按建议|就按这个|那就这个|走方案[一二12]|方案[一二12]|那就|就用|就按|改用|换成|还是用|再建|仍然|按上面|按之前|按刚才)/.test(
    normalized
  );
}

function splitAssistantContent(content: string): {
  visibleContent: string;
  suggestedPayload: ReturnType<typeof extractSuggestedActionsFromText> | null;
} {
  const suggestedPayload = extractSuggestedActionsFromText(content);
  if (!suggestedPayload) {
    return {
      visibleContent: content,
      suggestedPayload: null,
    };
  }

  return {
    visibleContent:
      suggestedPayload.mainContent || "已生成后续建议，请查看下方卡片。",
    suggestedPayload,
  };
}

function toPublicSuggestedActionItems(actions: SuggestedWorkflowAction[]) {
  return actions.map((item, index) => ({
    actionId: item.actionId || `workflow:${index + 1}`,
    optionKey: item.optionKey || String(index + 1),
    label:
      item.label ||
      (item.optionKey ? `方案${item.optionKey}` : `方案${index + 1}`),
    description: item.description,
    recommended: item.recommended === true,
    requiresApproval:
      typeof item.requiresApproval === "boolean"
        ? item.requiresApproval
        : item.pendingAction.requiresApproval,
    source: item.source || "workflow",
  }));
}

function cloneRunExecutionState(
  state: RunExecutionState
): RunExecutionState {
  return {
    ...state,
    messages: state.messages.map((message) => ({
      ...message,
      ...(message.tool_calls
        ? {
            tool_calls: message.tool_calls.map((toolCall) => ({
              ...toolCall,
              function: {
                ...toolCall.function,
              },
            })),
          }
        : {}),
    })),
    pendingApprovals: state.pendingApprovals.map((approval) => ({
      ...approval,
      arguments: { ...approval.arguments },
      followUpActions: approval.followUpActions?.map((item) => ({
        ...item,
        arguments: { ...item.arguments },
      })),
    })),
    deferredAction: state.deferredAction
      ? {
          ...state.deferredAction,
          arguments: { ...state.deferredAction.arguments },
          resolutionTool: state.deferredAction.resolutionTool
            ? {
                ...state.deferredAction.resolutionTool,
                arguments: { ...state.deferredAction.resolutionTool.arguments },
              }
            : undefined,
        }
      : state.deferredAction,
    completedToolCallIds: [...state.completedToolCallIds],
  };
}

export class WorkflowExecutor {
  private readonly registry: WorkflowRegistry;
  private readonly enableRainbondAppAssistantWorkflow: boolean;

  constructor(private readonly deps: WorkflowExecutorDeps) {
    this.registry = deps.workflowRegistry || createWorkflowRegistry();
    this.enableRainbondAppAssistantWorkflow =
      deps.enableRainbondAppAssistantWorkflow === true;
  }

  private async patchRoutingState(session: SessionRecord, patch: Partial<SessionRecord>): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const latest = await this.deps.sessionStore.getById(session.sessionId, session.tenantId);
      if (!latest || latest.contextSignature !== session.contextSignature) return;
      if (this.deps.sessionStore.updateWithVersion) {
        if (await this.deps.sessionStore.updateWithVersion(latest.sessionId, latest.tenantId, latest.updatedAt, patch)) return;
      } else {
        // Compatibility for custom stores predating versioned patches.
        await this.deps.sessionStore.update({...latest, ...patch});
        return;
      }
    }
    throw new Error("Session changed concurrently while selecting a skill; no stale routing state was written.");
  }

  async execute(params: ExecuteWorkflowParams): Promise<boolean> {
    const session = await this.deps.sessionStore.getById(
      params.sessionId,
      params.actor.tenantId
    );
    if (!session || !isSessionOwnedByActor(session, params.actor)) {
      throw new Error("Session not found");
    }
    const run = await this.deps.runStore.getById(
      params.runId,
      params.actor.tenantId
    );
    if (!run) {
      throw new Error("Run not found");
    }

    logWorkflowDebug("workflow.route.input", {
      message: params.message,
      hasPendingWorkflowAction: !!session.pendingWorkflowAction,
      hasPendingWorkflowContinuation: !!session.pendingWorkflowContinuation,
      isContinueWorkflowActionPrompt: isContinueWorkflowActionPrompt(
        params.message
      ),
      isWorkflowContinuationReferencePrompt:
        isWorkflowContinuationReferencePrompt(params.message),
      isAppAssistantPrompt: isAppAssistantPrompt(params.message),
      sessionContext: session.context,
    });

    if (
      session.pendingWorkflowAction &&
      isContinueWorkflowActionPrompt(params.message)
    ) {
      logWorkflowDebug("workflow.route.pending_action", {
        toolName: session.pendingWorkflowAction.toolName,
        requiresApproval: session.pendingWorkflowAction.requiresApproval,
      });
      return this.executePendingWorkflowAction(params, session);
    }

    // A selected option continues the current narrative task, even when its
    // label contains routing keywords such as “部署”. Do not overwrite manuals.
    const active = session.pendingWorkflowContinuation?.activeSkillIds ||
      (session.pendingWorkflowContinuation?.selectedWorkflow
        ? [session.pendingWorkflowContinuation.selectedWorkflow] : []);
    const explicitNewTask = /(?:换(?:个|一个)(?:项目|任务|应用)|切换到(?:另一个|新的)(?:项目|任务|应用)|新任务[：:]|重新开始一个任务|start a new task|switch projects)/i.test(params.message);
    if (explicitNewTask && active.length > 0) {
      await this.patchRoutingState(session, {pendingWorkflowContinuation: undefined, pendingWorkflowAction: undefined});
    }
    const suggestedAnswer = (session.pendingWorkflowContinuation?.suggestedActions || []).some(
      action => [action.description, action.label].some(text => text && text.length > 4 && params.message.includes(text))
    );
    const narrativeContinuation = session.pendingWorkflowContinuation?.selectedWorkflow &&
      !canExecuteCompiledSkill(session.pendingWorkflowContinuation.selectedWorkflow);
    if (active.length > 0 && narrativeContinuation && !explicitNewTask &&
        (isWorkflowContinuationReferencePrompt(params.message) || suggestedAnswer)) {
      return false;
    }

    // Continuation messages no longer need a dedicated bespoke handler.
    // After the cross-turn priorTurnMessages persistence (see
    // docs/plans/2026-04-30-llm-context-management-followups.md) every
    // user message inherits the previous turn's full message history (tool
    // calls, results, assistant summary), so the unified server-llm-executor
    // can resume narrative skills natively without controller-side
    // pre-injection or skill-specific subflow code.

    if (!this.enableRainbondAppAssistantWorkflow) {
      return false;
    }

    if (!isAppAssistantPrompt(params.message)) {
      return false;
    }

    const workflow = this.registry.get("rainbond-app-assistant");
    if (!workflow) {
      return false;
    }

    await this.deps.eventPublisher.publish({
      type: "workflow.selected",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        workflow_id: workflow.id,
        workflow_name: workflow.name,
      },
    });

    const result = await executeRainbondAppAssistant({
      message: params.message,
      actor: params.actor,
      sessionContext: session.context,
      skillRouter: this.deps.skillRouter,
    });

    logWorkflowDebug("workflow.route.result", {
      workflowId: result.workflowId,
      workflowStage: result.workflowStage,
      nextAction: result.nextAction,
      selectedWorkflow: result.selectedWorkflow,
      candidateScope: result.candidateScope,
      summary: result.summary,
    });

    if (result.workflowStage !== "resolve-context") {
      const verifiedScope = {
        ...result.candidateScope,
        verified: true as const,
      };
      await this.patchRoutingState(session, {
        lastVerifiedScopeSignature: buildScopeSignature(verifiedScope),
        verifiedScope,
      });
    }

    await this.deps.eventPublisher.publish({
      type: "workflow.stage",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        workflow_id: result.workflowId,
        workflow_stage: result.workflowStage,
        next_action: result.nextAction,
      },
    });

    // Narrative-only skills (SKILL.md without yaml workflow stages) skip the
    // compiled state machine entirely. They run through the unified
    // server-llm-executor with their narrative as system prompt — stamping
    // the routed skill onto the session here lets the controller pick it up
    // as currentSkillId and inject the right narrative on the very first
    // turn.
    if (
      result.selectedWorkflow &&
      !canExecuteCompiledSkill(result.selectedWorkflow)
    ) {
      logWorkflowDebug("workflow.narrative_handoff", {
        selectedWorkflow: result.selectedWorkflow,
        nextAction: result.nextAction,
      });
      await this.patchRoutingState(session, {
        pendingWorkflowAction: undefined,
        pendingWorkflowContinuation: {
          workflowId: result.workflowId,
          selectedWorkflow: result.selectedWorkflow,
          // Seed the deep-dive active list with the router's pick. The
          // main LLM expands this list via select_skill_* tool calls when
          // a top-level orchestrator needs to deep-dive into a specialized
          // skill; the executor mutates this field in place via its
          // persistSkillSelection hook.
          activeSkillIds: [result.selectedWorkflow],
          nextAction: result.nextAction,
          summary: result.summary || "",
          subflowData: result.skillInput
            ? { skillInput: result.skillInput }
            : {},
          toolCalls: [],
        },
      });
      return false;
    }

    const subflowExecution = await this.executeSelectedSubflow({
      actor: params.actor,
      sessionId: params.sessionId,
      runId: params.runId,
      result,
      message: params.message,
    });
    if (result.skillInput && Object.keys(result.skillInput).length > 0) {
      subflowExecution.subflowData = {
        ...(subflowExecution.subflowData || {}),
        skillInput: result.skillInput,
      };
    }
    logWorkflowDebug("subflow.execution.result", {
      workflowId: result.workflowId,
      selectedWorkflow: result.selectedWorkflow,
      nextAction: result.nextAction,
      summary: subflowExecution.summary || result.summary,
      toolCalls: subflowExecution.toolCalls,
      subflowData: subflowExecution.subflowData,
      structuredResultPatch: subflowExecution.structuredResultPatch,
    });
    const assistantContent = subflowExecution.summary || result.summary;
    const explicitSuggestedActions = normalizeSuggestedWorkflowActions(
      subflowExecution.suggestedActions
    );
    const publicSuggestedActions = explicitSuggestedActions
      ? toPublicSuggestedActionItems(explicitSuggestedActions)
      : null;
    const {
      visibleContent,
      suggestedPayload,
    } = explicitSuggestedActions && explicitSuggestedActions.length > 0
      ? {
          visibleContent: assistantContent,
          suggestedPayload: null,
        }
      : splitAssistantContent(assistantContent);
    await this.deps.eventPublisher.publish({
      type: "chat.message",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        role: "assistant",
        content: visibleContent,
      },
    });

    if (publicSuggestedActions) {
      await this.deps.eventPublisher.publish({
        type: "chat.suggested_actions",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          summary: "后续建议",
          actions: publicSuggestedActions,
        },
      });
    } else if (suggestedPayload) {
      await this.deps.eventPublisher.publish({
        type: "chat.suggested_actions",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          summary: suggestedPayload.summary,
          actions: suggestedPayload.actions,
        },
      });
    }

    await this.deps.eventPublisher.publish({
      type: "workflow.completed",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        workflow_id: result.workflowId,
        workflow_stage: result.workflowStage,
        next_action: result.nextAction,
        structured_result: {
          ...result,
          summary: visibleContent,
          ...(publicSuggestedActions
            ? { suggestedActions: publicSuggestedActions }
            : suggestedPayload
              ? { suggestedActions: suggestedPayload.actions }
              : {}),
          tool_calls: subflowExecution.toolCalls,
          subflowData: subflowExecution.subflowData,
          ...(subflowExecution.structuredResultPatch || {}),
        },
      },
    });

    if (subflowExecution.proposedToolAction) {
      await this.deps.sessionStore.update(
        {
          ...session,
          lastVerifiedScopeSignature:
            result.workflowStage !== "resolve-context"
              ? buildScopeSignature({
                  ...result.candidateScope,
                  verified: true,
                })
              : session.lastVerifiedScopeSignature,
          verifiedScope:
            result.workflowStage !== "resolve-context"
              ? {
                  ...result.candidateScope,
                  verified: true,
                }
              : session.verifiedScope,
          pendingWorkflowAction: {
            toolName: subflowExecution.proposedToolAction.toolName,
            requiresApproval: subflowExecution.proposedToolAction.requiresApproval,
            risk: subflowExecution.proposedToolAction.risk,
            scope: subflowExecution.proposedToolAction.scope,
            description: subflowExecution.proposedToolAction.description,
            arguments: subflowExecution.proposedToolAction.arguments,
          },
          pendingWorkflowContinuation: undefined,
        }
      );
    } else {
      await this.deps.sessionStore.update({
        ...session,
        pendingWorkflowAction: undefined,
        pendingWorkflowContinuation: {
          workflowId: result.workflowId,
          selectedWorkflow: result.selectedWorkflow,
          nextAction: result.nextAction,
          summary: visibleContent,
          subflowData: subflowExecution.subflowData,
          toolCalls: subflowExecution.toolCalls,
          ...(explicitSuggestedActions
            ? { suggestedActions: explicitSuggestedActions }
            : {}),
        },
      });
    }

    const nextExecutionState = run.executionState
      ? cloneRunExecutionState(run.executionState)
      : createRunExecutionState({
          runId: run.runId,
          sessionId: run.sessionId,
          tenantId: run.tenantId,
          initialMessage: run.messageText,
        });
    nextExecutionState.status = "completed";
    nextExecutionState.finalOutput = visibleContent;
    nextExecutionState.deferredAction =
      subflowExecution.proposedToolAction?.deferredAction || null;
    await this.deps.runStore.update({
      ...run,
      executionState: nextExecutionState,
    });

    await this.deps.eventPublisher.publish({
      type: "run.status",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        status: "done",
      },
    });

    return true;
  }

  private async executeSelectedSubflow(params: {
    actor: RequestActor;
    sessionId: string;
    runId: string;
    result: Awaited<ReturnType<typeof executeRainbondAppAssistant>>;
    message: string;
  }): Promise<{
    summary?: string;
    toolCalls: Array<{ name: string; status: string }>;
    lastSequence?: number;
    subflowData?: Record<string, unknown>;
    structuredResultPatch?: Record<string, unknown>;
    suggestedActions?: SuggestedWorkflowAction[];
    proposedToolAction?: {
      toolName: string;
      requiresApproval: boolean;
      description?: string;
      risk?: RiskLevel;
      scope?: ApprovalScope;
      arguments: Record<string, unknown>;
      deferredAction?: DeferredRunAction;
    };
  }> {
    const { result, actor, sessionId, runId, message } = params;
    if (!result.selectedWorkflow || !this.deps.workflowToolClientFactory) {
      return { toolCalls: [] };
    }

    const client = await this.deps.workflowToolClientFactory({
      actor,
      sessionId,
    });

    logWorkflowDebug("subflow.route", {
      selectedWorkflow: result.selectedWorkflow,
      nextAction: result.nextAction,
      candidateScope: result.candidateScope,
      compiledEligible: canExecuteCompiledSkill(result.selectedWorkflow),
    });

    if (canExecuteCompiledSkill(result.selectedWorkflow)) {
      const compiledResult = await executeCompiledWorkflow({
        skillId: result.selectedWorkflow,
        actor,
        candidateScope: result.candidateScope,
        client,
        sequenceStart: 4,
        input: result.skillInput,
        userMessage: message,
        summarizer: this.deps.workflowSummarizer,
        loopLLMClient: this.deps.loopLLMClient,
        publishToolTrace: async (trace) => {
          await this.publishToolTrace(
            actor.tenantId,
            sessionId,
            runId,
            {
              tool_name: trace.tool_name,
              trace_sequence: trace.sequence,
              input: trace.input,
              ...(trace.output ? { output: trace.output } : {}),
            }
          );
        },
      });

      if (!compiledResult.pendingApproval) {
        return compiledResult;
      }

      return {
        ...compiledResult,
        proposedToolAction: {
          toolName: compiledResult.pendingApproval.toolName,
          requiresApproval: true,
          description: compiledResult.pendingApproval.description,
          risk: compiledResult.pendingApproval.risk,
          scope: compiledResult.pendingApproval.scope,
          arguments: compiledResult.pendingApproval.arguments,
        },
      };
    }


    return { toolCalls: [] };
  }


  private async executePendingWorkflowAction(
    params: ExecuteWorkflowParams,
    session: SessionRecord
  ): Promise<boolean> {
    const pending = session.pendingWorkflowAction;
    if (!pending) {
      return false;
    }

    await this.deps.eventPublisher.publish({
      type: "workflow.selected",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        workflow_id: "pending-workflow-action",
        workflow_name: "Pending Workflow Action",
      },
    });

    if (pending.requiresApproval) {
      await this.deps.eventPublisher.publish({
        type: "chat.message",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          role: "assistant",
          content: "该动作已准备完成，但根据当前策略仍需接入统一审批后才能真正执行。",
        },
      });
      await this.deps.eventPublisher.publish({
        type: "workflow.completed",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          workflow_id: "pending-workflow-action",
          workflow_stage: "approval-required",
          next_action: "request_approval",
          structured_result: {
            pendingAction: pending,
          },
        },
      });
      await this.deps.eventPublisher.publish({
        type: "run.status",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          status: "done",
        },
      });
      return true;
    }

    if (!this.deps.workflowToolClientFactory) {
      return false;
    }

    const client = await this.deps.workflowToolClientFactory({
      actor: params.actor,
      sessionId: params.sessionId,
    });
    await this.publishToolTrace(params.actor.tenantId, params.sessionId, params.runId, {
      tool_name: pending.toolName,
      input: pending.arguments,
    });
    // Apply the per-tool timeout override here too: without it, an approved
    // long operation (e.g. create_component_from_source repo detection) gets
    // the 30s default and dies with "This operation was aborted".
    const output = await client.callTool(pending.toolName, pending.arguments, {
      timeoutMs: resolveToolTimeout(pending.toolName),
    });
    await this.publishToolTrace(params.actor.tenantId, params.sessionId, params.runId, {
      tool_name: pending.toolName,
      input: pending.arguments,
      output,
    });
    const completion = buildPendingWorkflowActionCompletion(pending, output);
    const {
      visibleContent: completionVisibleContent,
      suggestedPayload: completionSuggestedPayload,
    } = splitAssistantContent(completion.summary);

    await this.deps.sessionStore.update({
      ...session,
      pendingWorkflowAction: undefined,
    });

    await this.deps.eventPublisher.publish({
      type: "chat.message",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        role: "assistant",
        content: completionVisibleContent,
      },
    });
    if (completionSuggestedPayload) {
      await this.deps.eventPublisher.publish({
        type: "chat.suggested_actions",
        tenantId: params.actor.tenantId,
        sessionId: params.sessionId,
        runId: params.runId,
        data: {
          summary: completionSuggestedPayload.summary,
          actions: completionSuggestedPayload.actions,
        },
      });
    }
    await this.deps.eventPublisher.publish({
      type: "workflow.completed",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        workflow_id: "pending-workflow-action",
        workflow_stage: completion.workflowStage,
        next_action: completion.nextAction,
        structured_result: {
          ...completion.structuredResult,
          summary: completionVisibleContent,
        },
      },
    });
    await this.deps.eventPublisher.publish({
      type: "run.status",
      tenantId: params.actor.tenantId,
      sessionId: params.sessionId,
      runId: params.runId,
      data: {
        status: "done",
      },
    });
    return true;
  }

  private async publishToolTrace(
    tenantId: string,
    sessionId: string,
    runId: string,
    data: Record<string, unknown>
  ) {
    const traceSequence =
      typeof data.trace_sequence === "number" ? data.trace_sequence : undefined;
    const traceSequenceBase =
      traceSequence !== undefined && data && typeof data.output !== "undefined"
        ? traceSequence - 1
        : traceSequence;
    const tracePayload = {
      ...data,
      trace_id:
        typeof data.trace_id === "string" && data.trace_id
          ? data.trace_id
          : traceSequenceBase !== undefined
            ? `trace_${runId}_${traceSequenceBase}`
            : `trace_${runId}_${Date.now()}`,
    };
    await this.deps.eventPublisher.publish({
      type: "chat.trace",
      tenantId,
      sessionId,
      runId,
      data: tracePayload,
    });
  }
}
