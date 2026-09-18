// @vitest-environment node
import { describe, expect, it } from "vitest";
import { deriveSessionTitle } from "../../../src/server/services/session-title";
import {
  createSessionRecord,
  type SessionRecord,
} from "../../../src/server/stores/session-store";
import type { ChatMessage } from "../../../src/llm/types";

function makeSession(messages: ChatMessage[]): SessionRecord {
  return createSessionRecord({
    sessionId: "s",
    tenantId: "t",
    userId: "u",
    sourceSystem: "ops",
    priorTurnMessages: messages,
  });
}

describe("deriveSessionTitle", () => {
  it("returns the first user message as-is when under 30 chars", () => {
    const session = makeSession([
      { role: "user", content: "hello world" },
    ]);
    expect(deriveSessionTitle(session)).toBe("hello world");
  });

  it("truncates a 32-char input to 30 chars + ellipsis", () => {
    const text = "a".repeat(32);
    const session = makeSession([{ role: "user", content: text }]);
    expect(deriveSessionTitle(session)).toBe("a".repeat(30) + "…");
  });

  it("returns 新会话 when there is no user message", () => {
    expect(deriveSessionTitle(makeSession([]))).toBe("新会话");
    expect(
      deriveSessionTitle(
        makeSession([{ role: "system", content: "hi" }])
      )
    ).toBe("新会话");
  });

  it("skips system messages and picks the first user message", () => {
    const session = makeSession([
      { role: "system", content: "system prompt" },
      { role: "assistant", content: "assistant text" },
      { role: "user", content: "first user question" },
      { role: "user", content: "second user question" },
    ]);
    expect(deriveSessionTitle(session)).toBe("first user question");
  });

  it("normalizes whitespace and trims", () => {
    const session = makeSession([
      { role: "user", content: "   hello    world\n\nhow   are   you?  " },
    ]);
    expect(deriveSessionTitle(session)).toBe("hello world how are you?");
  });
});
