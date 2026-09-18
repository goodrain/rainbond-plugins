export type MutationNavigationRef =
  | {
      kind: "service";
      team_name?: string;
      region_name?: string;
      app_id?: string | number;
      service_id?: string;
      service_alias?: string;
      service_cname?: string;
      operation?: string;
    }
  | {
      kind: "app";
      team_name?: string;
      region_name?: string;
      app_id?: string | number;
    }
  | {
      kind: "team";
      team_name?: string;
      region_name?: string;
    }
  | null;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function pickValue(
  source: Record<string, unknown>,
  keys: readonly string[]
): unknown {
  for (const key of keys) {
    if (
      Object.prototype.hasOwnProperty.call(source, key) &&
      source[key] !== undefined &&
      source[key] !== null &&
      source[key] !== ""
    ) {
      return source[key];
    }
  }
  return undefined;
}

function pickString(
  source: Record<string, unknown>,
  keys: readonly string[]
): string | undefined {
  const value = pickValue(source, keys);
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return undefined;
}

function pickStringOrNumber(
  source: Record<string, unknown>,
  keys: readonly string[]
): string | number | undefined {
  const value = pickValue(source, keys);
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function pickFirstItem(source: Record<string, unknown>): Record<string, unknown> | null {
  return Array.isArray(source.items) && source.items.length > 0
    ? asRecord(source.items[0])
    : null;
}

function extractAppId(source: Record<string, unknown>): string | number | undefined {
  const nestedApp = asRecord(source.app);
  const targetApp = asRecord(source.target_app);
  return (
    pickStringOrNumber(source, ["app_id", "appId", "ID", "target_app_id"]) ||
    (nestedApp && pickStringOrNumber(nestedApp, ["app_id", "appId", "ID"])) ||
    (targetApp && pickStringOrNumber(targetApp, ["app_id", "appId", "ID"])) ||
    undefined
  );
}

function extractServiceId(source: Record<string, unknown>): string | undefined {
  const nestedService = asRecord(source.service);
  const firstItem = pickFirstItem(source);
  return (
    pickString(source, ["service_id", "serviceId", "component_id"]) ||
    (nestedService &&
      pickString(nestedService, ["service_id", "serviceId", "component_id"])) ||
    (firstItem &&
      pickString(firstItem, ["service_id", "serviceId", "component_id"])) ||
    undefined
  );
}

function extractServiceAlias(source: Record<string, unknown>): string | undefined {
  const nestedService = asRecord(source.service);
  const firstItem = pickFirstItem(source);
  return (
    pickString(source, ["service_alias", "serviceAlias", "component_alias"]) ||
    (nestedService &&
      pickString(nestedService, ["service_alias", "serviceAlias", "component_alias"])) ||
    (firstItem &&
      pickString(firstItem, [
        "service_alias",
        "serviceAlias",
        "component_alias",
        "dep_app_alias",
      ])) ||
    undefined
  );
}

function extractServiceCname(source: Record<string, unknown>): string | undefined {
  const nestedService = asRecord(source.service);
  return (
    pickString(source, ["service_cname", "serviceCname", "component_name"]) ||
    (nestedService &&
      pickString(nestedService, ["service_cname", "serviceCname", "component_name"])) ||
    undefined
  );
}

function buildTeamRef(source: Record<string, unknown>): MutationNavigationRef {
  const team_name = pickString(source, ["team_name", "teamName"]);
  if (!team_name) {
    return null;
  }
  return {
    kind: "team",
    team_name,
    region_name: pickString(source, ["region_name", "regionName"]),
  };
}

function buildAppRef(
  source: Record<string, unknown>,
  app_id?: string | number
): MutationNavigationRef {
  const team_name = pickString(source, ["team_name", "teamName"]);
  const region_name = pickString(source, ["region_name", "regionName"]);
  const resolvedAppId =
    app_id !== undefined ? app_id : pickStringOrNumber(source, ["app_id", "appId"]);
  if (!team_name || !region_name || resolvedAppId === undefined) {
    return null;
  }
  return {
    kind: "app",
    team_name,
    region_name,
    app_id: resolvedAppId,
  };
}

function buildServiceRef(
  source: Record<string, unknown>,
  overrides: Record<string, unknown> = {}
): MutationNavigationRef {
  const merged = { ...source, ...overrides };
  const team_name = pickString(merged, ["team_name", "teamName"]);
  const region_name = pickString(merged, ["region_name", "regionName"]);
  const app_id = pickStringOrNumber(merged, ["app_id", "appId"]);
  const service_id = pickString(merged, ["service_id", "serviceId", "component_id"]);
  const service_alias = pickString(merged, [
    "service_alias",
    "serviceAlias",
    "component_alias",
  ]);
  const service_cname = pickString(merged, [
    "service_cname",
    "serviceCname",
    "component_name",
  ]);
  const operation = pickString(merged, ["operation", "action"]);
  if (!team_name || !region_name || app_id === undefined) {
    return null;
  }
  if (!service_id && !service_alias) {
    return null;
  }
  return {
    kind: "service",
    team_name,
    region_name,
    app_id,
    ...(service_id ? { service_id } : {}),
    ...(service_alias ? { service_alias } : {}),
    ...(service_cname ? { service_cname } : {}),
    ...(operation ? { operation } : {}),
  };
}

export function extractTargetRef(args: unknown): MutationNavigationRef {
  const record = asRecord(args);
  if (!record) {
    return null;
  }

  const serviceRef = buildServiceRef(record);
  if (serviceRef) {
    return serviceRef;
  }

  const appRef = buildAppRef(record);
  if (appRef) {
    return appRef;
  }

  return buildTeamRef(record);
}

function buildResultRefForCreatedApp(
  argsRecord: Record<string, unknown>,
  outputRecord: Record<string, unknown>
): MutationNavigationRef {
  return buildAppRef(argsRecord, extractAppId(outputRecord));
}

function buildResultRefForCreatedComponent(
  argsRecord: Record<string, unknown>,
  outputRecord: Record<string, unknown>
): MutationNavigationRef {
  return buildServiceRef(argsRecord, {
    app_id: extractAppId(outputRecord) ?? pickStringOrNumber(argsRecord, ["app_id", "appId"]),
    service_id:
      extractServiceId(outputRecord) ??
      pickString(argsRecord, ["service_id", "serviceId"]),
    service_alias:
      extractServiceAlias(outputRecord) ??
      pickString(argsRecord, ["service_alias", "serviceAlias"]),
    service_cname:
      extractServiceCname(outputRecord) ??
      pickString(argsRecord, ["service_cname", "serviceCname"]),
  });
}

export function extractResultRef(
  toolName: string,
  args: unknown,
  output: unknown
): MutationNavigationRef {
  const argsRecord = asRecord(args);
  const outputRecord = asRecord(output);
  if (!argsRecord) {
    return null;
  }

  switch (toolName) {
    case "rainbond_delete_component":
      return buildAppRef(
        argsRecord,
        (outputRecord && extractAppId(outputRecord)) ||
          pickStringOrNumber(argsRecord, ["app_id", "appId"])
      );
    case "rainbond_delete_app":
      return buildTeamRef(argsRecord);
    case "rainbond_create_app":
    case "rainbond_create_app_from_yaml":
    case "rainbond_create_app_from_snapshot_version":
      return outputRecord
        ? buildResultRefForCreatedApp(argsRecord, outputRecord)
        : null;
    case "rainbond_create_component":
    case "rainbond_create_component_from_image":
    case "rainbond_create_component_from_source":
    case "rainbond_create_component_from_package":
    case "rainbond_create_component_from_local_package":
      return outputRecord
        ? buildResultRefForCreatedComponent(argsRecord, outputRecord)
        : null;
    default:
      return extractTargetRef(argsRecord);
  }
}

export function attachResultRefToToolOutput(
  toolName: string,
  args: unknown,
  output: {
    isError: boolean;
    structuredContent?: unknown;
  }
): {
  isError: boolean;
  structuredContent?: unknown;
} {
  if (!output || output.isError) {
    return output;
  }

  const structuredContent = asRecord(output.structuredContent);
  if (!structuredContent) {
    return output;
  }

  const resultRef = extractResultRef(toolName, args, structuredContent);
  if (!resultRef) {
    return output;
  }

  return {
    ...output,
    structuredContent: {
      ...structuredContent,
      result_ref: resultRef,
    },
  };
}
