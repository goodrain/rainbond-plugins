import {
  publicCopilotEventSchema,
  type PublicCopilotEvent,
} from "../../shared/contracts.js";
import { createEventRecord } from "../stores/event-store.js";
import type { EventSequenceAllocator } from "./event-sequence-allocator.js";
import type { SseBroker } from "./sse-broker.js";
import type { TelemetryClient } from "../telemetry/types.js";
import {
  classifyMcpError,
  extractMcpErrorText,
  extractMcpErrorDisplay,
  structuredReasonCode,
} from "../telemetry/mcp-error-classifier.js";
import { extractFailureContextSignals } from "../telemetry/failure-context-signals.js";
import type { RunRecord } from "../stores/run-store.js";
import type { OperationLogProjector } from "../operation-records/operation-log-projector.js";
import { SHARED_SESSION_TENANT_ID } from "../../shared/session-scope.js";

export interface PublishCopilotEventInput {
  type: string;
  tenantId: string;
  sessionId: string;
  runId: string;
  sequence?: number;
  data: Record<string, unknown>;
  timestamp?: string;
}

type TelemetryContextResolver = (
  event: PublicCopilotEvent
) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;

type RunResolver = (
  event: PublicCopilotEvent
) => Promise<RunRecord | null | undefined> | RunRecord | null | undefined;
type EventMirror = (
  event: PublicCopilotEvent
) => Promise<void> | void;

const TERMINAL_RUN_STATUSES = new Set<RunRecord["status"]>([
  "completed",
  "failed",
  "cancelled",
]);

// Upper bound on the AI answer text we ship to telemetry. Final answers are
// usually short, but a runaway response (large code dump, log paste-back)
// would otherwise bloat every batch and the answer column. Beyond this we
// truncate and flag answer_truncated so analytics knows the text is partial.
const ANSWER_TEXT_LIMIT = 8000;

export class PersistedEventPublisher {
  private readonly emittedRunCompletions = new Set<string>();
  private readonly emittedSkillSelections = new Set<string>();
  // Latest assistant answer text seen per run, captured from the chat.message /
  // chat.message.completed events that flow through publish() before the run's
  // terminal run.status event. The run record's executionState.finalOutput is
  // NOT reliably persisted at completion time (it can stay null with status
  // "running"), so the event stream is the authoritative source for the answer.
  private readonly latestAnswerByRun = new Map<string, string>();

  constructor(
    private readonly broker: SseBroker,
    private readonly telemetry?: TelemetryClient,
    private readonly resolveTelemetryContext?: TelemetryContextResolver,
    private readonly sequenceAllocator?: EventSequenceAllocator,
    private readonly resolveRun?: RunResolver,
    private readonly operationProjector?: OperationLogProjector,
    private readonly mirrorEvent?: EventMirror
  ) {}

  async publish(input: PublishCopilotEventInput): Promise<PublicCopilotEvent> {
    const sequence =
      input.sequence ??
      (await this.sequenceAllocator?.next(input.runId, input.tenantId));
    if (sequence === undefined) {
      throw new Error(
        "PersistedEventPublisher.publish requires either input.sequence or a sequence allocator"
      );
    }

    const event = publicCopilotEventSchema.parse({
      type: input.type,
      tenantId: input.tenantId,
      sessionId: input.sessionId,
      runId: input.runId,
      sequence,
      timestamp: input.timestamp ?? new Date().toISOString(),
      data: input.data,
    });

    await this.broker.publish(
      createEventRecord({
        tenantId: event.tenantId,
        sessionId: event.sessionId,
        runId: event.runId,
        sequence: event.sequence,
        eventType: event.type,
        payload: event,
        createdAt: event.timestamp,
      })
    );

    await this.projectOperationEvent(event);
    await this.mirrorEvent?.(event);
    await this.publishTelemetry(event);

    return event;
  }

