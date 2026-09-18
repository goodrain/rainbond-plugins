type HeaderValue = string | string[] | undefined;
type HeaderMap = Record<string, HeaderValue>;

function readHeader(headers: HeaderMap, name: string): string {
  // See request-context.ts:readHeader — Node lowercases header names but
  // keeps underscores. The Rainbond UI sends X_TEAM_NAME / X_REGION_NAME
  // via fetch, so a lookup of "x-team-name" misses unless we also try
  // the underscore-substituted form.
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

export interface ConsoleForwardHeaders {
  authorization?: string;
  cookie?: string;
  regionName?: string;
  teamName?: string;
}

export function extractConsoleForwardHeaders(
  headers: HeaderMap
): ConsoleForwardHeaders {
  return {
    authorization: readUserAuthorization(headers),
    cookie: readHeader(headers, "cookie") || undefined,
    regionName: readHeader(headers, "x-region-name") || undefined,
    teamName: readHeader(headers, "x-team-name") || undefined,
  };
}

// Since console commit 509975e9b ("fix: support plugin iframe proxy auth"),
// the console proxy swaps the browser's user JWT out of Authorization into
// X-Original-Authorization and puts its region token in Authorization. When
// X-Original-Authorization is present it is the only header carrying the
// user's GRJWT; the plain Authorization value is a region token and must not
// be treated as user credentials. Older consoles forward the user JWT in
// Authorization verbatim, hence the fallback.
export function readUserAuthorization(headers: HeaderMap): string | undefined {
  return (
    readHeader(headers, "x-original-authorization") ||
    readHeader(headers, "authorization") ||
    undefined
  );
}
