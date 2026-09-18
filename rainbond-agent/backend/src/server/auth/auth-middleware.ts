import type { RequestActor } from "../../shared/types.js";
import { SHARED_SESSION_TENANT_ID } from "../../shared/session-scope.js";
import type { AuthContext, AuthSubject } from "./auth-context.js";
import { extractConsoleForwardHeaders } from "./console-request-headers.js";
import { parseRequestActor } from "./request-context.js";

export interface RequestWithHeaders {
  headers: Record<string, string | string[] | undefined>;
}

export interface RequestWithActor extends RequestWithHeaders {
  actor: RequestActor;
}

export interface AuthSubjectResolverLike {
  resolveUserJwtSubject(context: AuthContext): Promise<AuthSubject>;
}

export function getRequestActor(request: RequestWithHeaders): RequestActor {
  return parseRequestActor(request.headers);
}

export async function resolveRequestActor<T extends RequestWithHeaders>(
  request: T,
  resolver?: AuthSubjectResolverLike
): Promise<T & { actor: RequestActor }> {
  const actor = getRequestActor(request);

  if (actor.userId && actor.username) {
    return {
      ...request,
      actor,
    };
  }

  const forwarded = extractConsoleForwardHeaders(request.headers);
  // The console MCP endpoint accepts the user JWT from either the
  // Authorization header or the auth cookie, and new consoles
  // (>= 509975e9b) may deliver only one of the two to the plugin backend
  // (the user JWT arrives via X-Original-Authorization while Cookie may be
  // absent, or vice versa). Resolve with whatever credential is present
  // instead of requiring both — the resolver fails with a clear error if
  // the credentials are insufficient.
  const hasUserJwtTransport = !!(forwarded.authorization || forwarded.cookie);

  if (hasUserJwtTransport && resolver) {
    const subject = await resolver.resolveUserJwtSubject({
      mode: "user_jwt",
      authorization: forwarded.authorization,
      cookie: forwarded.cookie,
      teamName: forwarded.teamName,
      regionName: forwarded.regionName,
      sourceSystem: actor.sourceSystem,
    });

    return {
      ...request,
      actor: {
        // Always SHARED_SESSION_TENANT_ID — see src/shared/session-scope.ts.
        // subject.tenantId / actor.tenantId still carry the team name in
        // upstream callers' eyes but copilot pins persistence to a
        // user-scoped bucket.
        tenantId: SHARED_SESSION_TENANT_ID,
        userId: subject.userId,
        username: subject.username,
        sourceSystem: subject.sourceSystem || actor.sourceSystem,
        authMode: subject.authMode,
        authorization: forwarded.authorization,
        cookie: forwarded.cookie,
        regionName: forwarded.regionName || actor.regionName,
        roles: subject.roles,
        tenantName: subject.teamName || forwarded.teamName || actor.tenantName,
        enterpriseId: subject.enterpriseId,
      },
    };
  }

  return {
    ...request,
    actor,
  };
}

export function withRequestActor<T extends RequestWithHeaders>(
  request: T
): T & { actor: RequestActor } {
  return {
    ...request,
    actor: getRequestActor(request),
  };
}
