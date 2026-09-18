import { verify } from "node:crypto";
import type { KubeCredentialProvider } from "./kube-credential-provider.js";

const LICENSE_NAMESPACE = "rbd-system";
const LICENSE_CONFIG_MAP = "rbd-license-info";
const LICENSE_CONFIG_MAP_KEY = "license";
const DEFAULT_CACHE_TTL_MS = 60_000;

// Public verification material shared with rainbond/api/util/license/rsa_pubkey.go.
export const RAINBOND_LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAvGWiEisZHHAzuauvcelG
ThKRY28j7Q/XwzaDBAe4OF3rrDXfK01BIcBCAOa2eE8WzYNPCtz81+GkagNw5lIQ
nDcG8N4uF9rjO7ZQmQb2hy6wSbQozYOTnfE6aWQ68HGSpluhZbaDjkmFop/cfAhW
CobDwev/gE0nxRhOpx5TnMMWmc2VQJpncNFXGiGx7GRpxDRJ5gdbgtUDPFTssV1I
cKl82wXU1dURlsBQsBHvFbSOw3bwo/evygkRa4NwyjAucqKWM/BhvfdGFpZ2IKiY
cDLuRhKqWa5lK88hJJrcvOgl1Mb4vWN+gp3LlgZBP9N7uHKkzkVf939K3MOoXPaP
+qNsy6r7F01XGoF8+Ubq0dhHU0uv5G3etjbnxZsFilNRGZLPpaBxsqkkiQ3quS4F
i/NaZZwrTxkfGZCQmM7x24/gykA0A9ItZPvb25Emo7MUh3jpCjN5AP3bDNcU0YgP
6wHX7NMtNIKfLgRVe/f20dYQnP4hxSfHP7fQ87/jZebdF719pxLYbo8m2nn3OtuX
o1Inc1M4omeb8GCw/q/H+0rpa1eAB6IERJN+lwT8NZTWdAOQWMV7kLbbl8FnyYLu
I5qqCi5nusdNz+vTg4bkSmQ1YSH1/SmqAqz3p/2zfJWtlYC+DbjyB1LsBsg1ppno
/cnmeiqxYgk/OPjAdgaRfbcCAwEAAQ==
-----END PUBLIC KEY-----`;

export interface RainbondLicenseToken {
  code: string;
  enterprise_id: string;
  cluster_id: string;
  company: string;
  contact: string;
  tier: string;
  plugin_mapping: Record<string, string>;
  plugin_names: Record<string, string>;
  start_at: number;
  expire_at: number;
  subscribe_until: number;
  cluster_limit: number;
  node_limit: number;
  memory_limit: number;
  cpu_limit: number;
  access_key: string;
  signature: string;
}

export type KubernetesLicenseState =
  | "valid"
  | "missing"
  | "not_yet_valid"
  | "expired"
  | "enterprise_mismatch"
  | "invalid_signature"
  | "invalid_payload"
  | "unavailable";

export interface KubernetesLicenseStatus {
  allowed: boolean;
  state: KubernetesLicenseState;
  regionName: string;
  checkedAt: number;
  enterpriseId?: string;
  startAt?: number;
  expireAt?: number;
  reason?: string;
}

export interface KubernetesLicenseAuthorizer {
  hasAnyLicensedContext(): Promise<boolean>;
  checkContext(contextId: string): Promise<KubernetesLicenseStatus>;
}

export interface KubernetesLicenseServiceOptions {
  credentialProvider: KubeCredentialProvider;
  enterpriseId?: string;
  publicKeyPem?: string;
  now?: () => Date;
  cacheTtlMs?: number;
}

interface CachedStatus {
  status: KubernetesLicenseStatus;
  expiresAt: number;
}

export class KubernetesLicenseService implements KubernetesLicenseAuthorizer {
  private readonly cache = new Map<string, CachedStatus>();
  private readonly now: () => Date;
  private readonly cacheTtlMs: number;
  private readonly publicKeyPem: string;

  constructor(private readonly options: KubernetesLicenseServiceOptions) {
    this.now = options.now || (() => new Date());
    this.cacheTtlMs = normalizeCacheTtl(options.cacheTtlMs);
    this.publicKeyPem = options.publicKeyPem || RAINBOND_LICENSE_PUBLIC_KEY_PEM;
  }

  async hasAnyLicensedContext(): Promise<boolean> {
    if (!this.options.enterpriseId) return false;
    let contexts;
    try {
      contexts = await this.options.credentialProvider.listContexts();
    } catch {
      return false;
    }
    for (const context of contexts) {
      if ((await this.checkContext(context.contextId)).allowed) return true;
    }
    return false;
  }

  async checkContext(contextId: string): Promise<KubernetesLicenseStatus> {
    const regionName = String(contextId || "").trim();
    const checkedAt = this.now().getTime();
    if (!regionName || !this.options.enterpriseId) {
      return denied("unavailable", regionName, checkedAt, "license_context_unavailable");
    }
    const cacheKey = `${this.options.enterpriseId}:${regionName}`;
    const cached = this.cache.get(cacheKey);
    if (cached && checkedAt < cached.expiresAt) return { ...cached.status };

    let status: KubernetesLicenseStatus;
    try {
      const client = await this.options.credentialProvider.getClient(regionName);
      const response = await client.request(
        "GET",
        `/api/v1/namespaces/${LICENSE_NAMESPACE}/configmaps/${LICENSE_CONFIG_MAP}`
      );
      const rawLicense = readConfigMapLicense(response);
      status = rawLicense
        ? this.validateRawLicense(rawLicense, regionName, checkedAt)
        : denied("missing", regionName, checkedAt, "license_not_configured");
    } catch {
      status = denied("unavailable", regionName, checkedAt, "license_status_unavailable");
    }

    const remainingLifetimeMs = status.expireAt
      ? Math.max(0, status.expireAt * 1000 - checkedAt)
      : this.cacheTtlMs;
    const ttl = status.allowed
      ? Math.min(this.cacheTtlMs, remainingLifetimeMs)
      : this.cacheTtlMs;
    this.cache.set(cacheKey, {
      status,
      expiresAt: checkedAt + Math.max(1, ttl),
    });
    return { ...status };
  }

  clearCache(): void {
    this.cache.clear();
  }

  private validateRawLicense(
    rawLicense: string,
    regionName: string,
    checkedAt: number
  ): KubernetesLicenseStatus {
    let token: RainbondLicenseToken;
    try {
      token = parseLicenseToken(rawLicense);
    } catch {
      return denied("invalid_payload", regionName, checkedAt, "license_payload_invalid");
    }
    let signatureValid = false;
    try {
      signatureValid = verify(
        "RSA-SHA256",
        Buffer.from(serializeLicenseSigningPayload(token)),
        this.publicKeyPem,
        Buffer.from(token.signature, "base64")
      );
    } catch {
      signatureValid = false;
    }
    if (!signatureValid) {
      return denied("invalid_signature", regionName, checkedAt, "license_signature_invalid");
    }
    if (token.enterprise_id !== this.options.enterpriseId) {
      return denied("enterprise_mismatch", regionName, checkedAt, "license_enterprise_mismatch", token);
    }
    const nowSeconds = Math.floor(checkedAt / 1000);
    if (nowSeconds < token.start_at) {
      return denied("not_yet_valid", regionName, checkedAt, "license_not_yet_valid", token);
    }
    if (nowSeconds > token.expire_at) {
      return denied("expired", regionName, checkedAt, "license_expired", token);
    }
    return {
      allowed: true,
      state: "valid",
      regionName,
      checkedAt,
      enterpriseId: token.enterprise_id,
      startAt: token.start_at,
      expireAt: token.expire_at,
    };
  }
}

export function serializeLicenseSigningPayload(token: RainbondLicenseToken): string {
  return JSON.stringify({
    code: token.code,
    enterprise_id: token.enterprise_id,
    cluster_id: token.cluster_id,
    company: token.company,
    contact: token.contact,
    tier: token.tier,
    plugin_mapping: sortStringRecord(token.plugin_mapping),
    plugin_names: sortStringRecord(token.plugin_names),
    start_at: token.start_at,
    expire_at: token.expire_at,
    subscribe_until: token.subscribe_until,
    cluster_limit: token.cluster_limit,
    node_limit: token.node_limit,
    memory_limit: token.memory_limit,
    cpu_limit: token.cpu_limit,
    access_key: token.access_key,
    signature: "",
  });
}

function parseLicenseToken(raw: string): RainbondLicenseToken {
  const value = JSON.parse(raw) as Record<string, unknown>;
  const token: RainbondLicenseToken = {
    code: requireString(value.code, "code"),
    enterprise_id: requireString(value.enterprise_id, "enterprise_id"),
    cluster_id: optionalString(value.cluster_id),
    company: optionalString(value.company),
    contact: optionalString(value.contact),
    tier: optionalString(value.tier),
    plugin_mapping: requireStringRecord(value.plugin_mapping),
    plugin_names: requireStringRecord(value.plugin_names),
    start_at: requireInteger(value.start_at, "start_at"),
    expire_at: requireInteger(value.expire_at, "expire_at"),
    subscribe_until: requireInteger(value.subscribe_until, "subscribe_until"),
    cluster_limit: requireInteger(value.cluster_limit, "cluster_limit"),
    node_limit: requireInteger(value.node_limit, "node_limit"),
    memory_limit: requireInteger(value.memory_limit, "memory_limit"),
    cpu_limit: requireInteger(value.cpu_limit, "cpu_limit"),
    access_key: optionalString(value.access_key),
    signature: requireString(value.signature, "signature"),
  };
  if (token.start_at < 0 || token.expire_at <= 0 || token.expire_at < token.start_at) {
    throw new Error("invalid license time window");
  }
  return token;
}

function readConfigMapLicense(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const data = (value as Record<string, unknown>).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return "";
  return optionalString((data as Record<string, unknown>)[LICENSE_CONFIG_MAP_KEY]);
}

function denied(
  state: Exclude<KubernetesLicenseState, "valid">,
  regionName: string,
  checkedAt: number,
  reason: string,
  token?: RainbondLicenseToken
): KubernetesLicenseStatus {
  return {
    allowed: false,
    state,
    regionName,
    checkedAt,
    reason,
    ...(token
      ? {
          enterpriseId: token.enterprise_id,
          startAt: token.start_at,
          expireAt: token.expire_at,
        }
      : {}),
  };
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value;
}

function optionalString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${field} must be an integer`);
  }
  return value;
}

function requireStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([, item]) => typeof item !== "string")) {
    throw new Error("license map values must be strings");
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function sortStringRecord(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
  );
}

function normalizeCacheTtl(value: number | undefined): number {
  if (!Number.isFinite(value) || Number(value) <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.min(Number(value), 5 * 60_000);
}
