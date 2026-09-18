// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { createCopilotApiServer } from "../../../src/server/index.js";

const env = {
  COPILOT_STORE_MODE: "memory",
  COPILOT_DISABLE_RECOVERY_CRON: "1",
  COPILOT_DISABLE_SCHEDULED_TASK_CRON: "1",
  TELEMETRY_ENABLED: "false",
  COPILOT_CREDENTIAL_ENCRYPTION_KEY: "http-feishu-config-test-key",
};

const headers = {
  authorization: "GRJWT user-token",
  cookie: "token=user-token",
  "content-type": "application/json",
};

function resolver(admin = true) {
  return {
    async resolveUserJwtSubject() {
      return {
        authMode: "user_jwt" as const,
        userId: "user-1",
        username: "alice",
        enterpriseId: "enterprise-1",
        tenantId: "",
        sourceSystem: "rainbond-ui",
        roles: admin ? ["enterprise_admin"] : [],
      };
    },
  };
}

async function withServer(
  admin: boolean,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = createCopilotApiServer({
    env,
    authSubjectResolver: resolver(admin),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("HTTP Feishu runtime config API", () => {
  it("creates and reads a masked database-backed configuration", async () => {
    await withServer(true, async (baseUrl) => {
      const empty = await fetch(`${baseUrl}/api/v1/integrations/feishu/config`, {
        headers,
      });
      expect(await empty.json()).toMatchObject({
        data: {
          enabled: false,
          identity_snapshot_ttl_days: 1,
          config_revision: 0,
          has_app_secret: false,
        },
      });

      const saved = await fetch(`${baseUrl}/api/v1/integrations/feishu/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          enabled: true,
          app_id: "cli_http_config",
          app_secret: "secret-never-return",
          identity_snapshot_ttl_days: 5,
          expected_revision: 0,
        }),
      });
      expect(saved.status).toBe(200);
      const savedText = await saved.text();
      expect(savedText).not.toContain("secret-never-return");
      expect(JSON.parse(savedText)).toMatchObject({
        data: {
          enabled: true,
          app_id: "cli_http_config",
          identity_snapshot_ttl_days: 5,
          has_app_secret: true,
          app_secret_masked: "********",
          config_revision: 1,
        },
      });

      const status = await fetch(`${baseUrl}/api/v1/integrations/feishu/status`, {
        headers,
      });
      expect(await status.json()).toMatchObject({
        data: { enabled: true, configured: true },
      });
    });
  });

  it("rejects stale writes and non-admin access", async () => {
    await withServer(true, async (baseUrl) => {
      const payload = {
        enabled: false,
        app_id: "cli_http_config",
        app_secret: "secret",
        expected_revision: 0,
      };
      expect(
        (
          await fetch(`${baseUrl}/api/v1/integrations/feishu/config`, {
            method: "PUT",
            headers,
            body: JSON.stringify(payload),
          })
        ).status
      ).toBe(200);
      const conflict = await fetch(`${baseUrl}/api/v1/integrations/feishu/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        error: { code: "config_revision_conflict" },
      });
    });

    await withServer(false, async (baseUrl) => {
      const denied = await fetch(`${baseUrl}/api/v1/integrations/feishu/config`, {
        headers,
      });
      expect(denied.status).toBe(403);
    });
  });

  it("tests credentials without persisting or returning the secret", async () => {
    const internal = vi.fn(async () => ({ code: 0, data: {} }));
    const server = createCopilotApiServer({
      env,
      authSubjectResolver: resolver(true),
      feishuSdkFactory: (() => ({
        client: { auth: { tenantAccessToken: { internal } } },
      })) as any,
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/v1/integrations/feishu/config/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            app_id: "cli_test",
            app_secret: "test-secret-never-return",
          }),
        }
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("test-secret-never-return");
      expect(JSON.parse(text)).toEqual({ data: { ok: true } });
      expect(internal).toHaveBeenCalledWith({
        data: { app_id: "cli_test", app_secret: "test-secret-never-return" },
      });
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("persists configuration even when the runtime connection cannot start", async () => {
    const server = createCopilotApiServer({
      env,
      authSubjectResolver: resolver(true),
      enableFeishuClientLifecycle: true,
      feishuSdkFactory: (() => ({
        client: {},
        eventDispatcher: { register: vi.fn() },
        wsClient: {
          start: vi.fn(async () => {
            throw new Error("connection rejected with private details");
          }),
          close: vi.fn(),
          getConnectionStatus: () => ({
            state: "disconnected",
            reconnectAttempts: 0,
          }),
        },
      })) as any,
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    try {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/v1/integrations/feishu/config`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            enabled: true,
            app_id: "cli_runtime_failure",
            app_secret: "secret-never-return",
            expected_revision: 0,
          }),
        }
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { app_id: "cli_runtime_failure", config_revision: 1 },
      });

      const status = await fetch(
        `http://127.0.0.1:${address.port}/api/v1/integrations/feishu/status`,
        { headers }
      );
      expect(await status.json()).toMatchObject({
        data: { connection: { state: "failed" } },
      });
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
