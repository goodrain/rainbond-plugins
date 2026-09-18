import type { ChatMessage } from "../../llm/types.js";
import { estimateCompactionTokens } from "./compaction.js";

const PRIOR_TURN_MESSAGE_COUNT_CAP = 80;
// Leaves room inside the fixed 256K effective window for the rebuilt system
// prompt, tool schemas, the next user message, and the next model response.
const PRIOR_TURN_TAIL_TOKEN_BUDGET = 160_000;

function findSafeSliceIndex(messages: ChatMessage[], minIndex: number): number {
  for (let index = Math.max(minIndex, 0); index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === "user" || message.role === "system") return index;
    if (
      message.role === "assistant" &&
      (!Array.isArray(message.tool_calls) || message.tool_calls.length === 0)
    ) {
      return index;
    }
  }
  return messages.length;
}

/**
 * Last-resort storage cap. Normal completed turns reach this only after
 * compaction has had an opportunity to summarize the full history.
 */
export function capPriorTurnMessages<T extends ChatMessage>(messages: T[]): T[] {
  if (messages.length === 0) return messages;

  let headEnd = 0;
  while (headEnd < messages.length && messages[headEnd].role === "system") {
    headEnd += 1;
  }
  const head = messages.slice(0, headEnd);

  let tailStart = headEnd;
  if (messages.length - headEnd > PRIOR_TURN_MESSAGE_COUNT_CAP) {
    tailStart = findSafeSliceIndex(
      messages,
      messages.length - PRIOR_TURN_MESSAGE_COUNT_CAP
    );
  }

  let tailTokens = estimateCompactionTokens(messages.slice(tailStart));
  while (
    tailStart < messages.length &&
    tailTokens > PRIOR_TURN_TAIL_TOKEN_BUDGET
  ) {
    const next = findSafeSliceIndex(messages, tailStart + 1);
    if (next >= messages.length) break;
    tailTokens -= estimateCompactionTokens(messages.slice(tailStart, next));
    tailStart = next;
  }

  return tailStart <= headEnd ? messages : [...head, ...messages.slice(tailStart)];
}
