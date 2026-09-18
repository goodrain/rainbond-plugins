// @vitest-environment node
import { describe, expect, it } from "vitest";
import { advanceRunLoop } from "../../../src/server/runtime/run-loop";
import { createRunExecutionState } from "../../../src/server/runtime/run-execution-state";
import { AbortError } from "../../../src/server/runtime/abort-error";
import {
  truncateOnAbort,
  messagesContainToolResult,
} from "../../../src/server/runtime/truncate-on-abort";
import type {
  ChatCompletionResponse,
  ChatMessage,
} from "../../../src/llm/types";

/**
 * P0-3 step 1 acceptance test (regression for the merged step 1+3).
 *
 * Scenario reproducing why step 1 (abort) and step 3 (truncation)
 * MUST ship together for the Anthropic provider:
 *
 *   1. User sends message; Anthropic returns assistant with tool_calls.
 *   2. Run-loop dispatches first tool; user clicks "Stop" before second
 *      tool dispatches → Checkpoint C fires → AbortError(before_tool).
 *   3. Run is cancelled. priorTurnMessages now contains a trailing
 *      assistant with tool_calls, only some of which have results.
 *   4. WITHOUT truncation: user sends next message; Anthropic API
 *      receives messages with orphan tool_use → returns 400
 *      `invalid_request_error`. (OpenAI provider's sanitizeOrphanToolCalls
 *      saves it; Anthropic has no such safety net.)
 *   5. WITH truncation: orphan ids are stripped before persist. Next
 *      Anthropic call sees only paired tool_use + tool_result and
 *      proceeds normally.
 *
 * This test asserts the WITH-truncation behavior by simulating an
 * Anthropic-style strict validator after re-sending the next message.
 */

function strictAnthropicValidator(messages: ChatMessage[]): void {
  // Mimic Anthropic's invariant: every tool_use id must be answered by
  // a subsequent tool result. Orphan triggers HTTP 400.
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === "assistant" && m.tool_calls) {
      for (const tc of m.tool_calls) {
        if (!messagesContainToolResult(messages, tc.id)) {
          const err = new Error(
            `400 invalid_request_error: tool_use id ${tc.id} has no matching tool_result`
          );
          (err as Error & { status: number }).status = 400;
          throw err;
        }
      }
    }
  }
}

const twoToolCalls: ChatCompletionResponse = {
  content: null,
  tool_calls: [
    {
      id: "tu_a",
      type: "function",
      function: { name: "rainbond_query_apps", arguments: "{}" },
    },
    {
      id: "tu_b",
      type: "function",
      function: { name: "rainbond_get_component_logs", arguments: "{}" },
    },
  ],
  finish_reason: "tool_calls",
};

describe("Anthropic abort regression (step 1+3 merged)", () => {
  it("aborting between tool_a and tool_b leaves an orphan; truncation strips it before next turn", async () => {
    const state = createRunExecutionState({
      runId: "r1",
      sessionId: "s1",
      tenantId: "t1",
      initialMessage: "look",
    });
    let dispatchedCount = 0;
    let abortedFlag = false;
    const err = await advanceRunLoop({
      state,
      chat: async () => twoToolCalls,
      checkAborted: () => abortedFlag,
      handleToolCall: async () => {
        dispatchedCount += 1;
        if (dispatchedCount === 1) {
          // First tool succeeded; user clicks Stop before second.
          abortedFlag = true;
          return {
            type: "tool_output",
            content: '{"items":[]}',
            toolName: "rainbond_query_apps",
          };
        }
        // Should not reach here because checkpoint C aborts first.
        return { type: "continue" };
      },
    }).catch((e) => e);

    expect(err).toBeInstanceOf(AbortError);
    expect((err as AbortError).reason).toBe("before_tool");

    // state.messages now reflects the run-loop's snapshot up to the abort:
    //   user -> assistant(tool_calls a, b) -> tool(a) -> [aborted before b]
    // tool_b has NO matching tool_result, so it's an orphan.
    const before = state.messages;
    // Sanity: the unprocessed messages WOULD fail the Anthropic validator.
    expect(() => strictAnthropicValidator(before)).toThrow(/invalid_request_error/);

    // The truncation protocol (executor's catch path) sanitizes orphans.
    const truncated = truncateOnAbort(before, "before_tool");
    // After truncation, the trailing assistant has tu_a only (orphan tu_b stripped).
    const trailing = truncated[truncated.length - 1];
    if (trailing.role === "assistant" && trailing.tool_calls) {
      expect(trailing.tool_calls.map((t) => t.id)).toEqual(["tu_a"]);
    } else {
      // Or the last is the tool message for tu_a — also acceptable
      // because we kept paired tool_calls and the tool result follows.
      // Find trailing assistant earlier:
      const assistant = truncated.find(
        (m) => m.role === "assistant" && m.tool_calls
      );
      expect(assistant?.tool_calls?.map((t) => t.id)).toEqual(["tu_a"]);
    }

    // The Anthropic-style validator now passes — no orphans remain.
    expect(() => strictAnthropicValidator(truncated)).not.toThrow();
  });

  it("simulates next user message: without truncation Anthropic 400s; with truncation it proceeds", () => {
    // Simulate "raw" priorTurnMessages produced by an abort that did
    // NOT run truncation (the bug condition before this fix shipped).
    const buggy: ChatMessage[] = [
      { role: "user", content: "look" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "tu_orphan",
            type: "function",
            function: { name: "x", arguments: "{}" },
          },
        ],
      },
      { role: "user", content: "next message" },
    ];
    expect(() => strictAnthropicValidator(buggy)).toThrow(/tu_orphan/);

    const fixed = truncateOnAbort(
      buggy.slice(0, 2), // truncation runs against state-at-abort, not after user reply
      "after_llm"
    );
    // The empty-content assistant with all-orphan tool_calls is dropped.
    expect(fixed).toHaveLength(1);
    expect(fixed[0].role).toBe("user");

    // Append the next-turn user message and validate.
    const nextTurn: ChatMessage[] = [
      ...fixed,
      { role: "user", content: "next message" },
    ];
    expect(() => strictAnthropicValidator(nextTurn)).not.toThrow();
  });
});
