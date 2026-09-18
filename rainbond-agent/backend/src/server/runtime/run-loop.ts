import type {
  ChatCompletionResponse,
  ChatMessage,
  ToolDefinition,
} from "../../llm/types.js";
import { AbortError } from "./abort-error.js";
import { stripOrphanToolCalls } from "./truncate-on-abort.js";
import type {
  PendingRunApproval,
  RunExecutionState,
} from "./run-execution-state.js";

export interface RunLoopToolOutput {
  type: "tool_output";
  content: string;
  toolName?: string;
}

export interface RunLoopInterruption {
  type: "interruption";
  pendingApproval: PendingRunApproval;
}

export interface RunLoopContinue {
  type: "continue";
}

export type RunLoopToolCallResult =
  | RunLoopToolOutput
  | RunLoopInterruption
  | RunLoopContinue;

export interface AdvanceRunLoopParams {
  state: RunExecutionState;
  tools?: ToolDefinition[];
  chat?: (
    messages: ChatMessage[],
    tools?: ToolDefinition[]
  ) => Promise<ChatCompletionResponse>;
  llmResponses?: ChatCompletionResponse[];
  maxIterations?: number;
  maxIterationsFinalOutput?: string;
  handleToolCall?: (params: {
    state: RunExecutionState;
    iteration: number;
    response: ChatCompletionResponse;
    toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>;
    toolIndex: number;
    toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
  }) => Promise<RunLoopToolCallResult>;
  /**
   * P0-3 step 1: invoked at three checkpoints per design §5.3:
   *   A — top of while, before chat()
   *   B — after chat() returned, before tool dispatch
   *   C — top of for-loop over tool_calls
   * Returns true → throw AbortError to bubble cancellation up to the executor.
   */
  checkAborted?: () => Promise<boolean> | boolean;
}

function cloneToolCalls(
  toolCalls?: NonNullable<ChatCompletionResponse["tool_calls"]>
): NonNullable<ChatCompletionResponse["tool_calls"]> | undefined {
  return toolCalls?.map((toolCall) => ({
    ...toolCall,
    function: {
      ...toolCall.function,
    },
  }));
}

function createQueuedChat(
  responses: ChatCompletionResponse[]
): (
  messages: ChatMessage[],
  tools?: ToolDefinition[]
) => Promise<ChatCompletionResponse> {
  let index = 0;

  return async () => {
    const response = responses[index];

    if (!response) {
      throw new Error("No queued LLM response available for run loop");
    }

    index += 1;
    return {
      ...response,
      tool_calls: cloneToolCalls(response.tool_calls),
    };
  };
}

function appendAssistantMessage(
  state: RunExecutionState,
  response: ChatCompletionResponse
): void {
  const hasToolCalls = !!response.tool_calls && response.tool_calls.length > 0;
  const rawContent =
    typeof response.content === "string" ? response.content : null;
  // OpenAI-compatible APIs reject assistant messages where both `content`
  // and `tool_calls` are unset. When the model returns content:null + no
  // tool_calls (e.g. reasoning-only output, finish_reason=length during
  // reasoning), persist content as "" so the message survives the next
  // turn's API validation. Messages with tool_calls keep null content
  // because that combination is valid per spec.
  const content = hasToolCalls ? rawContent : rawContent ?? "";
  state.messages.push({
    role: "assistant",
    content,
    reasoning_content: response.reasoning_content ?? null,
    ...(hasToolCalls ? { tool_calls: response.tool_calls } : {}),
  });
}

function hasInvalidToolArguments(
  toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>
): boolean {
  return toolCalls.some((toolCall) => {
    try {
      const parsed = JSON.parse(toolCall.function.arguments || "{}");
      return parsed === null || typeof parsed !== "object" || Array.isArray(parsed);
    } catch {
      return true;
    }
  });
}

function appendInvalidToolArgumentResults(
  state: RunExecutionState,
  toolCalls: NonNullable<ChatCompletionResponse["tool_calls"]>
): void {
  for (const toolCall of toolCalls) {
    state.messages.push({
      role: "tool",
      name: toolCall.function.name,
      tool_call_id: toolCall.id,
      content: JSON.stringify({
        isError: true,
        error: {
          code: "invalid_tool_arguments_json",
          message: "工具调用参数不是有效的 JSON 对象，本组工具均未执行。",
        },
        instruction: "请修正参数格式后重新发起工具调用。",
      }),
    });
    if (!state.completedToolCallIds.includes(toolCall.id)) {
      state.completedToolCallIds.push(toolCall.id);
    }
  }
}

function cloneMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({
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
  }));
}

// Heals historical priorTurnMessages that were persisted before the
// appendAssistantMessage fix: any assistant message with null content and
// no tool_calls would otherwise trip the upstream provider's
// "content or tool_calls must be set" check.
function sanitizeAssistantMessagesForLlm(
  messages: ChatMessage[]
): ChatMessage[] {
  return stripOrphanToolCalls(messages).map((message) => {
    if (message.role !== "assistant") return message;
    const hasToolCalls = !!message.tool_calls && message.tool_calls.length > 0;
    if (hasToolCalls) return message;
    if (typeof message.content === "string") return message;
    return { ...message, content: "" };
  });
}

function markFailed(
  state: RunExecutionState,
  error: unknown
): RunExecutionState {
  state.nextStep = { type: "failed" };
  state.status = "failed";
  state.finalOutput =
    error instanceof Error ? error.message : "Run loop failed unexpectedly";
  return state;
}

