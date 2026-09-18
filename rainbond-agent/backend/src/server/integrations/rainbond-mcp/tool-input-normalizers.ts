function normalizeString(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  return value.trim().toLowerCase();
}

export function normalizePositiveAppId(value: unknown): number {
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value > 0) {
      return value;
    }
    throw new Error("app_id must be a safe positive integer at the Rainbond Tool boundary");
  }

  if (typeof value === "string") {
    const normalized = value.trim();
    if (/^[1-9]\d*$/.test(normalized)) {
      const parsed = Number(normalized);
      if (Number.isSafeInteger(parsed)) {
        return parsed;
      }
    }
  }

  throw new Error("app_id must be a safe positive integer at the Rainbond Tool boundary");
}

function normalizeComponentPortsInput(
  input: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...input };
  if ("protocol" in next) {
    next.protocol = normalizeString(next.protocol);
  }
  if (Array.isArray(next.ports)) {
    next.ports = next.ports.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return item;
      }
      const portItem = { ...(item as Record<string, unknown>) };
      if ("protocol" in portItem) {
        portItem.protocol = normalizeString(portItem.protocol);
      }
      return portItem;
    });
  }
  return next;
}

export function normalizeRainbondMcpToolInput(
  toolName: string,
  input: Record<string, unknown>
): Record<string, unknown> {
  let normalized = input;
  if (toolName === "rainbond_manage_component_ports") {
    normalized = normalizeComponentPortsInput(input);
  }
  if ("app_id" in normalized) {
    normalized = {
      ...normalized,
      app_id: normalizePositiveAppId(normalized.app_id),
    };
  }
  return normalized;
}
