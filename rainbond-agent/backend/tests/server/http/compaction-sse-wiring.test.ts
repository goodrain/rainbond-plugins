// @vitest-environment node
//
// F10 — DefaultCompactionService.publishTrace was not wired in step-5
// commit 3cbfac4. The compactionService still ran and persisted compaction
// state to mysql, but its SSE compaction.started / compaction.completed
// events were silently dropped because the dep was undefined. This test
// asserts the missing wiring: when production buildCompactionService is
// used (i.e. no caller-provided spy), an SSE consumer on a run that
// triggers compaction must receive `compaction.started` through the same
// broker the executor uses.
import { describe, expect, it } from "vitest";
import { createCopilotApiServer } from "../../../src/server";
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
    "x-copilot-tenant-id": "t_compact_sse",
    "x-copilot-user-id": "u_compact_sse",
    "x-copilot-username": "alice",
  };
}

const llmCallLog: {
  type: "compaction" | "chat";
  sawCompactionSummary?: boolean;
}[] = [];

// Stub LLM. Returns a valid single-system-message compaction result when it
// sees the compaction prompt; otherwise returns "hi" so normal chat finishes.
// The compaction path is deliberately slow so the test's SSE subscription has
// time to attach before compaction.completed fires through the broker's live
// listener path. (Replay is unable to deliver sequence-0 trace events because
// `listByRun` filters `sequence <= afterSequence`; only live subscribers
// receive them.)
const stubLlm: ServerChatClient = {
  async chat(messages: any[]) {
    const isCompaction = messages.some(
      (m: any) =>
        typeof m?.content === "string" &&
        m.content.includes("压缩下列对话历史")
    );
    if (isCompaction) {
      llmCallLog.push({ type: "compaction" });
      await new Promise((r) => setTimeout(r, 250));
      return {
        content:
          '[{"role":"system","content":"[RainAgent conversation summary v1]\\nsummary"}]',
        finish_reason: "stop",
        tool_calls: undefined,
      } as any;
    }
    llmCallLog.push({
      type: "chat",
      sawCompactionSummary: messages.some(
        (message: any) =>
          typeof message?.content === "string" &&
          message.content.startsWith("[RainAgent conversation summary v1]")
      ),
    });
    return {
      content: "chat result ".repeat(80),
      finish_reason: "stop",
      tool_calls: undefined,
    } as any;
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

async function readSseUntil(
  baseUrl: string,
  sessionId: string,
  runId: string,
  predicate: (line: string) => boolean,
  timeoutMs: number
): Promise<string[]> {
  const headers = userHeaders();
  delete (headers as any)["content-type"];
  (headers as any).accept = "text/event-stream";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const lines: string[] = [];
  try {
    const res = await fetch(
      `${baseUrl}/api/v1/copilot/sessions/${sessionId}/runs/${runId}/events`,
      { headers, signal: controller.signal }
    );
    if (!res.body) return lines;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      for (const line of parts) {
        lines.push(line);
        if (predicate(line)) {
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
          return lines;
        }
      }
    }
  } catch {
    /* swallow abort */
  } finally {
    clearTimeout(timer);
  }
  return lines;
}

describe("createCopilotApiServer wires compactionService.publishTrace (F10)", () => {
  it("emits compaction.completed SSE before run.status:done on a run that crosses the trigger threshold", async () => {
    const server = createCopilotApiServer({
      env: {
        COPILOT_STORE_MODE: "memory",
        COPILOT_DISABLE_RECOVERY_CRON: "1",
      },
      llmClient: stubLlm,
      actionAdapterFactory: () => stubAction as any,
      workflowToolClientFactory: () => stubMcp as any,
      queryToolClientFactory: () => stubMcp as any,
    } as any);

    await withServer(server, async (baseUrl) => {
      const headers = userHeaders();

      const sessionRes = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(sessionRes.status).toBe(200);
      const sessionId = (
        (await sessionRes.json()) as { data: { session_id: string } }
      ).data.session_id;

      // Round 1: no priorTurnMessages yet, so shouldCompact returns false.
      const r1 = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}/messages`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "首".repeat(190_000) }),
        }
      );
      expect([200, 202]).toContain(r1.status);
      const r1Body = (await r1.json()) as { data: { run_id: string } };
      // Drain run 1's SSE so we know priorTurnMessages has persisted.
      await readSseUntil(
        baseUrl,
        sessionId,
        r1Body.data.run_id,
        (l) => /"status":"(done|error|cancelled)"/.test(l),
        2000
      );
      await new Promise((r) => setTimeout(r, 100));

      // Round 2: priorTurnChars > 1 should now trigger compaction.
      const r2 = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}/messages`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "second" }),
        }
      );
      expect([200, 202]).toContain(r2.status);
      const r2Body = (await r2.json()) as { data: { run_id: string } };
      const runId = r2Body.data.run_id;
      expect(runId).toBeTruthy();

      const lines = await readSseUntil(
        baseUrl,
        sessionId,
        runId,
        (l) => l.includes("compaction.completed"),
        3000
      );

      const sawCompactionCompleted = lines.some((l) =>
        l.includes("compaction.completed")
      );
      expect(sawCompactionCompleted, `expected compaction.completed in SSE; got ${lines.join(' | ').slice(0, 800)}`).toBe(true);

      const r3 = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}/messages`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "third" }),
        }
      );
      expect([200, 202]).toContain(r3.status);
      const r3Body = (await r3.json()) as { data: { run_id: string } };
      await readSseUntil(
        baseUrl,
        sessionId,
        r3Body.data.run_id,
        (line) => /"status":"(done|error|cancelled)"/.test(line),
        3000
      );
      expect(
        llmCallLog.filter((entry) => entry.type === "chat").at(-1)
          ?.sawCompactionSummary
      ).toBe(true);
    });

  }, 10_000);
});