  private async projectOperationEvent(event: PublicCopilotEvent): Promise<void> {
    if (!this.operationProjector) return;
    try {
      const context =
        event.type === "approval.requested"
          ? await this.resolveTelemetryContext?.(event)
          : undefined;
      await this.operationProjector.projectEvent(event, context);
    } catch (error) {
      console.error("[operation-record] projection failed", {
        runId: event.runId,
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async publishTelemetry(event: PublicCopilotEvent): Promise<void> {
    if (!this.telemetry) return;
    try {
      const data = event.data || {};
      this.captureAnswerText(event, data);
      const sseStatus = typeof data.status === "string" ? data.status : "";
      // Only a few event types actually enqueue telemetry. Skip the
      // resolveTelemetryContext IO (a sessionStore.getById round-trip,
      // ~40ms over remote MySQL) for everything else — most notably the
      // per-token chat.message.delta / chat.message.reasoning.delta floods.
      const isMcpTrace =
        event.type === "chat.trace" && typeof data.tool_name === "string";
      const isSkillSelected = event.type === "workflow.selected";
      const isRunTerminal =
        event.type === "run.status" &&
        (sseStatus === "done" || sseStatus === "error");
      if (!isMcpTrace && !isSkillSelected && !isRunTerminal) return;
      const context = await this.resolveTelemetryContext?.(event);
      if (isMcpTrace) {
        const output = data.output as { isError?: unknown } | undefined;
        const isError = !!output?.isError;
        // Two distinct reads: errorText keeps the status-code-bearing blob so
        // classifyMcpError can map "...404..." -> not_found; errorMessage is the
        // clean, human-facing reason (console msg_show) we store and show in the
        // daily-report sample.
        const errorText = isError ? extractMcpErrorText(output) : undefined;
        const errorMessage = isError ? extractMcpErrorDisplay(output) : undefined;
        // Prefer console's authoritative details.reason (e.g. dependency_conflict)
        // over text inference: a 412 conflict has no pattern classifyMcpError can
        // match and would otherwise be "unknown".
        const errorCode = isError
          ? structuredReasonCode(output) ?? classifyMcpError(errorText)
          : undefined;
        // Deploy-failure Pareto signal: a successful failure-context tool call
        // carries the M6 classified_reason (image_pull_failed, crash_loop ...).
        // Stash it on the payload so downstream reporting can group by it.
        const failureSignals = !isError
          ? extractFailureContextSignals(data.tool_name, output)
          : undefined;
        await this.telemetry.enqueue({
          event_kind: isError ? "agent.mcp.failed" : "agent.mcp.called",
          event_id: `evt_${event.runId}_${event.sequence}_mcp`,
          occurred_at: event.timestamp,
          session_id: event.sessionId,
          run_id: event.runId,
          name: data.tool_name as string,
          status: isError ? "error" : "success",
          error_code: errorCode,
          error_message: errorMessage,
          payload: {
            tool_call_id: data.tool_call_id,
            has_output: Object.prototype.hasOwnProperty.call(data, "output"),
            input_keys:
              data.input && typeof data.input === "object"
                ? Object.keys(data.input as Record<string, unknown>)
                : [],
            ...(failureSignals ?? {}),
          },
          context,
        });
      }

      if (isSkillSelected) {
        const workflowId =
          typeof data.workflow_id === "string" ? data.workflow_id : "";
        if (workflowId) {
          await this.telemetry.enqueue({
            event_kind: "agent.skill.called",
            event_id: `evt_${event.runId}_${event.sequence}_skill`,
            occurred_at: event.timestamp,
            session_id: event.sessionId,
            run_id: event.runId,
            name: workflowId,
            status: "success",
            context,
            payload: {
              workflow_name: data.workflow_name,
              source: "workflow.selected",
            },
          });
        }
      }

      if (isRunTerminal) {
        await this.emitRunCompleted(event, context);
      }
    } catch {
      // Telemetry must never break event delivery.
    }
  }

  private async emitRunCompleted(
    event: PublicCopilotEvent,
    context: Record<string, unknown> | undefined
  ): Promise<void> {
    if (!this.telemetry || !this.resolveRun) return;
    if (this.emittedRunCompletions.has(event.runId)) return;
    const run = await this.resolveRun(event);
    if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) return;
    await this.enqueueRunCompleted(run, {
      runId: event.runId,
      sessionId: event.sessionId,
      occurredAt: event.timestamp,
      context,
    });
  }

  /**
   * Emit `agent.run.completed` from an authoritative terminal run record.
   *
   * The SSE-triggered path (emitRunCompleted) reads the run status from the
   * store at the instant a `run.status` event is published. On the success
   * path the LLM executor publishes `run.status:done` from inside execute()
   * BEFORE the controller persists the run row as `completed`, so that read
   * sees a still-`running` row and bails — successful runs never reported
   * completion and the telemetry success rate stayed structurally 0%. The
   * controller calls this right after it persists the terminal status,
   * passing the freshly-updated record, which closes the race. Failure paths
   * already persist the row before publishing `run.status:error`, so they
   * keep flowing through emitRunCompleted; the shared dedupe guard guarantees
   * exactly-once across both entry points. Idempotent and best-effort: it
   * never throws into the run path.
   */
  async reportRunCompleted(params: {
    run: RunRecord;
    sessionId: string;
    occurredAt?: string;
    context?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.telemetry) return;
    if (!TERMINAL_RUN_STATUSES.has(params.run.status)) return;
    try {
      await this.enqueueRunCompleted(params.run, {
        runId: params.run.runId,
        sessionId: params.sessionId,
        occurredAt: params.occurredAt ?? new Date().toISOString(),
        context: params.context,
      });
    } catch {
      // Telemetry must never break run completion.
    }
  }

  /**
   * Emit `agent.skill.called` for a skill the main LLM expanded via a
   * `select_skill_<id>` tool call.
   *
   * Only the legacy top-level router publishes a `workflow.selected` SSE event
   * (hard-coded to rainbond-app-assistant), so the SSE-driven telemetry only
   * ever saw that single skill — sub-skill deep-dives (bootstrap,
   * troubleshooter, delivery-verifier, …) were invisible (GAP-B: 1 skill in
   * 4 days). The modern executor calls this directly when it activates a new
   * skill, giving the skill dimension real coverage. Direct enqueue (no SSE
   * event) keeps this off the frontend event stream. Idempotent per
   * (run, skill) and best-effort: it never throws into the run loop.
   */
  async reportSkillSelected(params: {
    tenantId?: string;
    workflowId: string;
    workflowName?: string;
    sessionId: string;
    runId: string;
    occurredAt?: string;
    source?: string;
    context?: Record<string, unknown>;
  }): Promise<void> {
    if (!params.workflowId) return;
    if (this.operationProjector) {
      try {
        await this.operationProjector.recordSkillSelected({
          tenantId: params.tenantId || SHARED_SESSION_TENANT_ID,
          sessionId: params.sessionId,
          runId: params.runId,
          skillId: params.workflowId,
          skillName: params.workflowName,
          occurredAt: params.occurredAt,
          source: params.source,
          context: params.context,
        });
      } catch (error) {
        console.error("[operation-record] skill projection failed", {
          runId: params.runId,
          workflowId: params.workflowId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!this.telemetry) return;
    const dedupeKey = `${params.runId}:${params.workflowId}`;
    if (this.emittedSkillSelections.has(dedupeKey)) return;
    this.emittedSkillSelections.add(dedupeKey);
    try {
      await this.telemetry.enqueue({
        event_kind: "agent.skill.called",
        event_id: `evt_${params.runId}_skill_${params.workflowId}`,
        occurred_at: params.occurredAt ?? new Date().toISOString(),
        session_id: params.sessionId,
        run_id: params.runId,
        name: params.workflowId,
        status: "success",
        context: params.context,
        payload: {
          workflow_name: params.workflowName,
          source: params.source ?? "select_skill",
        },
      });
    } catch {
      // Telemetry must never break skill expansion.
    }
  }

  private async enqueueRunCompleted(
    run: RunRecord,
    meta: {
      runId: string;
      sessionId: string;
      occurredAt: string;
      context?: Record<string, unknown>;
    }
  ): Promise<void> {
    if (!this.telemetry) return;
    if (this.emittedRunCompletions.has(meta.runId)) return;
    this.emittedRunCompletions.add(meta.runId);

    const startedAtMs = run.startedAt ? Date.parse(run.startedAt) : NaN;
    const finishedAtMs = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
    const duration_ms = Number.isFinite(startedAtMs)
      ? Math.max(0, finishedAtMs - startedAtMs)
      : undefined;
    const tool_call_count =
      run.executionState?.completedToolCallIds?.length ?? 0;
    const isFailure = run.status !== "completed";
    const errorMessage = isFailure ? run.errorMessage : undefined;
    const errorCode = isFailure ? classifyMcpError(errorMessage) : undefined;

    await this.telemetry.enqueue({
      event_kind: "agent.run.completed",
      event_id: `evt_${meta.runId}_completed`,
      occurred_at: meta.occurredAt,
      session_id: meta.sessionId,
      run_id: meta.runId,
      status: isFailure ? "error" : "success",
      duration_ms,
      error_code: errorCode,
      error_message: errorMessage,
      payload: {
        run_status: run.status,
        tool_call_count,
      },
      context: meta.context,
    });

    await this.enqueueAnswerCreated(run, meta);
  }

  /**
   * Stash the final assistant answer text as it streams by. The last
   * chat.message (role assistant) / chat.message.completed before the terminal
   * run.status carries the user-visible answer; we keep the most recent one per
   * run and emit it at completion. Cheap by design: the per-token
   * chat.message.delta flood is ignored, only whole-message events are kept.
   */
  private captureAnswerText(
    event: PublicCopilotEvent,
    data: Record<string, unknown>
  ): void {
    const isAssistantMessage =
      (event.type === "chat.message" && data.role === "assistant") ||
      event.type === "chat.message.completed";
    if (!isAssistantMessage) return;
    const content = data.content;
    if (typeof content === "string" && content.length > 0) {
      this.latestAnswerByRun.set(event.runId, content);
    }
  }

  /**
   * Emit `agent.answer.created` carrying the final assistant answer text so the
   * telemetry backend can pair questions with the AI's reply (by run_id) and
   * evaluate answer quality. The text comes from the captured chat.message
   * stream (executionState.finalOutput is unreliable at completion). Only
   * successful runs carry a real answer; failures already report via
   * agent.run.completed.error_message, so we skip them. Called from inside the
   * run-completed dedupe guard, so it is exactly-once per run. Always frees the
   * per-run cache entry; best-effort: a missing/blank answer emits nothing.
   */
  private async enqueueAnswerCreated(
    run: RunRecord,
    meta: { runId: string; sessionId: string; occurredAt: string; context?: Record<string, unknown> }
  ): Promise<void> {
    if (!this.telemetry) return;
    const answer = this.latestAnswerByRun.get(meta.runId);
    this.latestAnswerByRun.delete(meta.runId);
    if (run.status !== "completed") return;
    if (typeof answer !== "string" || answer.length === 0) return;

    const truncated = answer.length > ANSWER_TEXT_LIMIT;
    const answerText = truncated ? answer.slice(0, ANSWER_TEXT_LIMIT) : answer;

    await this.telemetry.enqueue({
      event_kind: "agent.answer.created",
      event_id: `evt_${meta.runId}_answer`,
      occurred_at: meta.occurredAt,
      session_id: meta.sessionId,
      run_id: meta.runId,
      status: "success",
      payload: {
        answer_text: answerText,
        answer_truncated: truncated,
        answer_length: answer.length,
      },
      context: meta.context,
    });
  }
}
