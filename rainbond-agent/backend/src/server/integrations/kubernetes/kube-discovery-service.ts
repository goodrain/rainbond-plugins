import { sanitizeKubeObject } from "./kube-sanitize.js";
import type {
  KubeOperationCredentialProvider,
} from "./kube-operation-service.js";

interface DiscoveryInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  api_group?: string;
  apiGroup?: string;
}

interface QueryInput extends DiscoveryInput {
  group_version?: string;
  groupVersion?: string;
  resource?: string;
  namespace?: string;
  name?: string;
  label_selector?: string;
  labelSelector?: string;
  field_selector?: string;
  fieldSelector?: string;
  limit?: number;
  continue_token?: string;
  continueToken?: string;
}

interface ApiResourceRecord {
  group_version: string;
  resource: string;
  kind: string;
  namespaced: boolean;
  verbs: string[];
  sensitivity: "normal" | "metadata_only" | "denied";
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DENIED_RESOURCES = new Set([
  "serviceaccounts/token",
  "pods/attach",
  "pods/exec",
  "pods/portforward",
  "services/proxy",
]);

export class KubeDiscoveryService {
  constructor(private readonly options: {
    credentialProvider: KubeOperationCredentialProvider;
  }) {}

  async discoverApiResources(input: DiscoveryInput): Promise<{
    context_id: string;
    resources: ApiResourceRecord[];
    unavailable_group_versions: string[];
  }> {
    const contextId = requireContextId(input);
    const client = await this.options.credentialProvider.getClient(contextId);
    const requestedGroup = readString(input.api_group, input.apiGroup);
    const groupVersions: string[] = [];
    if (!requestedGroup || requestedGroup === "core") {
      const core = asRecord(await client.request("GET", "/api"));
      for (const version of asStringArray(core.versions)) {
        groupVersions.push(version);
      }
    }
    const groups = asRecord(await client.request("GET", "/apis"));
    for (const item of asArray(groups.groups)) {
      const group = asRecord(item);
      const name = readString(group.name);
      if (requestedGroup && requestedGroup !== name) continue;
      const preferred = asRecord(group.preferredVersion);
      const preferredVersion = readString(preferred.groupVersion);
      if (preferredVersion) groupVersions.push(preferredVersion);
    }

    const resources: ApiResourceRecord[] = [];
    const unavailable: string[] = [];
    for (const groupVersion of [...new Set(groupVersions)]) {
      try {
        const list = asRecord(
          await client.request("GET", apiResourceListPath(groupVersion))
        );
        for (const raw of asArray(list.resources)) {
          const resource = normalizeDiscoveredResource(groupVersion, raw);
          if (resource) resources.push(resource);
        }
      } catch {
        unavailable.push(groupVersion);
      }
    }
    return {
      context_id: client.contextId,
      resources,
      unavailable_group_versions: unavailable,
    };
  }

  async queryResources(input: QueryInput): Promise<Record<string, unknown>> {
    const contextId = requireContextId(input);
    const groupVersion = requireGroupVersion(
      input.group_version || input.groupVersion
    );
    const resourceName = requireSafeSegment(input.resource, "resource");
    const namespace = optionalSafeSegment(input.namespace, "namespace");
    const name = optionalSafeSegment(input.name, "name");
    const normalizedResource = resourceName.toLowerCase();
    if (DENIED_RESOURCES.has(normalizedResource) || normalizedResource.includes("/")) {
      throw new Error("invalid or denied Kubernetes resource");
    }
    const client = await this.options.credentialProvider.getClient(contextId);
    const discovery = asRecord(
      await client.request("GET", apiResourceListPath(groupVersion))
    );
    const apiResource = asArray(discovery.resources)
      .map((item) => normalizeDiscoveredResource(groupVersion, item))
      .find((item) => item?.resource === normalizedResource);
    if (!apiResource || apiResource.sensitivity === "denied") {
      throw new Error("Kubernetes resource is not discoverable or is denied");
    }
    const requiredVerb = name ? "get" : "list";
    if (!apiResource.verbs.includes(requiredVerb)) {
      throw new Error(`Kubernetes resource does not support ${requiredVerb}`);
    }
    if (name && apiResource.namespaced && !namespace) {
      throw new Error("namespace is required for a namespaced resource");
    }
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 100));
    const query = new URLSearchParams();
    if (!name) query.set("limit", String(limit));
    const labelSelector = readString(input.label_selector, input.labelSelector);
    const fieldSelector = readString(input.field_selector, input.fieldSelector);
    const continueToken = readString(input.continue_token, input.continueToken);
    if (labelSelector) query.set("labelSelector", labelSelector);
    if (fieldSelector) query.set("fieldSelector", fieldSelector);
    if (continueToken) query.set("continue", continueToken);
    const base = buildResourcePath(groupVersion, apiResource, namespace, name);
    const path = query.size > 0 ? `${base}?${query.toString()}` : base;
    const raw = await client.request("GET", path);
    const record = asRecord(raw);
    const rawItems = Array.isArray(record.items) ? record.items : [raw];
    const items = rawItems.slice(0, limit).map((item) =>
      sanitizeDiscoveredObject(item, apiResource)
    );
    const metadata = asRecord(record.metadata);
    return {
      context_id: client.contextId,
      group_version: groupVersion,
      resource: apiResource.resource,
      kind: apiResource.kind,
      namespace: namespace || (apiResource.namespaced ? "all" : undefined),
      items,
      continue: readString(metadata.continue) || "",
      truncated: rawItems.length > limit,
    };
  }
}

