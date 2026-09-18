// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createCopilotApiServer } from "../../../src/server/index.js";

const env = {
  COPILOT_STORE_MODE: "memory",
  COPILOT_DISABLE_RECOVERY_CRON: "1",
  COPILOT_DISABLE_SCHEDULED_TASK_CRON: "1",
  TELEMETRY_ENABLED: "false",
  COPILOT_KUBE_CREDENTIAL_KEY: "test-only-kube-credential-key",
};

const headers = {
  authorization: "GRJWT user-token",
  cookie: "token=user-token; sessionid=session",
  "content-type": "application/json",
};

function resolver(roles = ["enterprise_admin"]) {
  return {
    async resolveUserJwtSubject() {
      return {
        authMode: "user_jwt" as const,
        userId: "user-1",
        username: "alice",
        enterpriseId: "enterprise-1",
        tenantId: "team-1",
        teamName: "team-1",
        sourceSystem: "rainbond-ui",
        roles,
      };
    },
  };
}

async function withServer(
  run: (baseUrl: string) => Promise<void>,
  serverEnv: Record<string, string | undefined> = env,
  authSubjectResolver = resolver()
): Promise<void> {
  const server = createCopilotApiServer({
    env: serverEnv,
    authSubjectResolver,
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

function kubeconfig(contextId: string): string {
  return [
    "apiVersion: v1",
    "kind: Config",
    "clusters:",
    "- name: cluster",
    "  cluster:",
    "    server: https://kubernetes.example",
    "users:",
    "- name: reader",
    "  user:",
    "    token: sensitive-token",
    "contexts:",
    `- name: ${contextId}`,
    "  context:",
    "    cluster: cluster",
    "    user: reader",
  ].join("\n");
}

describe("HTTP Kubernetes credential profile", () => {
  it("reports the non-sensitive encryption status", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/encryption/status`,
        { headers }
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: {
          status: "legacy_ready",
          configured: true,
          key_source: "legacy",
          encrypted_data_exists: false,
        },
      });
    });
  });

  it("allows only enterprise administrators to read encryption status", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/encryption/status`,
        { headers }
      );
      expect(response.status).toBe(403);
    }, env, resolver([]));
  });

  it("returns a stable missing-key error before importing kubeconfig", async () => {
    const envWithoutKey = { ...env };
    delete envWithoutKey.COPILOT_KUBE_CREDENTIAL_KEY;
    await withServer(async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/import`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            kubeconfig: kubeconfig("prod"),
          }),
        }
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: {
          code: "credential_encryption_key_missing",
          message: "Credential encryption key is not configured",
        },
      });
    }, envWithoutKey);
  });

  it("returns a stable recovery error after the persisted key changes", async () => {
    const mutableEnv = { ...env };
    await withServer(async (baseUrl) => {
      const created = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/import`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            kubeconfig: kubeconfig("prod"),
          }),
        }
      );
      expect(created.status).toBe(200);
      const credentialId = (await created.json()).items[0].credential_id;
      mutableEnv.COPILOT_KUBE_CREDENTIAL_KEY = "changed-key";

      const validation = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/${credentialId}/validate`,
        { method: "POST", headers }
      );
      expect(validation.status).toBe(412);
      expect(await validation.json()).toMatchObject({
        error: { code: "credential_key_recovery_required" },
      });
    }, mutableEnv);
  });

  it("accepts only profile values and preserves a readonly bootstrap profile", async () => {
    await withServer(async (baseUrl) => {
      const invalid = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/bootstrap`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            credential_profile: "admin",
            kubeconfig: kubeconfig("prod:readonly"),
          }),
        }
      );
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({
        error: { code: "invalid_credential_profile" },
      });

      const mismatched = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/bootstrap`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            credential_profile: "readonly",
            kubeconfig: kubeconfig("prod"),
          }),
        }
      );
      expect(mismatched.status).toBe(400);

      const created = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/bootstrap`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            credential_profile: "readonly",
            kubeconfig: kubeconfig("prod:readonly"),
          }),
        }
      );
      expect(created.status).toBe(200);
      const body = await created.text();
      expect(body).not.toContain("sensitive-token");
      expect(JSON.parse(body)).toEqual({
        items: [
          expect.objectContaining({
            region_name: "prod",
            context_id: "prod:readonly",
            credential_profile: "readonly",
          }),
        ],
      });
    });
  });

  it("deletes a credential from the tenant-scoped credential list", async () => {
    await withServer(async (baseUrl) => {
      const created = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/import`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            enterprise_id: "enterprise-1",
            region_name: "prod",
            credential_profile: "ops",
            kubeconfig: kubeconfig("prod"),
          }),
        }
      );
      expect(created.status).toBe(200);
      const createdBody = await created.json();
      const credentialId = createdBody.items[0].credential_id;

      const deleted = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/${credentialId}`,
        { method: "DELETE", headers }
      );
      expect(deleted.status).toBe(204);

      const listed = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials`,
        { headers }
      );
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({ items: [] });

      const deletedAgain = await fetch(
        `${baseUrl}/api/v1/kubernetes/credentials/${credentialId}`,
        { method: "DELETE", headers }
      );
      expect(deletedAgain.status).toBe(404);
    });
  });
});
