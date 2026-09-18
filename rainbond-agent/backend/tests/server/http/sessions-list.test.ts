// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCopilotApiServer } from "../../../src/server";

async function withServer(
  server: ReturnType<typeof createCopilotApiServer>,
  run: (baseUrl: string) => Promise<void>
) {
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
  } catch (error: any) {
    if (error && error.code === "EPERM") {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return;
    }
    throw error;
  }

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

function userHeaders(userId: string, username: string) {
  return {
    "content-type": "application/json",
    "x-copilot-tenant-id": "t_1",
    "x-copilot-user-id": userId,
    "x-copilot-username": username,
  };
}

async function createSession(baseUrl: string, headers: Record<string, string>) {
  const res = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
  const payload = await res.json();
  return payload.data.session_id as string;
}

describe("HTTP /api/v1/copilot/sessions list + delete", () => {
  it("returns the active session for the requesting user (idempotent createSession)", async () => {
    const server = createCopilotApiServer({
      env: { COPILOT_STORE_MODE: "memory" },
    });
    await withServer(server, async (baseUrl) => {
      const u1 = userHeaders("u_1", "alice");
      // Two POSTs converge on the same session per the
      // single-session-per-(tenant,user) invariant.
      const sid1 = await createSession(baseUrl, u1);
      const sid2 = await createSession(baseUrl, u1);
      expect(sid2).toBe(sid1);

      const res = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "GET",
        headers: u1,
      });
      expect(res.status).toBe(200);
      const payload = await res.json();
      expect(Array.isArray(payload.data)).toBe(true);
      expect(payload.data).toHaveLength(1);
      expect(payload.data[0].session_id).toBe(sid1);
    });
  });

  it("does not leak sessions across users", async () => {
    const server = createCopilotApiServer({
      env: { COPILOT_STORE_MODE: "memory" },
    });
    await withServer(server, async (baseUrl) => {
      const u1 = userHeaders("u_1", "alice");
      const u2 = userHeaders("u_2", "bob");
      await createSession(baseUrl, u1);
      await createSession(baseUrl, u1);

      const res = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "GET",
        headers: u2,
      });
      expect(res.status).toBe(200);
      const payload = await res.json();
      expect(payload.data).toEqual([]);
    });
  });

  it("ignores client-controlled session scope fields", async () => {
    const server = createCopilotApiServer({
      env: { COPILOT_STORE_MODE: "memory" },
    });
    await withServer(server, async (baseUrl) => {
      const headers = userHeaders("u_1", "alice");
      const malicious = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          channel: "feishu",
          conversation_key: "app:tenant:chat-http",
        }),
      });
      expect(malicious.status).toBe(200);
      const first = await malicious.json();

      const secondId = await createSession(baseUrl, headers);
      expect(secondId).toBe(first.data.session_id);
    });
  });

  it("DELETE by owner returns 202 with { ack, cleared_at } (P0-3 step 2)", async () => {
    const server = createCopilotApiServer({
      env: {
        COPILOT_STORE_MODE: "memory",
        COPILOT_DISABLE_RECOVERY_CRON: "1",
      },
    });
    await withServer(server, async (baseUrl) => {
      const u1 = userHeaders("u_1", "alice");
      const sessionId = await createSession(baseUrl, u1);

      const res = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}`,
        { method: "DELETE", headers: u1 }
      );
      expect(res.status).toBe(202);
      const payload = await res.json();
      expect(payload.ack).toBe(true);
      expect(typeof payload.cleared_at).toBe("string");
    });
  });

  it("DELETE by a different user returns 404 not_found", async () => {
    const server = createCopilotApiServer({
      env: { COPILOT_STORE_MODE: "memory" },
    });
    await withServer(server, async (baseUrl) => {
      const u1 = userHeaders("u_1", "alice");
      const u2 = userHeaders("u_2", "bob");
      const sessionId = await createSession(baseUrl, u1);

      const res = await fetch(
        `${baseUrl}/api/v1/copilot/sessions/${sessionId}`,
        { method: "DELETE", headers: u2 }
      );
      expect(res.status).toBe(404);
      const payload = await res.json();
      expect(payload.error.code).toBe("not_found");
    });
  });
});
