export interface ScriptedLoopResponse {
  content?: string | null;
  tool_calls?: Array<{
    id?: string;
    type?: "function";
    function: { name: string; arguments: string };
  }>;
}

/**
 * Build a fake loop LLM client that replays scripted responses in order.
 * If the loop overruns the script, the LAST response is replayed so tests
 * fail with a clear assertion miss rather than a TypeError on undefined.
 */
export function makeScriptedLoopLLMClient(responses: ScriptedLoopResponse[]) {
  if (responses.length === 0) {
    throw new Error("makeScriptedLoopLLMClient: at least one scripted response required");
  }
  let index = 0;
  return {
    chat: async () => {
      const r = responses[index++] ?? responses[responses.length - 1];
      return {
        content: r.content ?? null,
        tool_calls: r.tool_calls,
        finish_reason: "stop",
      };
    },
  };
}
