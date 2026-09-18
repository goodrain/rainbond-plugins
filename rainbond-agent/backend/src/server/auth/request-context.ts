import type { RequestActor } from "../../shared/types.js";
import { SHARED_SESSION_TENANT_ID } from "../../shared/session-scope.js";

type HeaderValue = string | string[] | undefined;
type HeaderMap = Record<string, HeaderValue>;

const DEFAULT_REQUEST_ACTOR: RequestActor = {
  tenantId: SHARED_SESSION_TENANT_ID,
  userId: "",
  username: "",
  sourceSystem: "local-client",
  roles: [],
};

function readHeader(headers: HeaderMap, name: string): string {
  // Node's http lower-cases incoming header names but does NOT convert
  // underscores to hyphens. The Rainbond UI sends X_TEAM_NAME /
  // X_REGION_NAME (underscore form) directly via fetch, so a lookup of
  // "x-team-name" against `headers["x_team_name"]` misses them and
  // falls back to defaults — silently flattening every browser caller
  // into the same tenant bucket. Try the canonical hyphen form first,
  // then the underscore-substituted form as fallback.
  const direct = lookup(headers, name);
  if (direct) {
    return direct;
  }
  if (name.includes("-")) {
    return lookup(headers, name.replace(/-/g, "_"));
  }
  return "";
}

function lookup(headers: HeaderMap, name: string): string {
  const value = headers[name];

  if (Array.isArray(value)) {
    return value[0]?.trim() ?? "";
  }

  return typeof value === "string" ? value.trim() : "";
}

function parseRoles(rawRoles: string): string[] {
  if (!rawRoles) {
    return [];
  }

  return rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter(Boolean);
}

export function parseRequestActor(headers: HeaderMap): RequestActor {
  // New consoles (>= 509975e9b) move the user JWT to X-Original-Authorization
  // and repurpose Authorization for the region token — prefer the original
  // header so actor.authorization always carries user credentials.
  const authorization =
    readHeader(headers, "x-original-authorization") ||
    readHeader(headers, "authorization");
  const cookie = readHeader(headers, "cookie");
  // Sessions, runs, events and approvals are all keyed by SHARED_SESSION_TENANT_ID
  // — copilot conversations follow the user, not the team. Real team
  // affinity stays available via tenantName / regionName / forwarded
  // headers / the per-request context payload.
  const tenantId = SHARED_SESSION_TENANT_ID;
  const isBrowserAuthTransport = !!(authorization || cookie);
  const userId = isBrowserAuthTransport
    ? DEFAULT_REQUEST_ACTOR.userId
    : readHeader(headers, "x-copilot-user-id") || DEFAULT_REQUEST_ACTOR.userId;
  const username = isBrowserAuthTransport
    ? DEFAULT_REQUEST_ACTOR.username
    : readHeader(headers, "x-copilot-username") || DEFAULT_REQUEST_ACTOR.username;
  const sourceSystem =
    readHeader(headers, "x-copilot-source-system") ||
    DEFAULT_REQUEST_ACTOR.sourceSystem;

  return {
    tenantId,
    userId,
    username,
    sourceSystem,
    authMode: isBrowserAuthTransport
      ? undefined
      : userId && username
        ? "trusted_headers"
        : undefined,
    authorization: authorization || undefined,
    cookie: cookie || undefined,
    regionName: readHeader(headers, "x-region-name") || undefined,
    roles: parseRoles(readHeader(headers, "x-copilot-roles")),
    displayName:
      readHeader(headers, "x-copilot-display-name") ||
      DEFAULT_REQUEST_ACTOR.displayName,
    tenantName:
      readHeader(headers, "x-copilot-tenant-name") ||
      readHeader(headers, "x-team-name") ||
      DEFAULT_REQUEST_ACTOR.tenantName,
    enterpriseId:
      readHeader(headers, "x-copilot-enterprise-id") ||
      DEFAULT_REQUEST_ACTOR.enterpriseId,
  };
}
