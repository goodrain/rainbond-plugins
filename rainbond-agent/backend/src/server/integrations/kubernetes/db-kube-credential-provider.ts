import { sanitizeKubeError } from "./kube-sanitize.js";
import {
  NodeKubeRestClient,
  type KubeContextSummary,
  type KubeContextValidation,
  type KubeCredentialProvider,
  validateKubeClientAccess,
} from "./kube-credential-provider.js";
import type { KubeRestClient } from "./kube-operation-service.js";
import type { KubeCredentialStore } from "../../stores/kube-credential-store.js";
import type { KubeCredentialProfile } from "../../stores/kube-credential-store.js";
import type { KubeSecretCrypto } from "./kube-secret-crypto.js";

export interface DBKubeCredentialProviderOptions {
  tenantId: string;
  enterpriseId?: string;
  store: KubeCredentialStore;
  crypto: KubeSecretCrypto;
  requiredProfile?: KubeCredentialProfile;
  preferredProfile?: KubeCredentialProfile;
}

export class DBKubeCredentialProvider implements KubeCredentialProvider {
  constructor(private readonly options: DBKubeCredentialProviderOptions) {}

  async listContexts(): Promise<KubeContextSummary[]> {
    const records = await this.options.store.list(this.options.tenantId, {
      enterpriseId: this.options.enterpriseId,
      status: "active",
      credentialProfile:
        this.options.requiredProfile ?? this.options.preferredProfile,
    });
    return records.map((item, index) => ({
      contextId: item.contextId,
      name: item.contextId,
      clusterName: item.regionName,
      namespace: item.defaultNamespace,
      current: index === 0,
    }));
  }

  async validateContext(contextId: string): Promise<KubeContextValidation> {
    try {
      const client = await this.getClient(contextId);
      return await validateKubeClientAccess(client);
    } catch (error) {
      return {
        contextId,
        readable: false,
        writable: false,
        error: sanitizeKubeError(error),
      };
    }
  }

  async getClient(contextId: string): Promise<KubeRestClient> {
    const lookup = async (credentialProfile?: KubeCredentialProfile) =>
      (await this.options.store.getActiveByContext({
        tenantId: this.options.tenantId,
        enterpriseId: this.options.enterpriseId,
        contextId,
        credentialProfile,
      })) ||
      (await this.options.store.getActiveByContext({
        tenantId: this.options.tenantId,
        enterpriseId: this.options.enterpriseId,
        regionName: contextId,
        credentialProfile,
      }));
    let record = await lookup(
      this.options.requiredProfile ?? this.options.preferredProfile
    );
    if (!record && !this.options.requiredProfile && this.options.preferredProfile) {
      record = await lookup();
    }
    if (!record) {
      if (this.options.requiredProfile === "readonly") {
        throw new Error("readonly_credential_unavailable");
      }
      throw new Error(`Kubernetes credential not found or inactive: ${contextId}`);
    }
    return new NodeKubeRestClient({
      contextId: record.contextId,
      server: record.clusterServer,
      defaultNamespace: record.defaultNamespace,
      token: this.options.crypto.decrypt(record.tokenEncrypted),
      caData: this.options.crypto.decrypt(record.caDataEncrypted),
      certData: this.options.crypto.decrypt(record.clientCertEncrypted),
      keyData: this.options.crypto.decrypt(record.clientKeyEncrypted),
      insecureSkipTlsVerify: record.insecureSkipTlsVerify,
    });
  }
}
