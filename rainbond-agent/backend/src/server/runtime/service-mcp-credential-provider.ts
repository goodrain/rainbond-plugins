type FetchLike = typeof fetch;

export interface ServiceMcpCredentials {
  authorization: string;
  cookie: string;
}

export interface ServiceMcpCredentialProviderContext {
  enterpriseId?: string;
  userId?: string;
  forceRefresh?: boolean;
  groupDelegation?: {
    groupPolicyId: string;
    memberGrantId: string;
    delegatedByUserId: string;
    policyRevision: number;
  };
}

export type ServiceMcpCredentialProvider = (
  ctx?: ServiceMcpCredentialProviderContext
) => Promise<ServiceMcpCredentials | null>;

interface ConsoleServiceMcpCredentialProviderOptions {
  consoleBaseUrl: string;
  fetchImpl?: FetchLike;
  cacheTtlMs?: number;
  callerCredentialsProvider?: ServiceMcpCredentialProvider;
}

type CredentialBean = Record<string, unknown>;

function trimTrailingSlash(input: string): string {
  return input.endsWith("/") ? input.slice(0, -1) : input;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readSafeDiagnosticCode(payload: unknown): string {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const value = payload as Record<string, unknown>;
  const nestedError =
    value.error && typeof value.error === "object" && !Array.isArray(value.error)
      ? (value.error as Record<string, unknown>)
      : undefined;
  const candidates = [nestedError?.code, value.msg, value.code];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const code = candidate.trim();
    if (/^[a-z0-9_-]{1,64}$/i.test(code)) return code;
  }
  return "";
}

export function buildServiceMcpCredentialsFromRuntimeBean(
  bean: CredentialBean
): ServiceMcpCredentials | null {
  const authorization = readString(bean.authorization || bean.Authorization);
  const cookie = readString(bean.cookie || bean.Cookie);
  if (!authorization || !cookie) return null;
  return { authorization, cookie };
}

/**
 * Resolve service-state Rainbond MCP credentials from Rainbond Console.
 *
 * This is the existing cluster-internal credential flow used by scheduled
 * tasks. Feishu delegation uses createConsoleDelegatedMcpCredentialProvider.
 */
