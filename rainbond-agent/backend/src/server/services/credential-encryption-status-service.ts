import {
  createKubeSecretCrypto,
  resolveCredentialEncryptionKeySource,
  type CredentialEncryptionKeySource,
} from "../integrations/kubernetes/kube-secret-crypto.js";
import type { KubeCredentialStore } from "../stores/kube-credential-store.js";
import type { FeishuRuntimeConfigStore } from "../stores/feishu-runtime-config-store.js";

export type CredentialEncryptionStatus =
  | "ready"
  | "legacy_ready"
  | "missing"
  | "recovery_required";

export interface CredentialEncryptionStatusResult {
  status: CredentialEncryptionStatus;
  configured: boolean;
  key_source: CredentialEncryptionKeySource | null;
  encrypted_data_exists: boolean;
}

interface CredentialEncryptionStatusServiceOptions {
  env: Record<string, string | undefined>;
  kubeCredentialStore: KubeCredentialStore;
  feishuRuntimeConfigStore: FeishuRuntimeConfigStore;
}

interface CredentialEncryptionScope {
  tenantId: string;
  enterpriseId: string;
}

export class CredentialEncryptionStatusService {
  private readonly env: Record<string, string | undefined>;
  private readonly kubeCredentialStore: KubeCredentialStore;
  private readonly feishuRuntimeConfigStore: FeishuRuntimeConfigStore;

  constructor(options: CredentialEncryptionStatusServiceOptions) {
    this.env = options.env;
    this.kubeCredentialStore = options.kubeCredentialStore;
    this.feishuRuntimeConfigStore = options.feishuRuntimeConfigStore;
  }

  async getStatus(
    scope: CredentialEncryptionScope
  ): Promise<CredentialEncryptionStatusResult> {
    const [credentials, feishuConfig] = await Promise.all([
      this.kubeCredentialStore.list(scope.tenantId, {
        enterpriseId: scope.enterpriseId,
      }),
      this.feishuRuntimeConfigStore.get(scope.enterpriseId),
    ]);
    const kubeSample = credentials
      .flatMap((credential) => [
        credential.caDataEncrypted,
        credential.tokenEncrypted,
        credential.clientCertEncrypted,
        credential.clientKeyEncrypted,
      ])
      .find((value): value is string => Boolean(value));
    const encryptedSamples = kubeSample ? [kubeSample] : [];
    if (feishuConfig?.appSecretEncrypted) {
      encryptedSamples.push(feishuConfig.appSecretEncrypted);
    }

    const keySource = resolveCredentialEncryptionKeySource(this.env);
    const encryptedDataExists = encryptedSamples.length > 0;
    if (!keySource) {
      return {
        status: encryptedDataExists ? "recovery_required" : "missing",
        configured: false,
        key_source: null,
        encrypted_data_exists: encryptedDataExists,
      };
    }

    if (encryptedDataExists) {
      try {
        const crypto = createKubeSecretCrypto(this.env);
        for (const sample of encryptedSamples) crypto.decrypt(sample);
      } catch {
        return {
          status: "recovery_required",
          configured: true,
          key_source: keySource,
          encrypted_data_exists: true,
        };
      }
    }

    return {
      status: keySource === "shared" ? "ready" : "legacy_ready",
      configured: true,
      key_source: keySource,
      encrypted_data_exists: encryptedDataExists,
    };
  }

  async requireReady(scope: CredentialEncryptionScope): Promise<void> {
    const result = await this.getStatus(scope);
    if (result.status === "missing") {
      throw createStatusError(
        409,
        "credential_encryption_key_missing",
        "Credential encryption key is not configured"
      );
    }
    if (result.status === "recovery_required") {
      throw createStatusError(
        412,
        "credential_key_recovery_required",
        "Existing encrypted credentials require the original encryption key"
      );
    }
  }
}

function createStatusError(statusCode: number, code: string, message: string): Error {
  return Object.assign(new Error(message), { statusCode, code });
}
