// @vitest-environment node
import { describe, expect, it } from "vitest";
import { advanceRunLoop } from "../../../src/server/runtime/run-loop";
import { createRunExecutionState } from "../../../src/server/runtime/run-execution-state";
import { AbortError } from "../../../src/server/runtime/abort-error";
import type { ChatCompletionResponse } from "../../../src/llm/types";

function makeState() {
  return createRunExecutionState({
    runId: "r1",
    sessionId: "s1",
    tenantId: "t1",
    initialMessage: "go",
  });
}

const toolCallResponse: ChatCompletionResponse = {
  content: null,
  tool_calls: [
    {
      id: "c1",
      type: "function",
      function: { name: "rainbond_query_apps", arguments: "{}" },
    },
  ],
  finish_reason: "tool_calls",
};

describe("run-loop abort checkpoints", () => {
  it("Checkpoint A: throws AbortError(before_llm) before chat()", async () => {
    let chatCalls = 0;
    let aborted = true;
    await expect(
      advanceRunLoop({
        state: makeState(),
        chat: async () => {
          chatCalls += 1;
          return { content: "hi", finish_reason: "stop" };
        },
        checkAborted: () => aborted,
      })
    ).rejects.toBeInstanceOf(AbortError);
    expect(chatCalls).toBe(0);
  });

  it("Checkpoint B: throws AbortError(after_llm) when aborted between chat and tool dispatch", async () => {
    let phase: "before" | "after" = "before";
    let chatCalls = 0;
    let toolCalls = 0;
    const promise = advanceRunLoop({
      state: makeState(),
      chat: async () => {
        chatCalls += 1;
        phase = "after";
        return toolCallResponse;
      },
      checkAborted: () => phase === "after",
      handleToolCall: async () => {
        toolCalls += 1;
        return { type: "continue" };
      },
    });
    const err = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(AbortError);
    expect((err as AbortError).reason).toBe("after_llm");
    expect(chatCalls).toBe(1);
    expect(toolCalls).toBe(0);
  });

  it("Checkpoint C: throws AbortError(before_tool) when aborted right before tool dispatch", async () => {
    // Two tool_calls: abort just before the second.
    const twoCalls: ChatCompletionResponse = {
      content: null,
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: { name: "n1", arguments: "{}" },
        },
        {
          id: "c2",
          type: "function",
          function: { name: "n2", arguments: "{}" },
        },
      ],
      finish_reason: "tool_calls",
    };
    let dispatched = 0;
    let aborted = false;
    const err = await advanceRunLoop({
      state: makeState(),
      chat: async () => twoCalls,
      checkAborted: () => aborted,
      handleToolCall: async () => {
        dispatched += 1;
        if (dispatched === 1) aborted = true;
        return {
          type: "tool_output",
          content: "ok",
          toolName: "n1",
        };
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AbortError);
    expect((err as AbortError).reason).toBe("before_tool");
    expect(dispatched).toBe(1);
  });

  it("normal completion when checkAborted always returns false", async () => {
    const state = makeState();
    const result = await advanceRunLoop({
      state,
      chat: async () => ({ content: "done", finish_reason: "stop" }),
      checkAborted: () => false,
    });
    expect(result.status).toBe("completed");
    expect(result.finalOutput).toBe("done");
  });
});
