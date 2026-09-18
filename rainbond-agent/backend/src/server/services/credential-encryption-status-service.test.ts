import { describe, expect, it } from "vitest";
import { createKubeSecretCrypto } from "../integrations/kubernetes/kube-secret-crypto.js";
import { createInMemoryKubeCredentialStore } from "../stores/kube-credential-store.js";
import { createInMemoryFeishuRuntimeConfigStore } from "../stores/feishu-runtime-config-store.js";
import { CredentialEncryptionStatusService } from "./credential-encryption-status-service.js";

const scope = { tenantId: "team-1", enterpriseId: "enterprise-1" };

function createService(env: Record<string, string | undefined>) {
  return new CredentialEncryptionStatusService({
    env,
    kubeCredentialStore: createInMemoryKubeCredentialStore(),
    feishuRuntimeConfigStore: createInMemoryFeishuRuntimeConfigStore(),
  });
}

describe("CredentialEncryptionStatusService", () => {
  it("returns missing when no key or encrypted data exists", async () => {
    await expect(createService({}).getStatus(scope)).resolves.toEqual({
      status: "missing",
      configured: false,
      key_source: null,
      encrypted_data_exists: false,
    });
  });

  it("returns legacy_ready for a configured legacy key", async () => {
    await expect(
      createService({ COPILOT_KUBE_CREDENTIAL_KEY: "legacy-test-key" }).getStatus(
        scope
      )
    ).resolves.toEqual({
      status: "legacy_ready",
      configured: true,
      key_source: "legacy",
      encrypted_data_exists: false,
    });
  });

  it("returns ready when the shared key decrypts existing Kubernetes data", async () => {
    const env = { COPILOT_CREDENTIAL_ENCRYPTION_KEY: "shared-test-key" };
    const kubeStore = createInMemoryKubeCredentialStore();
    await kubeStore.upsert({
      ...scope,
      regionName: "rainbond",
      contextId: "rainbond",
      clusterServer: "https://kubernetes.example",
      tokenEncrypted: createKubeSecretCrypto(env).encrypt("token")!,
      source: "bootstrap",
    });
    const service = new CredentialEncryptionStatusService({
      env,
      kubeCredentialStore: kubeStore,
      feishuRuntimeConfigStore: createInMemoryFeishuRuntimeConfigStore(),
    });

    await expect(service.getStatus(scope)).resolves.toEqual({
      status: "ready",
      configured: true,
      key_source: "shared",
      encrypted_data_exists: true,
    });
  });

  it("requires recovery when encrypted Kubernetes data has no key", async () => {
    const kubeStore = createInMemoryKubeCredentialStore();
    await kubeStore.upsert({
      ...scope,
      regionName: "rainbond",
      contextId: "rainbond",
      clusterServer: "https://kubernetes.example",
      tokenEncrypted: "v1:encrypted:credential:data",
      source: "bootstrap",
    });
    const service = new CredentialEncryptionStatusService({
      env: {},
      kubeCredentialStore: kubeStore,
      feishuRuntimeConfigStore: createInMemoryFeishuRuntimeConfigStore(),
    });

    await expect(service.getStatus(scope)).resolves.toMatchObject({
      status: "recovery_required",
      configured: false,
      encrypted_data_exists: true,
    });
  });

  it("requires recovery when the configured key cannot decrypt Feishu data", async () => {
    const feishuStore = createInMemoryFeishuRuntimeConfigStore();
    const encrypted = createKubeSecretCrypto({
      COPILOT_CREDENTIAL_ENCRYPTION_KEY: "original-key",
    }).encrypt("app-secret");
    await feishuStore.upsert({
      enterpriseId: scope.enterpriseId,
      enabled: true,
      appId: "cli_test",
      appSecretEncrypted: encrypted!,
      expectedRevision: 0,
      updatedBy: "user-1",
    });
    const service = new CredentialEncryptionStatusService({
      env: { COPILOT_CREDENTIAL_ENCRYPTION_KEY: "wrong-key" },
      kubeCredentialStore: createInMemoryKubeCredentialStore(),
      feishuRuntimeConfigStore: feishuStore,
    });

    const status = await service.getStatus(scope);
    expect(status).toEqual({
      status: "recovery_required",
      configured: true,
      key_source: "shared",
      encrypted_data_exists: true,
    });
    expect(JSON.stringify(status)).not.toContain("app-secret");
    expect(JSON.stringify(status)).not.toContain(encrypted);
  });
});