async function shouldAbort(
  fn: AdvanceRunLoopParams["checkAborted"]
): Promise<boolean> {
  if (!fn) return false;
  return Promise.resolve(fn()).then((value) => value === true);
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof AbortError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError") return true;
  // undici wraps abort with this message body in some versions.
  return /aborted|operation was aborted/i.test(err.message);
}

async function defaultHandleToolCall(params: {
  toolCall: NonNullable<ChatCompletionResponse["tool_calls"]>[number];
}): Promise<RunLoopToolCallResult> {
  return {
    type: "interruption",
    pendingApproval: {
      toolName: params.toolCall.function.name,
      toolCallId: params.toolCall.id,
      risk: "high",
      arguments: JSON.parse(params.toolCall.function.arguments || "{}"),
    },
  };
}

export async function advanceRunLoop(
  params: AdvanceRunLoopParams
): Promise<RunExecutionState> {
  const chat = params.chat ?? createQueuedChat(params.llmResponses ?? []);
  const handleToolCall = params.handleToolCall ?? defaultHandleToolCall;
  const maxIterations = params.maxIterations ?? 8;
  const state = params.state;

  state.nextStep = { type: "run_again" };
  state.pendingApprovals = [];
  state.finalOutput = null;
  state.status = "running";

  while (state.iteration < maxIterations) {
    state.iteration += 1;

    // ★ Checkpoint A: before LLM call (covers user-just-sent-and-aborted).
    if (await shouldAbort(params.checkAborted)) {
      throw new AbortError("before_llm");
    }

    let response: ChatCompletionResponse;
    try {
      response = await chat(
        sanitizeAssistantMessagesForLlm(cloneMessages(state.messages)),
        params.tools
      );
    } catch (error) {
      // If the LLM fetch itself was aborted by signal, surface a real
      // AbortError to the executor's catch path so it runs the
      // truncation protocol instead of marking the run failed.
      if (isAbortLikeError(error)) {
        // Race: signal could have fired during chat without the registry
        // flag being set yet. checkAborted will see the persisted flag
        // (or local controller already aborted) and return true.
        const aborted = await shouldAbort(params.checkAborted);
        if (aborted) throw new AbortError("during_stream");
      }
      return markFailed(state, error);
    }

    // ★ Checkpoint B: after LLM, before any tool dispatch.
    if (await shouldAbort(params.checkAborted)) {
      throw new AbortError("after_llm");
    }

    const toolCalls = response.tool_calls ?? [];

    // finish_reason=length with tool_calls means the completion hit the
    // max_tokens ceiling mid tool-call: the arguments JSON is truncated and
    // would explode in JSON.parse downstream ("Unexpected end of JSON
    // input"), killing the whole run. Drop the unusable tool_calls, keep any
    // assistant prose, tell the model what happened, and let the next
    // iteration retry with a tighter output.
    if (response.finish_reason === "length" && toolCalls.length > 0) {
      appendAssistantMessage(state, { ...response, tool_calls: undefined });
      state.messages.push({
        role: "system",
        content:
          "你上一条回复超出了输出长度上限，其中的工具调用参数被截断、未被执行。" +
          "请压缩输出：减少解释性文字，每次只发起少量工具调用，然后重新发起刚才被截断的操作。",
      });
      continue;
    }

    if (toolCalls.length === 0) {
      appendAssistantMessage(state, response);
      state.nextStep = { type: "final_output" };
      state.finalOutput =
        typeof response.content === "string" ? response.content : null;
      state.status = "completed";
      return state;
    }

    if (hasInvalidToolArguments(toolCalls)) {
      appendAssistantMessage(state, response);
      appendInvalidToolArgumentResults(state, toolCalls);
      continue;
    }

    appendAssistantMessage(state, response);

    for (let toolIndex = 0; toolIndex < toolCalls.length; toolIndex += 1) {
      // ★ Checkpoint C: before each tool dispatch.
      if (await shouldAbort(params.checkAborted)) {
        throw new AbortError("before_tool");
      }

      const toolCall = toolCalls[toolIndex];

      let result: RunLoopToolCallResult;
      try {
        result = await handleToolCall({
          state,
          iteration: state.iteration,
          response,
          toolCalls,
          toolIndex,
          toolCall,
        });
      } catch (error) {
        // Surface tool-side aborts as AbortError("during_tool"); MCP
        // fetch translates external signal to AbortError name.
        if (isAbortLikeError(error)) {
          const aborted = await shouldAbort(params.checkAborted);
          if (aborted) throw new AbortError("during_tool");
        }
        return markFailed(state, error);
      }

      if (result.type === "continue") {
        continue;
      }

      if (result.type === "interruption") {
        state.pendingApprovals = [result.pendingApproval];
        state.nextStep = { type: "interruption" };
        state.status = "waiting_approval";
        return state;
      }

      state.messages.push({
        role: "tool",
        content: result.content,
        name: result.toolName ?? toolCall.function.name,
        tool_call_id: toolCall.id,
      });

      if (!state.completedToolCallIds.includes(toolCall.id)) {
        state.completedToolCallIds.push(toolCall.id);
      }
    }
  }

  state.nextStep = { type: "final_output" };
  state.finalOutput = params.maxIterationsFinalOutput ?? state.finalOutput;
  state.status = "completed";
  return state;
}
