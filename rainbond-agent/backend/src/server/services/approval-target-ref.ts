export type ApprovalTargetRef =
  | { kind: "service"; id: string }
  | { kind: "app"; id: string }
  | { kind: "team"; id: string }
  | null;

const SERVICE_KEYS = ["service_id", "serviceId"] as const;
const APP_KEYS = ["app_id", "appID", "appId"] as const;
const TEAM_KEYS = ["team_name", "tenantName", "teamName"] as const;

function pickStringField(
  source: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
}

export function extractTargetRef(args: unknown): ApprovalTargetRef {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return null;
  }
  const record = args as Record<string, unknown>;

  const serviceId = pickStringField(record, SERVICE_KEYS);
  if (serviceId) return { kind: "service", id: serviceId };

  const appId = pickStringField(record, APP_KEYS);
  if (appId) return { kind: "app", id: appId };

  const teamId = pickStringField(record, TEAM_KEYS);
  if (teamId) return { kind: "team", id: teamId };

  return null;
}
