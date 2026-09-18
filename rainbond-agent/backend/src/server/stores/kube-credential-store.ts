import { createServerId } from "../utils/id.js";

export type KubeCredentialSource =
  | "in_cluster"
  | "bootstrap"
  | "manual_import"
  | "sync";
export type KubeCredentialStatus =
  | "active"
  | "expired"
  | "invalid"
  | "disabled";
export type KubeCredentialProfile = "ops" | "readonly";

export interface KubeClusterCredentialRecord {
  tenantId: string;
  credentialId: string;
  enterpriseId: string;
  regionName: string;
  regionAlias?: string;
  contextId: string;
  credentialProfile: KubeCredentialProfile;
  clusterServer: string;
  defaultNamespace?: string;
  caDataEncrypted?: string;
  tokenEncrypted?: string;
  clientCertEncrypted?: string;
  clientKeyEncrypted?: string;
  insecureSkipTlsVerify: boolean;
  tokenExpiresAt?: string;
  source: KubeCredentialSource;
  status: KubeCredentialStatus;
  lastValidatedAt?: string;
  lastSyncAt?: string;
  createdBy?: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertKubeClusterCredentialInput
  extends Omit<
    Partial<KubeClusterCredentialRecord> &
      Pick<
        KubeClusterCredentialRecord,
        | "tenantId"
        | "enterpriseId"
        | "regionName"
        | "contextId"
        | "clusterServer"
        | "source"
      >,
    "credentialId" | "status" | "createdAt" | "updatedAt"
  > {
  credentialId?: string;
  status?: KubeCredentialStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface KubeCredentialListOptions {
  enterpriseId?: string;
  regionName?: string;
  status?: KubeCredentialStatus;
  credentialProfile?: KubeCredentialProfile;
}

export interface KubeCredentialStore {
  upsert(input: UpsertKubeClusterCredentialInput): Promise<KubeClusterCredentialRecord>;
  list(
    tenantId: string,
    options?: KubeCredentialListOptions
  ): Promise<KubeClusterCredentialRecord[]>;
  getById(
    tenantId: string,
    credentialId: string
  ): Promise<KubeClusterCredentialRecord | null>;
  getActiveByContext(input: {
    tenantId: string;
    enterpriseId?: string;
    regionName?: string;
    contextId?: string;
    credentialProfile?: KubeCredentialProfile;
  }): Promise<KubeClusterCredentialRecord | null>;
  updateStatus(input: {
    tenantId: string;
    credentialId: string;
    status: KubeCredentialStatus;
    lastValidatedAt?: string;
    updatedBy?: string;
  }): Promise<void>;
  deleteById(input: {
    tenantId: string;
    credentialId: string;
  }): Promise<void>;
}

export function createKubeClusterCredentialRecord(
  input: UpsertKubeClusterCredentialInput
): KubeClusterCredentialRecord {
  const now = new Date().toISOString();
  return {
    tenantId: input.tenantId,
    credentialId: input.credentialId ?? createServerId("kc"),
    enterpriseId: input.enterpriseId,
    regionName: input.regionName,
    regionAlias: input.regionAlias,
    contextId: input.contextId,
    credentialProfile: input.credentialProfile ?? "ops",
    clusterServer: input.clusterServer,
    defaultNamespace: input.defaultNamespace,
    caDataEncrypted: input.caDataEncrypted,
    tokenEncrypted: input.tokenEncrypted,
    clientCertEncrypted: input.clientCertEncrypted,
    clientKeyEncrypted: input.clientKeyEncrypted,
    insecureSkipTlsVerify: input.insecureSkipTlsVerify ?? false,
    tokenExpiresAt: input.tokenExpiresAt,
    source: input.source,
    status: input.status ?? "active",
    lastValidatedAt: input.lastValidatedAt,
    lastSyncAt: input.lastSyncAt ?? now,
    createdBy: input.createdBy,
    updatedBy: input.updatedBy,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
  };
}

export class InMemoryKubeCredentialStore implements KubeCredentialStore {
  private readonly records = new Map<string, KubeClusterCredentialRecord>();

  private key(tenantId: string, credentialId: string): string {
    return `${tenantId}:${credentialId}`;
  }

  async upsert(
    input: UpsertKubeClusterCredentialInput
  ): Promise<KubeClusterCredentialRecord> {
    const existing = [...this.records.values()].find(
      (item) =>
        item.tenantId === input.tenantId &&
        item.enterpriseId === input.enterpriseId &&
        item.regionName === input.regionName &&
        item.contextId === input.contextId &&
        item.credentialProfile === (input.credentialProfile ?? "ops")
    );
    const record = createKubeClusterCredentialRecord({
      ...input,
      credentialId: input.credentialId ?? existing?.credentialId,
      createdAt: existing?.createdAt,
      createdBy: input.createdBy ?? existing?.createdBy,
    });
    this.records.set(this.key(record.tenantId, record.credentialId), record);
    return { ...record };
  }

  async list(
    tenantId: string,
    options: KubeCredentialListOptions = {}
  ): Promise<KubeClusterCredentialRecord[]> {
    return [...this.records.values()]
      .filter((item) => item.tenantId === tenantId)
      .filter((item) => !options.enterpriseId || item.enterpriseId === options.enterpriseId)
      .filter((item) => !options.regionName || item.regionName === options.regionName)
      .filter((item) => !options.status || item.status === options.status)
      .filter(
        (item) =>
          !options.credentialProfile ||
          item.credentialProfile === options.credentialProfile
      )
      .map((item) => ({ ...item }));
  }

  async getById(
    tenantId: string,
    credentialId: string
  ): Promise<KubeClusterCredentialRecord | null> {
    const record = this.records.get(this.key(tenantId, credentialId));
    return record ? { ...record } : null;
  }

  async getActiveByContext(input: {
    tenantId: string;
    enterpriseId?: string;
    regionName?: string;
    contextId?: string;
    credentialProfile?: KubeCredentialProfile;
  }): Promise<KubeClusterCredentialRecord | null> {
    const matches = [...this.records.values()].filter((item) => {
      if (item.tenantId !== input.tenantId || item.status !== "active") return false;
      if (input.enterpriseId && item.enterpriseId !== input.enterpriseId) return false;
      if (input.regionName && item.regionName !== input.regionName) return false;
      if (input.contextId && item.contextId !== input.contextId) return false;
      if (
        input.credentialProfile &&
        item.credentialProfile !== input.credentialProfile
      ) return false;
      return true;
    });
    const record = matches[0];
    return record ? { ...record } : null;
  }

  async updateStatus(input: {
    tenantId: string;
    credentialId: string;
    status: KubeCredentialStatus;
    lastValidatedAt?: string;
    updatedBy?: string;
  }): Promise<void> {
    const existing = await this.getById(input.tenantId, input.credentialId);
    if (!existing) return;
    this.records.set(this.key(input.tenantId, input.credentialId), {
      ...existing,
      status: input.status,
      lastValidatedAt: input.lastValidatedAt ?? existing.lastValidatedAt,
      updatedBy: input.updatedBy ?? existing.updatedBy,
      updatedAt: new Date().toISOString(),
    });
  }

  async deleteById(input: {
    tenantId: string;
    credentialId: string;
  }): Promise<void> {
    this.records.delete(this.key(input.tenantId, input.credentialId));
  }
}

export function createInMemoryKubeCredentialStore(): KubeCredentialStore {
  return new InMemoryKubeCredentialStore();
}
