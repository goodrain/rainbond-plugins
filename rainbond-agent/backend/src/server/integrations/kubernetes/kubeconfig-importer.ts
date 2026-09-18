import YAML from "yaml";
import type {
  KubeCredentialSource,
  KubeCredentialProfile,
  KubeCredentialStore,
} from "../../stores/kube-credential-store.js";
import type { KubeSecretCrypto } from "./kube-secret-crypto.js";

interface ParsedKubeConfig {
  clusters?: Array<{
    name: string;
    cluster?: {
      server?: string;
      "certificate-authority-data"?: string;
      "insecure-skip-tls-verify"?: boolean;
    };
  }>;
  users?: Array<{
    name: string;
    user?: {
      token?: string;
      "client-certificate-data"?: string;
      "client-key-data"?: string;
    };
  }>;
  contexts?: Array<{
    name: string;
    context?: {
      cluster?: string;
      user?: string;
      namespace?: string;
    };
  }>;
  "current-context"?: string;
}

export interface ImportKubeconfigInput {
  tenantId: string;
  enterpriseId: string;
  regionName: string;
  regionAlias?: string;
  kubeconfig: string;
  source: KubeCredentialSource;
  actorUserId?: string;
  credentialProfile?: KubeCredentialProfile;
}

export interface ImportedKubeCredentialSummary {
  credential_id: string;
  enterprise_id: string;
  region_name: string;
  region_alias?: string;
  context_id: string;
  cluster_server: string;
  default_namespace?: string;
  source: KubeCredentialSource;
  status: string;
  credential_profile: KubeCredentialProfile;
  token_expires_at?: string;
}

export async function importKubeconfig(input: {
  store: KubeCredentialStore;
  crypto: KubeSecretCrypto;
  data: ImportKubeconfigInput;
}): Promise<ImportedKubeCredentialSummary[]> {
  const config = parseKubeconfig(input.data.kubeconfig);
  const clusters = new Map((config.clusters || []).map((item) => [item.name, item]));
  const users = new Map((config.users || []).map((item) => [item.name, item]));
  const contexts = config.contexts || [];
  if (contexts.length === 0) {
    throw new Error("kubeconfig must contain at least one context");
  }

  const imported: ImportedKubeCredentialSummary[] = [];
  for (const context of contexts) {
    const clusterName = context.context?.cluster;
    if (!clusterName) continue;
    const credentialProfile = input.data.credentialProfile ?? "ops";
    if (
      credentialProfile === "readonly" &&
      context.name !== `${input.data.regionName}:readonly`
    ) {
      throw Object.assign(
        new Error("readonly kubeconfig context must match region_name:readonly"),
        { statusCode: 400, code: "readonly_context_mismatch" }
      );
    }
    const cluster = clusters.get(clusterName);
    const user = context.context?.user ? users.get(context.context.user) : undefined;
    const server = cluster?.cluster?.server;
    if (!server) {
      throw new Error(`kubeconfig context ${context.name} has no cluster server`);
    }
    if (!/^https?:\/\//i.test(server)) {
      throw new Error(`kubeconfig context ${context.name} has invalid cluster server`);
    }
    const record = await input.store.upsert({
      tenantId: input.data.tenantId,
      enterpriseId: input.data.enterpriseId,
      regionName: input.data.regionName,
      regionAlias: input.data.regionAlias,
      contextId: context.name,
      credentialProfile,
      clusterServer: server,
      defaultNamespace: context.context?.namespace,
      caDataEncrypted:
        input.crypto.encrypt(cluster?.cluster?.["certificate-authority-data"]) ??
        undefined,
      tokenEncrypted: input.crypto.encrypt(user?.user?.token) ?? undefined,
      clientCertEncrypted:
        input.crypto.encrypt(user?.user?.["client-certificate-data"]) ?? undefined,
      clientKeyEncrypted:
        input.crypto.encrypt(user?.user?.["client-key-data"]) ?? undefined,
      insecureSkipTlsVerify:
        cluster?.cluster?.["insecure-skip-tls-verify"] === true,
      source: input.data.source,
      status: "active",
      lastSyncAt: new Date().toISOString(),
      createdBy: input.data.actorUserId,
      updatedBy: input.data.actorUserId,
    });
    imported.push(toSummary(record));
  }
  if (imported.length === 0) {
    throw new Error("kubeconfig contains no importable context");
  }
  return imported;
}

export function toSummary(record: {
  credentialId: string;
  enterpriseId: string;
  regionName: string;
  regionAlias?: string;
  contextId: string;
  clusterServer: string;
  defaultNamespace?: string;
  source: KubeCredentialSource;
  status: string;
  credentialProfile: KubeCredentialProfile;
  tokenExpiresAt?: string;
}): ImportedKubeCredentialSummary {
  return {
    credential_id: record.credentialId,
    enterprise_id: record.enterpriseId,
    region_name: record.regionName,
    region_alias: record.regionAlias,
    context_id: record.contextId,
    cluster_server: record.clusterServer,
    default_namespace: record.defaultNamespace,
    source: record.source,
    status: record.status,
    credential_profile: record.credentialProfile,
    token_expires_at: record.tokenExpiresAt,
  };
}

function parseKubeconfig(content: string): ParsedKubeConfig {
  if (!content || !content.trim()) {
    throw new Error("kubeconfig is required");
  }
  const parsed = YAML.parse(content) as ParsedKubeConfig;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("invalid kubeconfig");
  }
  return parsed;
}
