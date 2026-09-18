import {
  MCP_REQUIRED_AUTH_TOOL,
} from "../integrations/rainbond-mcp/tool-catalog.js";
import type { RainbondMcpClientHeaders } from "../integrations/rainbond-mcp/client.js";
import type { AuthContext, AuthSubject } from "./auth-context.js";

interface McpLike {
  initialize(headers?: RainbondMcpClientHeaders): Promise<unknown>;
  callTool<T = unknown>(
    name: string,
    arguments_: Record<string, unknown>
  ): Promise<{
    isError: boolean;
    structuredContent: T;
    content: Array<{ type: string; text: string }>;
  }>;
}

interface CurrentUserPayload {
  // MCP `rainbond_get_current_user` returns user_id as a JSON number (the
  // numeric primary key from the console DB, e.g. `3`), not a string. The
  // declared `string` here only matches the downstream AuthSubject contract
  // and is enforced by the explicit String() coercion below. Without that
  // coercion, downstream strict-equality checks (e.g. session-service's
  // `session.userId !== actor.userId`) silently fail because the stored row
  // comes back as VARCHAR "3" while actor.userId stays the number 3.
  user_id: string | number;
  nick_name?: string;
  real_name?: string;
  enterprise_id?: string;
  is_enterprise_admin?: boolean;
  roles?: unknown[];
}

// In-process TTL cache for the `rainbond_get_current_user` MCP lookup.
// Without it every HTTP request (SSE handshake + each tool-call polling
// hop + UI navigation) re-resolves the same JWT subject via MCP, which
// in real sessions produces 30+ identical get_current_user calls per
// minute. Cached at the (authorization, cookie, teamName, regionName)
// tuple so a different user / impersonation / tenant switch is not
// served stale data.
const AUTH_SUBJECT_CACHE_TTL_MS = 60 * 1000;
const AUTH_SUBJECT_CACHE_MAX_ENTRIES = 200;
const authSubjectCache = new Map<
  string,
  { subject: AuthSubject; expiresAt: number }
>();

function authCacheKey(context: AuthContext): string {
  return JSON.stringify({
    a: context.authorization || "",
    c: context.cookie || "",
    t: context.teamName || "",
    r: context.regionName || "",
  });
}

function readAuthCache(context: AuthContext): AuthSubject | undefined {
  const key = authCacheKey(context);
  const entry = authSubjectCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    authSubjectCache.delete(key);
    return undefined;
  }
  return entry.subject;
}

function writeAuthCache(context: AuthContext, subject: AuthSubject): void {
  const key = authCacheKey(context);
  authSubjectCache.set(key, {
    subject,
    expiresAt: Date.now() + AUTH_SUBJECT_CACHE_TTL_MS,
  });
  if (authSubjectCache.size > AUTH_SUBJECT_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of authSubjectCache) {
      if (now > v.expiresAt) authSubjectCache.delete(k);
    }
  }
}

function resolveSubjectRoles(payload: CurrentUserPayload): string[] {
  const roles = Array.isArray(payload.roles) ? payload.roles.map(String) : [];
  if (payload.is_enterprise_admin && !roles.includes("enterprise_admin")) {
    roles.push("enterprise_admin");
  }
  return roles;
}

// Single-flight registry: concurrent requests carrying the same auth tuple
// share one in-flight MCP lookup instead of each issuing its own
// rainbond_get_current_user. The TTL cache alone only helps after the first
// lookup completes — a page load firing several API calls at once on a cold
// key still produced a burst of identical MCP calls.
const inflightLookups = new Map<string, Promise<AuthSubject>>();

export class AuthSubjectResolver {
  constructor(private readonly mcpClient: McpLike) {}

  async resolveUserJwtSubject(context: AuthContext): Promise<AuthSubject> {
    const cached = readAuthCache(context);
    if (cached) {
      return cached;
    }

    const key = authCacheKey(context);
    const inflight = inflightLookups.get(key);
    if (inflight) {
      return inflight;
    }

    const lookup = this.lookupSubject(context).finally(() => {
      inflightLookups.delete(key);
    });
    inflightLookups.set(key, lookup);
    return lookup;
  }

  private async lookupSubject(context: AuthContext): Promise<AuthSubject> {
    await this.mcpClient.initialize({
      authorization: context.authorization,
      cookie: context.cookie,
      teamName: context.teamName,
      regionName: context.regionName,
    });

    const result = await this.mcpClient.callTool<CurrentUserPayload>(
      MCP_REQUIRED_AUTH_TOOL,
      {}
    );

    if (result.isError || !result.structuredContent?.user_id) {
      throw new Error("Unable to resolve canonical auth subject from Rainbond MCP");
    }

    const subject: AuthSubject = {
      authMode: "user_jwt",
      userId: String(result.structuredContent.user_id),
      username:
        result.structuredContent.nick_name ||
        result.structuredContent.real_name ||
        "",
      enterpriseId: result.structuredContent.enterprise_id,
      tenantId: context.teamName || "",
      teamName: context.teamName,
      sourceSystem: context.sourceSystem,
      roles: resolveSubjectRoles(result.structuredContent),
    };
    writeAuthCache(context, subject);
    return subject;
  }
}