export function createConsoleServiceMcpCredentialProvider(
  options: ConsoleServiceMcpCredentialProviderOptions
): ServiceMcpCredentialProvider {
  const fetchImpl = options.fetchImpl || fetch;
  const rawCacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const cacheTtlMs =
    Number.isFinite(rawCacheTtlMs) && rawCacheTtlMs > 0
      ? rawCacheTtlMs
      : 5 * 60_000;
  const cache = new Map<string, { credentials: ServiceMcpCredentials; expiresAt: number }>();

  return async (ctx) => {
    const enterpriseId = readString(ctx?.enterpriseId);
    if (!enterpriseId) return null;

    const cached = cache.get(enterpriseId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.credentials;
    }
    try {
      const response = await fetchImpl(
        `${trimTrailingSlash(options.consoleBaseUrl)}/console/internal/agent-mcp-credentials/runtime`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Internal-Token": enterpriseId,
          },
        }
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        data?: { bean?: CredentialBean };
      };
      const credentials = buildServiceMcpCredentialsFromRuntimeBean(
        payload?.data?.bean || {}
      );
      if (!credentials) return null;
      cache.set(enterpriseId, {
        credentials,
        expiresAt: Date.now() + cacheTtlMs,
      });
      return credentials;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[service-mcp] console credentials unavailable: ${message}`);
      return null;
    }
  };
}

/** Resolve the short-lived purpose-bound identity used only for Feishu delegation. */
export function createConsoleAgentServiceMcpCredentialProvider(
  options: ConsoleServiceMcpCredentialProviderOptions
): ServiceMcpCredentialProvider {
  const fetchImpl = options.fetchImpl || fetch;
  const rawCacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const cacheTtlMs = Math.min(
    Number.isFinite(rawCacheTtlMs) && rawCacheTtlMs > 0
      ? rawCacheTtlMs
      : 5 * 60_000,
    5 * 60_000
  );
  const cache = new Map<string, { credentials: ServiceMcpCredentials; expiresAt: number }>();

  return async (ctx) => {
    const enterpriseId = readString(ctx?.enterpriseId);
    if (!enterpriseId) return null;
    const cached = cache.get(enterpriseId);
    if (!ctx?.forceRefresh && cached && Date.now() < cached.expiresAt) {
      return cached.credentials;
    }

    try {
      const response = await fetchImpl(
        `${trimTrailingSlash(options.consoleBaseUrl)}/console/internal/agent-mcp-credentials/service`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "X-Internal-Token": enterpriseId,
          },
        }
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as {
        data?: { bean?: CredentialBean };
      };
      const credentials = buildServiceMcpCredentialsFromRuntimeBean(
        payload?.data?.bean || {}
      );
      if (!credentials) return null;
      cache.set(enterpriseId, {
        credentials,
        expiresAt: Date.now() + cacheTtlMs,
      });
      return credentials;
    } catch {
      console.warn("[service-mcp] Feishu service identity unavailable");
      return null;
    }
  };
}

/** Resolve a short-lived Console JWT for the real user bound to Feishu. */
export function createConsoleDelegatedMcpCredentialProvider(
  options: ConsoleServiceMcpCredentialProviderOptions
): ServiceMcpCredentialProvider {
  const fetchImpl = options.fetchImpl || fetch;
  const rawCacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
  const cacheTtlMs = Math.min(
    Number.isFinite(rawCacheTtlMs) && rawCacheTtlMs > 0
      ? rawCacheTtlMs
      : 5 * 60_000,
    5 * 60_000
  );
  const cache = new Map<string, { credentials: ServiceMcpCredentials; expiresAt: number }>();

  return async (ctx) => {
    const enterpriseId = readString(ctx?.enterpriseId);
    const userId = readString(ctx?.userId);
    if (!enterpriseId || !userId) return null;
    const cacheKey = `${enterpriseId}:${userId}`;
    const cached = cache.get(cacheKey);
    if (!ctx?.forceRefresh && cached && Date.now() < cached.expiresAt) {
      return cached.credentials;
    }
    const callerCredentials = options.callerCredentialsProvider
      ? await options.callerCredentialsProvider(ctx)
      : null;
    if (!callerCredentials) return null;

    try {
      const response = await fetchImpl(
        `${trimTrailingSlash(options.consoleBaseUrl)}/console/internal/agent-mcp-credentials/delegated`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: callerCredentials.authorization,
            Cookie: callerCredentials.cookie,
          },
          body: JSON.stringify({ enterprise_id: enterpriseId, user_id: userId }),
        }
      );
      if (!response.ok) {
        let code = "";
        try {
          code = readSafeDiagnosticCode(await response.json());
        } catch {
          // Status alone is enough when Console does not return JSON.
        }
        console.warn(
          `[service-mcp] delegated Console credentials rejected status=${response.status}${
            code ? ` code=${code}` : ""
          }`
        );
        return null;
      }
      const payload = (await response.json()) as {
        data?: { bean?: CredentialBean };
      };
      const credentials = buildServiceMcpCredentialsFromRuntimeBean(
        payload?.data?.bean || {}
      );
      if (!credentials) return null;
      cache.set(cacheKey, {
        credentials,
        expiresAt: Date.now() + cacheTtlMs,
      });
      return credentials;
    } catch {
      console.warn("[service-mcp] delegated Console credentials unavailable");
      return null;
    }
  };
}

/** Resolve an MCP-only administrator-equivalent credential for an authorized Feishu group member. */
export function createConsoleGroupDelegatedMcpCredentialProvider(
  options: ConsoleServiceMcpCredentialProviderOptions
): ServiceMcpCredentialProvider {
  const fetchImpl = options.fetchImpl || fetch;
  const cache = new Map<string, { credentials: ServiceMcpCredentials; expiresAt: number }>();
  return async (ctx) => {
    const enterpriseId = readString(ctx?.enterpriseId);
    const userId = readString(ctx?.userId);
    const grant = ctx?.groupDelegation;
    if (!enterpriseId || !userId || !grant) return null;
    const cacheKey = `${enterpriseId}:${userId}:${grant.groupPolicyId}:${grant.memberGrantId}:${grant.policyRevision}`;
    const cached = cache.get(cacheKey);
    if (!ctx?.forceRefresh && cached && Date.now() < cached.expiresAt) return cached.credentials;
    const callerCredentials = options.callerCredentialsProvider
      ? await options.callerCredentialsProvider(ctx)
      : null;
    if (!callerCredentials) return null;
    try {
      const response = await fetchImpl(
        `${trimTrailingSlash(options.consoleBaseUrl)}/console/internal/agent-mcp-credentials/group-delegated`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: callerCredentials.authorization,
            Cookie: callerCredentials.cookie,
          },
          body: JSON.stringify({
            enterprise_id: enterpriseId,
            operator_user_id: userId,
            delegated_by_user_id: grant.delegatedByUserId,
            group_policy_id: grant.groupPolicyId,
            member_grant_id: grant.memberGrantId,
            policy_revision: grant.policyRevision,
          }),
        }
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as { data?: { bean?: CredentialBean } };
      const credentials = buildServiceMcpCredentialsFromRuntimeBean(payload?.data?.bean || {});
      if (!credentials) return null;
      cache.set(cacheKey, { credentials, expiresAt: Date.now() + 4 * 60_000 });
      return credentials;
    } catch {
      console.warn("[service-mcp] group delegated Console credentials unavailable");
      return null;
    }
  };
}
