import { z } from "zod";
import type { Kysely } from "kysely";
import type { Database } from "../schema.js";
import {
  createKubeClusterCredentialRecord,
  type KubeClusterCredentialRecord,
  type KubeCredentialListOptions,
  type KubeCredentialProfile,
  type KubeCredentialStatus,
  type KubeCredentialStore,
  type UpsertKubeClusterCredentialInput,
} from "../../stores/kube-credential-store.js";

function encodeDate(value: string | null | undefined): Date | null {
  return value == null ? null : new Date(value);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    return value;
  }
  return new Date().toISOString();
}

function toIsoOrUndef(value: unknown): string | undefined {
  if (value == null) return undefined;
  return toIso(value);
}

const CredentialRowSchema = z.object({
  tenant_id: z.string(),
  credential_id: z.string(),
  enterprise_id: z.string(),
  region_name: z.string(),
  region_alias: z.string().nullable().optional(),
  context_id: z.string(),
  credential_profile: z.enum(["ops", "readonly"]),
  cluster_server: z.string(),
  default_namespace: z.string().nullable().optional(),
  ca_data_encrypted: z.string().nullable().optional(),
  token_encrypted: z.string().nullable().optional(),
  client_cert_encrypted: z.string().nullable().optional(),
  client_key_encrypted: z.string().nullable().optional(),
  insecure_skip_tls_verify: z.number(),
  token_expires_at: z.unknown().nullable().optional(),
  source: z.enum(["in_cluster", "bootstrap", "manual_import", "sync"]),
  status: z.enum(["active", "expired", "invalid", "disabled"]),
  last_validated_at: z.unknown().nullable().optional(),
  last_sync_at: z.unknown().nullable().optional(),
  created_by: z.string().nullable().optional(),
  updated_by: z.string().nullable().optional(),
  created_at: z.unknown(),
  updated_at: z.unknown(),
});

