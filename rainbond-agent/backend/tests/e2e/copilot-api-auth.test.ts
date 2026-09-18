// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createCopilotApiServer } from "../../src/server";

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

describe("copilot api auth transport", () => {
  it("attempts JWT resolution for authorization-only requests instead of rejecting the transport shape", async () => {
    // New consoles (>= 509975e9b) may deliver the user JWT without a cookie,
    // so a missing cookie is no longer a transport error — the request goes
    // to the auth subject resolver and fails only if the console rejects the
    // credentials (here: no console is reachable, so resolution fails).
    const server = createCopilotApiServer({
      env: {
        COPILOT_STORE_MODE: "memory",
      },
    });

    await withServer(server, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/copilot/sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "GRJWT token",
          "x-team-name": "team-a",
          "x-region-name": "region-a",
        },
        body: JSON.stringify({}),
      });

      const payload = await response.json();

      expect(response.status).toBe(401);
      expect(payload).toMatchObject({
        error: {
          code: "unauthorized",
        },
      });
      expect(payload.error.message).not.toContain("required together");
    });
  });
});
