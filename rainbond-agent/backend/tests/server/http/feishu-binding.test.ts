// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createCopilotApiServer } from "../../../src/server/index.js";
import { createServerConfig } from "../../../src/server/config/server-config.js";
import { BindingService } from "../../../src/server/channels/feishu/binding-service.js";
import { createInMemoryFeishuStore } from "../../../src/server/stores/feishu-store.js";

const secret = "http-test-app-secret-never-return";
const enabledEnv = {
  COPILOT_STORE_MODE: "memory",
  COPILOT_DISABLE_RECOVERY_CRON: "1",
  COPILOT_DISABLE_SCHEDULED_TASK_CRON: "1",
  TELEMETRY_ENABLED: "false",
  FEISHU_ENABLED: "true",
  FEISHU_APP_ID: "cli_http_test",
  FEISHU_APP_SECRET: secret,
};

async function withServer(
  server: ReturnType<typeof createCopilotApiServer>,
  run: (baseUrl: string) => Promise<void>
) {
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

function canonicalResolver(
  admin = true,
  teamName: string | undefined = "team-1"
) {
  return {
    async resolveUserJwtSubject() {
      return {
        authMode: "user_jwt" as const,
        userId: "user-1",
        username: "alice",
        enterpriseId: "enterprise-1",
        tenantId: teamName || "",
        teamName,
        sourceSystem: "rainbond-ui",
        roles: admin ? ["enterprise_admin"] : [],
      };
    },
  };
}

const jwtHeaders = {
  authorization: "GRJWT user-token",
  cookie: "token=user-token; sessionid=session",
  "content-type": "application/json",
};

describe("HTTP Feishu binding API", () => {
  it("supports enterprise-scoped binding APIs without a team header", async () => {
    const server = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(true, undefined),
    });
    await withServer(server, async (baseUrl) => {
      const status = await fetch(`${baseUrl}/api/v1/integrations/feishu/status`, {
        headers: jwtHeaders,
      });
      expect(status.status).toBe(200);

      const bindings = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/bindings`,
        { headers: jwtHeaders }
      );
      expect(bindings.status).toBe(200);

      const code = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
        { method: "POST", headers: jwtHeaders, body: "{}" }
      );
      expect(code.status).toBe(201);
      expect(await code.json()).toMatchObject({
        data: {
          enterprise_id: "enterprise-1",
          region_name: null,
        },
      });
    });
  });

  it("creates codes only for a canonical enterprise administrator", async () => {
    const server = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(),
    });
    await withServer(server, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
        { method: "POST", headers: jwtHeaders, body: "{}" }
      );
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        data: {
          code: expect.stringMatching(/^RB-[A-Z2-9]{4}-[A-Z2-9]{4}$/),
          expires_at: expect.any(String),
          enterprise_id: "enterprise-1",
        },
      });
    });
  });

  it("rejects forged role headers and canonical non-admin users", async () => {
    const forged = createCopilotApiServer({ env: enabledEnv });
    await withServer(forged, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-copilot-user-id": "forged-user",
            "x-copilot-username": "forged-admin",
            "x-copilot-roles": "enterprise_admin",
          },
          body: "{}",
        }
      );
      expect(response.status).toBe(403);
    });

    const nonAdmin = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(false),
    });
    await withServer(nonAdmin, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/status`,
        { headers: jwtHeaders }
      );
      expect(response.status).toBe(403);
    });
  });

  it("uses a strict empty request body and rate limits the fourth code", async () => {
    const server = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(),
    });
    await withServer(server, async (baseUrl) => {
      const invalid = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
        {
          method: "POST",
          headers: jwtHeaders,
          body: JSON.stringify({ roles: ["enterprise_admin"] }),
        }
      );
      expect(invalid.status).toBe(400);

      for (let index = 0; index < 3; index += 1) {
        const response = await fetch(
          `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
          { method: "POST", headers: jwtHeaders, body: "{}" }
        );
        expect(response.status).toBe(201);
      }
      const limited = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/binding-codes`,
        { method: "POST", headers: jwtHeaders, body: "{}" }
      );
      expect(limited.status).toBe(429);
    });
  });

  it("lists bindings, unbinds idempotently, and never exposes configuration secrets", async () => {
    const server = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(),
    });
    await withServer(server, async (baseUrl) => {
      const status = await fetch(`${baseUrl}/api/v1/integrations/feishu/status`, {
        headers: jwtHeaders,
      });
      expect(status.status).toBe(200);
      const statusText = await status.text();
      expect(statusText).not.toContain(secret);
      expect(JSON.parse(statusText)).toEqual({
        data: {
          enabled: true,
          configured: true,
          bound: false,
          notification_ready: false,
          notification_reason: "feishu_binding_missing",
          handoff_ready: false,
          handoff_reason: "feishu_binding_missing",
        },
      });

      const bindings = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/bindings`,
        { headers: jwtHeaders }
      );
      expect(bindings.status).toBe(200);
      expect(await bindings.json()).toEqual({
        data: {
          current_account: {
            user_id: "user-1",
            username: "alice",
            role: "enterprise_admin",
            binding: null,
          },
          items: [],
        },
      });

      for (let index = 0; index < 2; index += 1) {
        const deleted = await fetch(
          `${baseUrl}/api/v1/integrations/feishu/bindings/missing-binding`,
          { method: "DELETE", headers: jwtHeaders }
        );
        expect(deleted.status).toBe(404);
      }
    });
  });

  it("keeps enterprise bindings stable while the current account follows the authenticated administrator", async () => {
    const bindingService = new BindingService({
      store: createInMemoryFeishuStore(),
      config: createServerConfig(enabledEnv).feishu,
    });
    const aliceServer = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(),
      feishuBindingService: bindingService,
    });
    const bobServer = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: {
        async resolveUserJwtSubject() {
          return {
            authMode: "user_jwt" as const,
            userId: "user-2",
            username: "bob",
            enterpriseId: "enterprise-1",
            tenantId: "team-1",
            teamName: "team-1",
            sourceSystem: "rainbond-ui",
            roles: ["enterprise_admin"],
          };
        },
      },
      feishuBindingService: bindingService,
    });

    const invitation = await bindingService.createBindingCode({
      authMode: "user_jwt",
      userId: "user-1",
      username: "alice",
      enterpriseId: "enterprise-1",
      tenantId: "team-1",
      teamName: "team-1",
      sourceSystem: "rainbond-ui",
      roles: ["enterprise_admin"],
    });
    const binding = await bindingService.consumeBindingCode({
      code: invitation.code,
      tenantKey: "tenant-key-sensitive",
      openId: "ou_1234567890",
    });
    type BindingOverviewResponse = {
      data: {
        current_account: {
          user_id: string;
          username: string;
          role: "enterprise_admin";
          binding: typeof binding | null;
        };
        items: Array<typeof binding>;
      };
    };

    let aliceOverview: BindingOverviewResponse | undefined;
    await withServer(aliceServer, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/bindings`,
        { headers: jwtHeaders }
      );
      expect(response.status).toBe(200);
      aliceOverview = await response.json();
    });

    let bobOverview: BindingOverviewResponse | undefined;
    await withServer(bobServer, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/bindings`,
        { headers: jwtHeaders }
      );
      expect(response.status).toBe(200);
      bobOverview = await response.json();
    });

    expect(aliceOverview).toEqual({
      data: {
        current_account: {
          user_id: "user-1",
          username: "alice",
          role: "enterprise_admin",
          binding,
        },
        items: [binding],
      },
    });
    expect(bobOverview).toEqual({
      data: {
        current_account: {
          user_id: "user-2",
          username: "bob",
          role: "enterprise_admin",
          binding: null,
        },
        items: [binding],
      },
    });
    expect(aliceOverview?.data.items).toEqual(bobOverview?.data.items);
    expect(binding.open_id_masked).toBe("ou_1******890");
    expect(JSON.stringify(binding)).not.toContain("tenant-key-sensitive");
  });

  it("reports disabled state safely", async () => {
    const server = createCopilotApiServer({
      env: {
        ...enabledEnv,
        FEISHU_ENABLED: "false",
        FEISHU_APP_ID: undefined,
        FEISHU_APP_SECRET: undefined,
      },
      authSubjectResolver: canonicalResolver(),
    });
    await withServer(server, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/status`,
        { headers: jwtHeaders }
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: {
          enabled: false,
          configured: false,
          bound: false,
          notification_ready: false,
          notification_reason: "feishu_disabled",
          handoff_ready: false,
          handoff_reason: "feishu_disabled",
        },
      });
    });
  });

  it("does not expose unexpected persistence or SDK errors", async () => {
    const unexpectedSecret = "database-password-in-driver-message";
    const server = createCopilotApiServer({
      env: enabledEnv,
      authSubjectResolver: canonicalResolver(),
      feishuBindingService: {
        async getStatus() {
          throw new Error(unexpectedSecret);
        },
      } as any,
    });
    await withServer(server, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/integrations/feishu/status`,
        { headers: jwtHeaders }
      );
      expect(response.status).toBe(500);
      const body = await response.text();
      expect(body).not.toContain(unexpectedSecret);
      expect(JSON.parse(body)).toEqual({
        error: {
          code: "internal_error",
          message: "Feishu integration request failed",
        },
      });
    });
  });
});