function rowToRecord(raw: unknown): KubeClusterCredentialRecord {
  const row = CredentialRowSchema.parse(raw);
  return {
    tenantId: row.tenant_id,
    credentialId: row.credential_id,
    enterpriseId: row.enterprise_id,
    regionName: row.region_name,
    regionAlias: row.region_alias ?? undefined,
    contextId: row.context_id,
    credentialProfile: row.credential_profile,
    clusterServer: row.cluster_server,
    defaultNamespace: row.default_namespace ?? undefined,
    caDataEncrypted: row.ca_data_encrypted ?? undefined,
    tokenEncrypted: row.token_encrypted ?? undefined,
    clientCertEncrypted: row.client_cert_encrypted ?? undefined,
    clientKeyEncrypted: row.client_key_encrypted ?? undefined,
    insecureSkipTlsVerify: Number(row.insecure_skip_tls_verify) === 1,
    tokenExpiresAt: toIsoOrUndef(row.token_expires_at),
    source: row.source,
    status: row.status,
    lastValidatedAt: toIsoOrUndef(row.last_validated_at),
    lastSyncAt: toIsoOrUndef(row.last_sync_at),
    createdBy: row.created_by ?? undefined,
    updatedBy: row.updated_by ?? undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function recordToValues(record: KubeClusterCredentialRecord) {
  return {
    tenant_id: record.tenantId,
    credential_id: record.credentialId,
    enterprise_id: record.enterpriseId,
    region_name: record.regionName,
    region_alias: record.regionAlias ?? null,
    context_id: record.contextId,
    credential_profile: record.credentialProfile,
    cluster_server: record.clusterServer,
    default_namespace: record.defaultNamespace ?? null,
    ca_data_encrypted: record.caDataEncrypted ?? null,
    token_encrypted: record.tokenEncrypted ?? null,
    client_cert_encrypted: record.clientCertEncrypted ?? null,
    client_key_encrypted: record.clientKeyEncrypted ?? null,
    insecure_skip_tls_verify: record.insecureSkipTlsVerify ? 1 : 0,
    token_expires_at: encodeDate(record.tokenExpiresAt),
    source: record.source,
    status: record.status,
    last_validated_at: encodeDate(record.lastValidatedAt),
    last_sync_at: encodeDate(record.lastSyncAt),
    created_by: record.createdBy ?? null,
    updated_by: record.updatedBy ?? null,
    created_at: encodeDate(record.createdAt) as Date,
    updated_at: encodeDate(record.updatedAt) as Date,
  };
}

export class MysqlKubeCredentialStore implements KubeCredentialStore {
  constructor(private readonly db: Kysely<Database>) {}

  async upsert(
    input: UpsertKubeClusterCredentialInput
  ): Promise<KubeClusterCredentialRecord> {
    const existing = await this.db
      .selectFrom("copilot_kube_cluster_credential")
      .selectAll()
      .where("tenant_id", "=", input.tenantId)
      .where("enterprise_id", "=", input.enterpriseId)
      .where("region_name", "=", input.regionName)
      .where("context_id", "=", input.contextId)
      .where("credential_profile", "=", input.credentialProfile ?? "ops")
      .executeTakeFirst();
    const previous = existing ? rowToRecord(existing) : undefined;
    const record = createKubeClusterCredentialRecord({
      ...input,
      credentialId: input.credentialId ?? previous?.credentialId,
      createdAt: previous?.createdAt,
      createdBy: input.createdBy ?? previous?.createdBy,
    });
    await this.db
      .insertInto("copilot_kube_cluster_credential")
      .values(recordToValues(record))
      .onDuplicateKeyUpdate(recordToValues(record))
      .execute();
    return record;
  }

  async list(
    tenantId: string,
    options: KubeCredentialListOptions = {}
  ): Promise<KubeClusterCredentialRecord[]> {
    let query = this.db
      .selectFrom("copilot_kube_cluster_credential")
      .selectAll()
      .where("tenant_id", "=", tenantId);
    if (options.enterpriseId) {
      query = query.where("enterprise_id", "=", options.enterpriseId);
    }
    if (options.regionName) {
      query = query.where("region_name", "=", options.regionName);
    }
    if (options.status) {
      query = query.where("status", "=", options.status);
    }
    if (options.credentialProfile) {
      query = query.where("credential_profile", "=", options.credentialProfile);
    }
    const rows = await query
      .orderBy("region_name", "asc")
      .orderBy("context_id", "asc")
      .execute();
    return rows.map(rowToRecord);
  }

  async getById(
    tenantId: string,
    credentialId: string
  ): Promise<KubeClusterCredentialRecord | null> {
    const row = await this.db
      .selectFrom("copilot_kube_cluster_credential")
      .selectAll()
      .where("tenant_id", "=", tenantId)
      .where("credential_id", "=", credentialId)
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async getActiveByContext(input: {
    tenantId: string;
    enterpriseId?: string;
    regionName?: string;
    contextId?: string;
    credentialProfile?: KubeCredentialProfile;
  }): Promise<KubeClusterCredentialRecord | null> {
    let query = this.db
      .selectFrom("copilot_kube_cluster_credential")
      .selectAll()
      .where("tenant_id", "=", input.tenantId)
      .where("status", "=", "active");
    if (input.enterpriseId) {
      query = query.where("enterprise_id", "=", input.enterpriseId);
    }
    if (input.regionName) {
      query = query.where("region_name", "=", input.regionName);
    }
    if (input.contextId) {
      query = query.where("context_id", "=", input.contextId);
    }
    if (input.credentialProfile) {
      query = query.where("credential_profile", "=", input.credentialProfile);
    }
    const row = await query
      .orderBy("updated_at", "desc")
      .executeTakeFirst();
    return row ? rowToRecord(row) : null;
  }

  async updateStatus(input: {
    tenantId: string;
    credentialId: string;
    status: KubeCredentialStatus;
    lastValidatedAt?: string;
    updatedBy?: string;
  }): Promise<void> {
    const values: {
      status: KubeCredentialStatus;
      updated_by: string | null;
      updated_at: Date;
      last_validated_at?: Date | null;
    } = {
      status: input.status,
      updated_by: input.updatedBy ?? null,
      updated_at: new Date(),
    };
    if (input.lastValidatedAt !== undefined) {
      values.last_validated_at = encodeDate(input.lastValidatedAt);
    }
    await this.db
      .updateTable("copilot_kube_cluster_credential")
      .set(values)
      .where("tenant_id", "=", input.tenantId)
      .where("credential_id", "=", input.credentialId)
      .execute();
  }

  async deleteById(input: {
    tenantId: string;
    credentialId: string;
  }): Promise<void> {
    await this.db
      .deleteFrom("copilot_kube_cluster_credential")
      .where("tenant_id", "=", input.tenantId)
      .where("credential_id", "=", input.credentialId)
      .execute();
  }
}
