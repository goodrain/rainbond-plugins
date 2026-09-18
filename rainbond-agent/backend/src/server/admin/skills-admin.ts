import type { ResolvedSkillSource } from "../skills/skill-source.js";

export interface SkillAdminReloadResult {
  from: ResolvedSkillSource;
  to: ResolvedSkillSource;
  durationMs: number;
}

export interface SkillAdminCurrent {
  source: ResolvedSkillSource;
  loadedAt: Date;
}

export interface SkillAdminRouteContext {
  method: string;
  pathname: string;
  /** Token parsed from `Authorization: Bearer <token>`, or null if missing. */
  bearerToken: string | null;
  /** Parsed JSON body, or null for empty/no-body. */
  body: unknown;
  /**
   * Configured admin token (env RAINAGENT_ADMIN_TOKEN). When null/empty,
   * admin routes are completely unregistered (handled=false → 404).
   */
  adminToken: string | null;
  reloadFn: (opts: { sha?: string }) => Promise<SkillAdminReloadResult>;
  getCurrentFn: () => SkillAdminCurrent;
}

export interface SkillAdminRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
}

const ADMIN_PREFIX = "/admin/skills/";

export async function routeSkillAdmin(
  ctx: SkillAdminRouteContext
): Promise<SkillAdminRouteResult> {
  if (!ctx.pathname.startsWith(ADMIN_PREFIX)) {
    return { handled: false };
  }

  // Admin endpoint completely disabled when no token configured.
  // Returning handled=false makes the upstream router fall through to 404 —
  // attackers cannot distinguish "endpoint disabled" from "endpoint absent".
  if (!ctx.adminToken) {
    return { handled: false };
  }

  if (ctx.bearerToken !== ctx.adminToken) {
    return {
      handled: true,
      status: 401,
      payload: { error: { message: "invalid admin token" } },
    };
  }

  const subPath = ctx.pathname.slice(ADMIN_PREFIX.length);
  if (subPath === "version") {
    if (ctx.method !== "GET") {
      return methodNotAllowed();
    }
    const current = ctx.getCurrentFn();
    return {
      handled: true,
      status: 200,
      payload: serializeCurrent(current),
    };
  }

  if (subPath === "reload") {
    if (ctx.method !== "POST") {
      return methodNotAllowed();
    }
    const sha = extractSha(ctx.body);
    try {
      const result = await ctx.reloadFn(sha ? { sha } : {});
      return {
        handled: true,
        status: 200,
        payload: {
          from: result.from,
          to: result.to,
          duration_ms: result.durationMs,
        },
      };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: {
          error: {
            message: err instanceof Error ? err.message : String(err),
          },
        },
      };
    }
  }

  return { handled: true, status: 404, payload: { error: { message: "unknown admin sub-path" } } };
}

function methodNotAllowed(): SkillAdminRouteResult {
  return {
    handled: true,
    status: 405,
    payload: { error: { message: "method not allowed" } },
  };
}

function extractSha(body: unknown): string | undefined {
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const sha = (body as { sha?: unknown }).sha;
  if (typeof sha === "string" && sha.trim()) {
    return sha.trim();
  }
  return undefined;
}

function serializeCurrent(current: SkillAdminCurrent) {
  return {
    sha: current.source.sha,
    channel: current.source.channel,
    source: current.source.source,
    profile: current.source.profile,
    root_dir: current.source.rootDir,
    loaded_at: current.loadedAt.toISOString(),
  };
}
