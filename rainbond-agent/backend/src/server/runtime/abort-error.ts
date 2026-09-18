/**
 * AbortError is thrown by run-loop checkpoints (and propagates up from
 * LLM/MCP fetch via AbortSignal) when a run has been requested to stop.
 *
 * The `reason` distinguishes which checkpoint or layer detected the abort,
 * so the truncation protocol (truncateOnAbort) can pick the right rule
 * for the trailing message in priorTurnMessages.
 *
 * See docs/plans/2026-05-07-session-lifecycle-design.md §5.5 for the
 * 6-case truncation table.
 */
export type AbortReason =
  | "before_llm" // Checkpoint A: top of run-loop iteration, before chat()
  | "after_llm" // Checkpoint B: after chat() returned, before any tool call
  | "before_tool" // Checkpoint C: top of for-loop over tool_calls
  | "during_stream" // streaming was interrupted mid-flight
  | "during_tool"; // MCP fetch was aborted

export class AbortError extends Error {
  public readonly reason: AbortReason;

  constructor(reason: AbortReason, message?: string) {
    super(message ?? `aborted_${reason}`);
    this.name = "AbortError";
    this.reason = reason;
  }
}

export function isAbortError(err: unknown): err is AbortError {
  return err instanceof AbortError;
}