function normalizeDiscoveredResource(
  groupVersion: string,
  value: unknown
): ApiResourceRecord | null {
  const item = asRecord(value);
  const resource = readString(item.name)?.toLowerCase();
  const kind = readString(item.kind);
  if (!resource || !kind || resource.includes("/")) return null;
  const sensitivity = resource === "secrets"
    ? "metadata_only"
    : DENIED_RESOURCES.has(resource)
      ? "denied"
      : "normal";
  return {
    group_version: groupVersion,
    resource,
    kind,
    namespaced: item.namespaced === true,
    verbs: asStringArray(item.verbs),
    sensitivity,
  };
}

function sanitizeDiscoveredObject(
  value: unknown,
  resource: ApiResourceRecord
): unknown {
  const item = asRecord(value);
  if (resource.sensitivity === "metadata_only") {
    return sanitizeKubeObject({
      apiVersion: item.apiVersion,
      kind: item.kind,
      metadata: item.metadata,
      type: item.type,
      data_keys: Object.keys(asRecord(item.data)).sort(),
    });
  }
  if (resource.resource === "configmaps") {
    const data = asRecord(item.data);
    return sanitizeKubeObject({
      ...item,
      data: undefined,
      binaryData: undefined,
      data_keys: Object.keys(data).sort(),
      data_size_bytes: Buffer.byteLength(JSON.stringify(data)),
    });
  }
  return sanitizeKubeObject(item);
}

function apiResourceListPath(groupVersion: string): string {
  return groupVersion === "v1"
    ? "/api/v1"
    : `/apis/${groupVersion.split("/").map(encodeURIComponent).join("/")}`;
}

function buildResourcePath(
  groupVersion: string,
  resource: ApiResourceRecord,
  namespace?: string,
  name?: string
): string {
  const prefix = apiResourceListPath(groupVersion);
  const collection = resource.namespaced && namespace
    ? `${prefix}/namespaces/${encodeURIComponent(namespace)}/${resource.resource}`
    : `${prefix}/${resource.resource}`;
  return name ? `${collection}/${encodeURIComponent(name)}` : collection;
}

function requireContextId(input: DiscoveryInput): string {
  const value = readString(
    input.context_id,
    input.contextId,
    input.region_name,
    input.regionName
  );
  if (!value) throw new Error("context_id or region_name is required");
  return value;
}

function requireGroupVersion(value: unknown): string {
  const groupVersion = readString(value);
  if (!groupVersion) throw new Error("group_version is required");
  const parts = groupVersion.split("/");
  if (parts.length > 2 || parts.some((part) => !SAFE_SEGMENT.test(part))) {
    throw new Error("invalid group_version");
  }
  return groupVersion;
}

function requireSafeSegment(value: unknown, field: string): string {
  const segment = readString(value);
  if (!segment || !SAFE_SEGMENT.test(segment)) throw new Error(`invalid ${field}`);
  return segment;
}

function optionalSafeSegment(value: unknown, field: string): string | undefined {
  const segment = readString(value);
  if (!segment) return undefined;
  if (!SAFE_SEGMENT.test(segment)) throw new Error(`invalid ${field}`);
  return segment;
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asStringArray(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

function readString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}
