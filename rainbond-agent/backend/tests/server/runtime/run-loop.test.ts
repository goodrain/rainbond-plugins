// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type {
  ChatCompletionResponse,
  ChatMessage,
} from "../../../src/llm/types";
import { createRunExecutionState } from "../../../src/server/runtime/run-execution-state";
import { advanceRunLoop } from "../../../src/server/runtime/run-loop";

describe("advanceRunLoop", () => {
  it("returns interruption when a tool call requires approval and resumes the same loop later", async () => {
    const state = createRunExecutionState({
      runId: "run_1",
      sessionId: "cs_1",
      tenantId: "t_1",
      initialMessage: "start app then snapshot",
    });

    const interrupted = await advanceRunLoop({
      state,
      llmResponses: [
        {
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "rainbond_operate_app",
                arguments: "{\"action\":\"start\"}",
              },
            },
          ],
          finish_reason: "tool_calls",
        },
      ],
    });

    expect(interrupted.nextStep.type).toBe("interruption");
    expect(interrupted.pendingApprovals[0].toolCallId).toBe("call_1");
    expect(interrupted.messages.at(-1)).toMatchObject({
      role: "assistant",
      tool_calls: [
        expect.objectContaining({
          id: "call_1",
        }),
      ],
    });

    interrupted.nextStep = { type: "run_again" };
    interrupted.status = "running";
    interrupted.pendingApprovals = [];
    interrupted.messages.push({
      role: "tool",
      content: "{\"ok\":true}",
      name: "rainbond_operate_app",
      tool_call_id: "call_1",
    });

    const resumed = await advanceRunLoop({
      state: interrupted,
      llmResponses: [
        {
          content: "done",
          finish_reason: "stop",
        },
      ],
    });

    expect(resumed.nextStep.type).toBe("final_output");
    expect(resumed.finalOutput).toBe("done");
  });

  it("persists an empty-string content when the model returns null content with no tool_calls", async () => {
    const state = createRunExecutionState({
      runId: "run_empty_assistant",
      sessionId: "cs_empty_assistant",
      tenantId: "t_1",
      initialMessage: "hi",
    });

    const result = await advanceRunLoop({
      state,
      llmResponses: [
        {
          content: null,
          reasoning_content: "thinking but no visible output",
          finish_reason: "stop",
        },
      ],
    });

    expect(result.nextStep.type).toBe("final_output");
    const persisted = result.messages.at(-1) as ChatMessage;
    expect(persisted.role).toBe("assistant");
    expect(persisted.content).toBe("");
    expect(persisted.tool_calls).toBeUndefined();
  });

  it("sanitizes legacy priorTurnMessages with null-content assistant entries before sending to the LLM", async () => {
    const state = createRunExecutionState({
      runId: "run_sanitize",
      sessionId: "cs_sanitize",
      tenantId: "t_1",
      initialMessage: "follow-up",
    });
    state.messages.unshift(
      { role: "user", content: "通过镜像部署" },
      // Legacy bad data — would 400 the upstream provider as-is.
      { role: "assistant", content: null }
    );

    const chat = vi.fn(
      async (messages: ChatMessage[]): Promise<ChatCompletionResponse> => {
        const legacy = messages.find(
          (msg) => msg.role === "assistant" && !msg.tool_calls
        );
        expect(legacy?.content).toBe("");
        return { content: "ok", finish_reason: "stop" };
      }
    );

    const result = await advanceRunLoop({ state, chat });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.finalOutput).toBe("ok");
    const original = state.messages.find(
      (msg) => msg.role === "assistant" && !msg.tool_calls && msg.content === null
    );
    expect(original).toBeDefined();
  });

  it("removes orphan tool calls before healing null assistant content", async () => {
    const state = createRunExecutionState({
      runId: "run_orphan_tool_call",
      sessionId: "cs_orphan_tool_call",
      tenantId: "t_1",
      initialMessage: "retry after failed approval resume",
    });
    state.messages.unshift(
      { role: "user", content: "remove the label" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_failed_resume",
            type: "function",
            function: {
              name: "kubernetes_remove_label",
              arguments: '{"name":"demo"}',
            },
          },
        ],
      }
    );

    const chat = vi.fn(
      async (messages: ChatMessage[]): Promise<ChatCompletionResponse> => {
        const invalidAssistant = messages.find(
          (message) =>
            message.role === "assistant" &&
            typeof message.content !== "string" &&
            !message.tool_calls
        );
        expect(invalidAssistant).toBeUndefined();
        expect(
          messages.some((message) =>
            message.tool_calls?.some(
              (toolCall) => toolCall.id === "call_failed_resume"
            )
          )
        ).toBe(false);
        return { content: "recovered", finish_reason: "stop" };
      }
    );

    const result = await advanceRunLoop({ state, chat });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.finalOutput).toBe("recovered");
  });

  it("drops truncated tool_calls on finish_reason=length instead of dispatching them", async () => {
    const state = createRunExecutionState({
      runId: "run_length_truncated",
      sessionId: "cs_length",
      tenantId: "t_1",
      initialMessage: "部署 chatwoot",
    });

    const handleToolCall = vi.fn();
    const result = await advanceRunLoop({
      state,
      handleToolCall,
      llmResponses: [
        {
          content: "我先创建 Rails 组件",
          tool_calls: [
            {
              id: "call_truncated",
              type: "function",
              function: {
                name: "rainbond_create_component_from_source",
                // max_tokens 截断产物：JSON 写到一半被掐断
                arguments: '{"git_url":"https://github.com/chat',
              },
            },
          ],
          finish_reason: "length",
        },
        { content: "重新发起，已完成", finish_reason: "stop" },
      ],
    });

    // 截断的 tool call 绝不能被派发执行
    expect(handleToolCall).not.toHaveBeenCalled();
    expect(result.status).toBe("completed");
    expect(result.finalOutput).toBe("重新发起，已完成");

    // 助手文字保留但 tool_calls 被剥离，且追加了截断说明
    const assistant = state.messages.find(
      (msg) => msg.role === "assistant" && msg.content === "我先创建 Rails 组件"
    );
    expect(assistant).toBeDefined();
    expect(assistant?.tool_calls).toBeUndefined();
    const notice = state.messages.find(
      (msg) =>
        msg.role === "system" &&
        typeof msg.content === "string" &&
        msg.content.includes("超出了输出长度上限")
    );
    expect(notice).toBeDefined();
  });

  it("returns malformed tool arguments to the model without failing the run", async () => {
    const state = createRunExecutionState({
      runId: "run_invalid_arguments",
      sessionId: "cs_invalid_arguments",
      tenantId: "t_1",
      initialMessage: "检查集群并修复",
    });
    const handleToolCall = vi.fn();

    const result = await advanceRunLoop({
      state,
      handleToolCall,
      llmResponses: [
        {
          content: null,
          tool_calls: [
            {
              id: "call_invalid",
              type: "function",
              function: {
                name: "rainbond_kube_patch_resource",
                arguments: '{"namespace":"rbd-system"}{"namespace":"rbd-system"}',
              },
            },
          ],
          finish_reason: "tool_calls",
        },
        { content: "参数已纠正，继续执行", finish_reason: "stop" },
      ],
    });

    expect(handleToolCall).not.toHaveBeenCalled();
    expect(result.status).toBe("completed");
    expect(result.finalOutput).toBe("参数已纠正，继续执行");
    expect(state.messages).toContainEqual(
      expect.objectContaining({
        role: "tool",
        tool_call_id: "call_invalid",
        content: expect.stringContaining("invalid_tool_arguments_json"),
      })
    );
  });
});
