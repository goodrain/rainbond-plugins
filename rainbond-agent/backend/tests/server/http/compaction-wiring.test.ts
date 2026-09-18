// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCopilotApiServer } from "../../../src/server";
import type { CompactionService } from "../../../src/server/runtime/compaction";
import type { ServerChatClient } from "../../../src/server/runtime/server-llm-executor";

async function withServer(
  server: ReturnType<typeof createCopilotApiServer>,
  run: (baseUrl: string) => Promise<void>
) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve test server address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run(baseUrl);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function userHeaders(): Record<string, string> {
  return {
    "content-type": "application/json",
    "x-copilot-tenant-id": "t_compact",
    "x-copilot-user-id": "u_compact",
    "x-copilot-username": "alice",
  };
}

const stubLlm: ServerChatClient = {
  async chat() {
    return { content: "hi", finish_reason: "stop", tool_calls: undefined };
  },
};

const stubAction = {
  async getComponentStatus({ name }: { name: string }) {
    return { name, status: "running", memory: 0 };
  },
  async getComponentLogs({ name }: { name: string }) {
    return { name, logs: [] as string[] };
  },
  async restartComponent({ name }: { name: string }) {
    return { name, status: "ok" };
  },
  async scaleComponentMemory({
    name,
    memory,
    cpu,
  }: {
    name: string;
    memory: number;
    cpu?: number;
  }) {
    return { name, memory, cpu };
  },
};

const stubMcp = {
  async listTools() {
    return [];
  },
  async callTool() {
    throw new Error("stub mcp callTool unused");
  },
};

describe("createCopilotApiServer wires compactionService", () => {
  it("forwards options.compactionService to the controller, so compactIfNeeded fires after LLM", async () => {
    const calls: Array<{ msgCount: number }> = [];
    const spy: CompactionService = {
      compactIfNeeded: async (msgs, _context) => {
        calls.push({ msgCount: msgs.length });
        return {
          status: "skipped",
          reason: "below_trigger",
          messages: msgs,
          didCompact: false,
          rawMessages: msgs,
          metrics: {
            inputChars: 0,
            outputChars: 0,
            inputTokenEstimate: 0,
            outputTokenEstimate: 0,
            shadowedMessageCount: 0,
            retainedMessageCount: msgs.length,
            retainedUserTurns: 0,
            llmCalls: 0,
            durationMs: 0,
          },
        };
      },
    };

    const server = createCopilotApiServer({
      env: {
        COPILOT_STORE_MODE: "memory",
        COPILOT_DISABLE_RECOVERY_CRON: "1",
      },
      llmClient: stubLlm,
      actionAdapterFactory: () => stubAction as any,
      workflowToolClientFactory: () => stubMcp as any,
      queryToolClientFactory: () => stubMcp as any,
      compactionService: spy,
    } as any);

    await withServer(server, async (baseUrl) => {
      const headers = userHeaders();

      const sessionRes = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(sessionRes.status).toBe(200);
      const sessionPayload = (await sessionRes.json()) as {
        data: { session_id: string };
      };
      const sessionId = sessionPayload.data.session_id;

      const msgRes = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}/messages`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "hello" }),
        }
      );
      expect([200, 202]).toContain(msgRes.status);

      // Allow the controller's post-turn compaction call to run.
      await new Promise((r) => setTimeout(r, 200));

      expect(calls.length).toBeGreaterThanOrEqual(1);
    });
  });
});
