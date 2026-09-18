import type { ChatMessage } from "../../llm/types.js";
import type { AbortReason } from "./abort-error.js";

/**
 * Returns whether `messages` contains a tool message responding to the
 * given tool_call_id. Used to detect orphan tool_calls produced when
 * a run aborted between the assistant's tool_calls emission and the
 * tool result append.
 */
export function messagesContainToolResult(
  messages: ChatMessage[],
  toolCallId: string
): boolean {
  for (const m of messages) {
    if (m.role === "tool" && m.tool_call_id === toolCallId) return true;
  }
  return false;
}

/**
 * Implements the 6-case truncation table from design §5.5.
 *
 * Inputs are NEVER mutated — returns a new array (or the same reference
 * when no truncation is needed; callers should treat the return value
 * as immutable regardless).
 *
 * Cases:
 *   A1 — last is assistant with all-orphan tool_calls       → strip tool_calls;
 *                                                            drop entire message
 *                                                            if no content remained
 *   A2 — last is assistant with partial-orphan tool_calls   → keep paired,
 *                                                            strip orphan ids
 *   B  — last is complete assistant text (no tool_calls)    → keep as-is
 *   B-stream — last is partial assistant (`_partial: true`) → drop entire message
 *   C  — last is user (Checkpoint A abort)                  → pop user
 *   D  — last is tool message (paired)                      → keep
 *   E  — empty messages                                     → no-op
 */
export function truncateOnAbort(
  messages: ChatMessage[],
  abortReason: AbortReason
): ChatMessage[] {
  // Case E
  if (!messages || messages.length === 0) return messages;

  const last = messages[messages.length - 1];

  // Case C: Checkpoint A — last is the user message we never got to send.
  if (abortReason === "before_llm" && last.role === "user") {
    return messages.slice(0, -1);
  }

  // Case B-stream: streaming was interrupted; partial assistant marker present.
  if (
    abortReason === "during_stream" &&
    last.role === "assistant" &&
    isPartial(last)
  ) {
    return messages.slice(0, -1);
  }

  // Case A1 / A2: last assistant with one or more tool_calls.
  if (
    last.role === "assistant" &&
    Array.isArray(last.tool_calls) &&
    last.tool_calls.length > 0
  ) {
    const orphanIds = last.tool_calls
      .map((tc) => tc.id)
      .filter((id) => id && !messagesContainToolResult(messages, id));

    if (orphanIds.length === 0) {
      // No orphan; nothing to do.
      return messages;
    }

    if (orphanIds.length === last.tool_calls.length) {
      // Case A1: all orphan → strip tool_calls; drop msg if empty.
      const stripped: ChatMessage = { ...last };
      delete (stripped as { tool_calls?: unknown }).tool_calls;
      const hasContent =
        typeof stripped.content === "string" && stripped.content.trim() !== "";
      if (!hasContent) return messages.slice(0, -1);
      return [...messages.slice(0, -1), stripped];
    }

    // Case A2: partial orphan → keep only paired tool_calls.
    const kept = last.tool_calls.filter((tc) => !orphanIds.includes(tc.id));
    return [
      ...messages.slice(0, -1),
      { ...last, tool_calls: kept },
    ];
  }

  // Case D (trailing tool message) — the trailing pair is fine, but a
  // PRIOR assistant in this slice may still have orphan tool_calls
  // (e.g. assistant emitted [a, b]; only a got a tool result before the
  // user aborted between tools). Anthropic's strict validator rejects
  // those orphans even though they're not at the tail. Strip them.
  //
  // After the strip, if the trailing message is still a tool result, the
  // assistant turn is structurally OPEN — no closing assistant text was
  // emitted because abort beat it. The next user message would then jam
  // onto that open turn and confuse the LLM into "completing" the prior
  // turn first (re-emitting the cancelled reasoning + duplicating the
  // tool call). Append a synthetic [本次操作已取消] assistant message so
  // the conversation closes the cancelled turn semantically.
  if (
    abortReason === "before_tool" ||
    abortReason === "during_tool" ||
    last.role === "tool"
  ) {
    const stripped = stripOrphanToolCalls(messages);
    return appendCancelledCloseIfOpenToolTurn(stripped);
  }

  // Case B (assistant text) and other safe trailing shapes: keep as-is.
  return messages;
}

/**
 * Walk all messages and, for each assistant carrying tool_calls, drop
 * any tool_call_id that has no matching tool result. Mirrors
 * sanitizeOrphanToolCalls (OpenAI's runtime safety net) but applied
 * BEFORE persisting so the Anthropic provider — which lacks that
 * safety net — never sees orphan tool_use blocks.
 */
export function stripOrphanToolCalls(messages: ChatMessage[]): ChatMessage[] {
  let mutated = false;
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (
      m.role === "assistant" &&
      Array.isArray(m.tool_calls) &&
      m.tool_calls.length > 0
    ) {
      const kept = m.tool_calls.filter(
        (tc) => tc.id && messagesContainToolResult(messages, tc.id)
      );
      if (kept.length === m.tool_calls.length) {
        out.push(m);
      } else {
        mutated = true;
        const next: ChatMessage = { ...m };
        if (kept.length === 0) {
          delete (next as { tool_calls?: unknown }).tool_calls;
          // Drop empty assistant entirely if no content remains.
          const hasContent =
            typeof next.content === "string" && next.content.trim() !== "";
          if (!hasContent) continue;
        } else {
          next.tool_calls = kept;
        }
        out.push(next);
      }
    } else {
      out.push(m);
    }
  }
  return mutated ? out : messages;
}

const CANCELLED_CLOSE_MARKER = "[本次操作已取消]";

/**
 * If the conversation tail is `... assistant(tool_calls) → tool(result)`
 * with no closing assistant text, append a synthetic assistant close so
 * the next user turn starts cleanly. Idempotent — re-applying does not
 * stack markers.
 */
function appendCancelledCloseIfOpenToolTurn(
  messages: ChatMessage[]
): ChatMessage[] {
  if (messages.length === 0) return messages;
  const last = messages[messages.length - 1];
  if (last.role !== "tool") return messages;
  // Already closed by a prior synthetic — no-op for idempotency.
  const prev = messages.length >= 2 ? messages[messages.length - 1] : null;
  if (
    prev &&
    prev.role === "assistant" &&
    typeof prev.content === "string" &&
    prev.content === CANCELLED_CLOSE_MARKER
  ) {
    return messages;
  }
  return [
    ...messages,
    { role: "assistant" as const, content: CANCELLED_CLOSE_MARKER },
  ];
}

function isPartial(message: ChatMessage): boolean {
  return (
    (message as ChatMessage & { _partial?: boolean })._partial === true
  );
}
