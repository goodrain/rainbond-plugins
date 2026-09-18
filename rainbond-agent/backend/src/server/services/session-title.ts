import type { SessionRecord } from "../stores/session-store.js";

const MAX = 30;

export function deriveSessionTitle(session: SessionRecord): string {
  const messages = session.priorTurnMessages ?? [];
  const first = messages.find(
    (m) => m.role === "user" && typeof m.content === "string" && m.content.trim()
  );
  if (!first) return "新会话";
  const text = String(first.content).trim().replace(/\s+/g, " ");
  return text.length > MAX ? text.slice(0, MAX) + "…" : text;
}
