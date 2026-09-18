#!/usr/bin/env tsx
/**
 * Step-5 smoke server: boots createCopilotApiServer with deterministic
 * stubs (no real DeepSeek/Anthropic, no real Rainbond MCP). Listens on
 * 127.0.0.1:$COPILOT_API_PORT (default 8788).
 *
 * Driven by scripts/smoke-step5.ts via real HTTP.
 *
 * Stub matrix (LLM):
 *   - if last user msg starts with "ECHO_"   → text response
 *   - if last user msg starts with "BIG_N"   → response of N kbytes (compaction)
 *   - if last user msg starts with "SLOW_N"  → sleep N ms (case 4 abort)
 *   - if compaction prompt detected (system msg starts with "你正在压缩")
 *                                           → return valid compaction JSON
 *   - default                                → text "ok"
 */
import "dotenv/config";
import { fileURLToPath } from "node:url";
import { loadServerEnv } from "../src/server/config/load-server-env.js";
import { createServerConfig } from "../src/server/config/server-config.js";
import { createCopilotApiServer } from "../src/server/http.js";
import {
  initializeSkillRegistry,
  resolveDefaultSkillsRoot,
} from "../src/server/skills/skill-registry.js";
import type { ServerChatClient } from "../src/server/runtime/server-llm-executor.js";
import type { ActionAdapter } from "../src/server/runtime/skill-types.js";

const COMPACTION_MARKER = "你正在压缩 RainAgent 的对话历史"; // should be kept in sync with compaction.ts COMPACTION_PROMPT_BASE

const stubLlm: ServerChatClient = {
  async chat(messages, _tools, options) {
    const signal = options?.signal;

    // Detect compaction by system prompt
    const sys = messages.find((m) => m.role === "system");
    const sysContent =
      typeof sys?.content === "string" ? sys.content : "";
    if (sysContent.startsWith(COMPACTION_MARKER)) {
      const summary =
        "[compacted] " +
        "smoke step5 stub compaction summary. ".repeat(20).slice(0, 800);
      const json = JSON.stringify([{ role: "system", content: summary }]);
      return { content: json, finish_reason: "stop", tool_calls: undefined };
    }

    // Detect by last user message content
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const userContent =
      typeof lastUser?.content === "string" ? lastUser.content : "";

    // After tool call, finish with text
    const lastAssistant = [...messages]
      .reverse()
      .find((m) => m.role === "assistant");
    if (
      lastAssistant &&
      Array.isArray((lastAssistant as any).tool_calls) &&
      (lastAssistant as any).tool_calls.length > 0
    ) {
      return {
        content: "tool acknowledged",
        finish_reason: "stop",
        tool_calls: undefined,
      };
    }

    if (userContent.startsWith("BIG_")) {
      const kb = parseInt(userContent.slice(4), 10) || 50;
      const padded = "x".repeat(kb * 1024);
      return { content: padded, finish_reason: "stop", tool_calls: undefined };
    }

    if (userContent.startsWith("SLOW_")) {
      const ms = parseInt(userContent.slice(5), 10) || 5000;
      return new Promise((resolve, reject) => {
        const t = setTimeout(
          () =>
            resolve({
              content: "slow ok",
              finish_reason: "stop",
              tool_calls: undefined,
            }),
          ms
        );
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          const err = new Error("aborted") as Error & { name: string };
          err.name = "AbortError";
          reject(err);
        });
      });
    }

    if (userContent.startsWith("ECHO_")) {
      return {
        content: `echo: ${userContent}`,
        finish_reason: "stop",
        tool_calls: undefined,
      };
    }

    return { content: "ok", finish_reason: "stop", tool_calls: undefined };
  },
};

const stubAdapter: ActionAdapter = {
  async getComponentStatus({ name }) {
    return { name, status: "running", memory: 512 };
  },
  async getComponentLogs({ name }) {
    return { name, logs: [`[${name}] line 1`] };
  },
  async restartComponent({ name }) {
    return { name, status: "restarting" };
  },
  async scaleComponentMemory({ name, memory, cpu }) {
    return { name, memory, cpu };
  },
};

const stubMcp = {
  async listTools() {
    return [];
  },
  async callTool() {
    throw new Error("stub mcp callTool unused in step-5 smoke");
  },
};

async function main() {
  loadServerEnv();
  const skillsRoot = resolveDefaultSkillsRoot();
  await initializeSkillRegistry({ rootDir: skillsRoot });
  const config = createServerConfig();
  const server = createCopilotApiServer({
    config,
    llmClient: stubLlm,
    actionAdapterFactory: () => stubAdapter,
    workflowToolClientFactory: () => stubMcp as any,
    queryToolClientFactory: () => stubMcp as any,
  });
  server.listen(config.port, config.host, () => {
    console.error(
      `[smoke-step5-server] listening on http://${config.host}:${config.port}\n` +
        `  storeMode=${config.storeMode} dataDir=${config.dataDir}`
    );
  });

  const shutdown = (sig: string) => {
    console.error(`[smoke-step5-server] ${sig} received, closing...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error("[smoke-step5-server] fatal:", err);
    process.exit(1);
  });
}
