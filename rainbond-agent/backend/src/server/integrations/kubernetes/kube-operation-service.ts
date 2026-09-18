import { sanitizeKubeError, sanitizeKubeObject } from "./kube-sanitize.js";
import { KubeDiagnosticService } from "./kube-diagnostic-service.js";
import { KubeDiscoveryService } from "./kube-discovery-service.js";
import { KubeObservationService } from "./kube-observation-service.js";
import { KubeRepairService } from "./kube-repair-service.js";
import { KubeExecDiagnosticService } from "./kube-exec-diagnostic-service.js";
import type { CallToolOptions } from "../rainbond-mcp/client.js";

export interface KubeRestClient {
  contextId: string;
  defaultNamespace?: string;
  request(
    method: string,
    path: string,
    body?: unknown,
    contentType?: string
  ): Promise<unknown>;
  execDiagnosticCommand?(input: KubeExecCommandInput): Promise<KubeExecCommandResult>;
}

export interface KubeExecCommandInput {
  namespace: string;
  pod: string;
  container: string;
  command: string[];
  timeoutMs: number;
  maxBytes: number;
}

export interface KubeExecCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  truncated: boolean;
}

export interface KubeOperationCredentialProvider {
  getClient(contextId: string): Promise<KubeRestClient>;
}

export interface KubeOperationServiceOptions {
  credentialProvider: KubeOperationCredentialProvider;
}

type ResourceScope = "namespaced" | "cluster";

interface ResourceMapping {
  apiPrefix: string;
  resource: string;
  canonicalKind: string;
  scope: ResourceScope;
  restartable?: boolean;
  scalable?: boolean;
}

const RESOURCE_MAP: Record<string, ResourceMapping> = {
  pod: { apiPrefix: "/api/v1", resource: "pods", canonicalKind: "Pod", scope: "namespaced" },
  pods: { apiPrefix: "/api/v1", resource: "pods", canonicalKind: "Pod", scope: "namespaced" },
  service: { apiPrefix: "/api/v1", resource: "services", canonicalKind: "Service", scope: "namespaced" },
  services: { apiPrefix: "/api/v1", resource: "services", canonicalKind: "Service", scope: "namespaced" },
  event: { apiPrefix: "/api/v1", resource: "events", canonicalKind: "Event", scope: "namespaced" },
  events: { apiPrefix: "/api/v1", resource: "events", canonicalKind: "Event", scope: "namespaced" },
  configmap: { apiPrefix: "/api/v1", resource: "configmaps", canonicalKind: "ConfigMap", scope: "namespaced" },
  configmaps: { apiPrefix: "/api/v1", resource: "configmaps", canonicalKind: "ConfigMap", scope: "namespaced" },
  secret: { apiPrefix: "/api/v1", resource: "secrets", canonicalKind: "Secret", scope: "namespaced" },
  secrets: { apiPrefix: "/api/v1", resource: "secrets", canonicalKind: "Secret", scope: "namespaced" },
  ingress: { apiPrefix: "/apis/networking.k8s.io/v1", resource: "ingresses", canonicalKind: "Ingress", scope: "namespaced" },
  ingresses: { apiPrefix: "/apis/networking.k8s.io/v1", resource: "ingresses", canonicalKind: "Ingress", scope: "namespaced" },
  deployment: { apiPrefix: "/apis/apps/v1", resource: "deployments", canonicalKind: "Deployment", scope: "namespaced", restartable: true, scalable: true },
  deployments: { apiPrefix: "/apis/apps/v1", resource: "deployments", canonicalKind: "Deployment", scope: "namespaced", restartable: true, scalable: true },
  statefulset: { apiPrefix: "/apis/apps/v1", resource: "statefulsets", canonicalKind: "StatefulSet", scope: "namespaced", restartable: true, scalable: true },
  statefulsets: { apiPrefix: "/apis/apps/v1", resource: "statefulsets", canonicalKind: "StatefulSet", scope: "namespaced", restartable: true, scalable: true },
  daemonset: { apiPrefix: "/apis/apps/v1", resource: "daemonsets", canonicalKind: "DaemonSet", scope: "namespaced", restartable: true },
  daemonsets: { apiPrefix: "/apis/apps/v1", resource: "daemonsets", canonicalKind: "DaemonSet", scope: "namespaced", restartable: true },
};

interface BaseInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  namespace?: string;
  kind?: string;
  name?: string;
}

export interface ListResourcesInput extends BaseInput {
  selector?: string;
  limit?: number;
}

export interface GetLogsInput extends BaseInput {
  container?: string;
  tail_lines?: number;
  tailLines?: number;
  previous?: boolean;
  since_seconds?: number;
  sinceSeconds?: number;
  timestamps?: boolean;
  max_bytes?: number;
  maxBytes?: number;
}

export interface PatchResourceInput extends BaseInput {
  patch?: Record<string, unknown>;
  patch_type?: "merge" | "strategic";
  patchType?: "merge" | "strategic";
}

export interface CreateResourceInput extends Omit<BaseInput, "kind" | "name"> {
  manifest?: Record<string, unknown>;
}

export interface ScaleWorkloadInput extends BaseInput {
  replicas?: number;
}

const CREATE_ALLOWED_KINDS = new Set(["Pod", "Deployment", "ConfigMap"]);
const PATCH_DENIED_KINDS = new Set(["Secret"]);
const SENSITIVE_PATCH_KEY_PATTERN =
  /token|password|passwd|secret|kubeconfig|authorization|certificate|private[-_]?key|client[-_]?key|serviceaccount/i;

export class KubeOperationService {
  private readonly discoveryService: KubeDiscoveryService;
  private readonly diagnosticService: KubeDiagnosticService;
  private readonly observationService: KubeObservationService;
  private readonly repairService: KubeRepairService;
  private readonly execDiagnosticService: KubeExecDiagnosticService;

  constructor(private readonly options: KubeOperationServiceOptions) {
    this.discoveryService = new KubeDiscoveryService(options);
    this.diagnosticService = new KubeDiagnosticService(options);
    this.observationService = new KubeObservationService(options);
    this.repairService = new KubeRepairService(options);
    this.execDiagnosticService = new KubeExecDiagnosticService(options);
  }

  async listResources(input: ListResourcesInput): Promise<Record<string, unknown>> {
    const contextId = requireString(
      input.context_id || input.contextId || input.region_name || input.regionName,
      "context_id or region_name"
    );
    const mapping = resolveMapping(requireString(input.kind, "kind"));
    const client = await this.options.credentialProvider.getClient(contextId);
    const namespace = normalizeListNamespace(input.namespace);
    const targetNamespace = input.name && !namespace ? client.defaultNamespace || "" : namespace;
    const query = new URLSearchParams();
    if (input.selector) query.set("labelSelector", input.selector);
    if (input.limit && Number.isFinite(input.limit)) {
      query.set("limit", String(input.limit));
    }
    const basePath =
      mapping.scope === "namespaced" && !targetNamespace && !input.name
        ? this.allNamespacesResourcePath(mapping)
        : this.resourcePath(mapping, targetNamespace, input.name);
    const path = query.toString() ? `${basePath}?${query.toString()}` : basePath;
    const raw = await client.request("GET", path);
    const rawRecord = (raw || {}) as Record<string, any>;
    const responseMetadata = rawRecord.metadata || {};
    const continuation =
      typeof responseMetadata.continue === "string"
        ? responseMetadata.continue
        : "";
    const resourceVersion =
      typeof responseMetadata.resourceVersion === "string" &&
      responseMetadata.resourceVersion
        ? responseMetadata.resourceVersion
        : "unknown";
    const baseBatchId = [
      "kube-list",
      client.contextId,
      mapping.canonicalKind,
      targetNamespace || "all",
      input.selector || "*",
      resourceVersion,
    ].join(":");
    const items = Array.isArray((raw as { items?: unknown[] }).items)
      ? ((raw as { items: unknown[] }).items || [])
      : raw
        ? [raw]
        : [];
    const rawSummaryMetrics = items.flatMap((item) =>
      toResourceSummaryMetrics(item, mapping.canonicalKind, client.contextId)
    );
    const batchMetricKeys = summaryMetricKeysForKind(mapping.canonicalKind);
    const subjectCount = items.length;
    const summaryBatches = batchMetricKeys.map((metricKey) => {
      const observedSubjectCount = rawSummaryMetrics.filter(
        (metric) => metric.metric_key === metricKey
      ).length;
      const batchComplete =
        continuation.length === 0 && observedSubjectCount === subjectCount;
      return {
        evidence_kind: "batch",
        metric_key: metricKey,
        batch_id: `${baseBatchId}:${metricKey}`,
        batch_complete: batchComplete,
        batch_metric_keys: [metricKey],
        subject_count: subjectCount,
        observed_subject_count: observedSubjectCount,
        continue: continuation,
        scope: {
          cluster: client.contextId,
          kind: mapping.canonicalKind,
          namespace: targetNamespace || "all",
          ...(input.selector ? { selector: input.selector } : {}),
        },
      };
    });
    const batchesByMetricKey = new Map(
      summaryBatches.map((batch) => [batch.metric_key, batch] as const)
    );
    const summaryMetrics = rawSummaryMetrics.map((metric) => {
      const batch = batchesByMetricKey.get(String(metric.metric_key || metric.field));
      return {
        ...metric,
        ...(batch
          ? {
              batch_id: batch.batch_id,
              batch_complete: batch.batch_complete,
              subject_count: batch.subject_count,
              observed_subject_count: batch.observed_subject_count,
            }
          : {}),
        continue: continuation,
      };
    });
    return {
      context_id: client.contextId,
      namespace: targetNamespace || "all",
      kind: mapping.canonicalKind,
      items: items.map(toResourceSummary),
      continue: continuation,
      summary_metrics: summaryMetrics,
      summary_metrics_batch: summaryBatches,
      summary_batches: summaryBatches,
    };
  }

  async getLogs(input: GetLogsInput): Promise<Record<string, unknown>> {
    const { client, namespace } = await this.resolveTarget({
      ...input,
      kind: "Pod",
    });
    const name = requireString(input.name, "name");
    const query = new URLSearchParams();
    if (input.container) query.set("container", input.container);
    query.set("tailLines", String(input.tail_lines ?? input.tailLines ?? 200));
    if (input.previous === true) query.set("previous", "true");
    const sinceSeconds = input.since_seconds ?? input.sinceSeconds;
    if (Number.isInteger(sinceSeconds) && Number(sinceSeconds) > 0) {
      query.set("sinceSeconds", String(sinceSeconds));
    }
    if (input.timestamps === true) query.set("timestamps", "true");
    const output = await client.request(
      "GET",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(
        name
      )}/log?${query.toString()}`
    );
    return {
      context_id: client.contextId,
      namespace,
      pod: name,
      logs: sanitizeKubeObject(
        truncateTextOutput(output, input.max_bytes ?? input.maxBytes ?? 131072)
      ),
    };
  }

  async describeResource(input: BaseInput): Promise<Record<string, unknown>> {
    const { client, mapping, namespace } = await this.resolveTarget(input);
    const name = requireString(input.name, "name");
    const object = await client.request("GET", this.resourcePath(mapping, namespace, name));
    const events = await client.request(
      "GET",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/events?fieldSelector=${encodeURIComponent(
        `involvedObject.kind=${mapping.canonicalKind},involvedObject.name=${name}`
      )}`
    );
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      object: sanitizeKubeObject(object),
      events: sanitizeKubeObject(events),
      summary_metrics: toResourceSummaryMetrics(
        object,
        mapping.canonicalKind,
        client.contextId
      ),
    };
  }

  async restartWorkload(input: BaseInput): Promise<Record<string, unknown>> {
    const { client, mapping, namespace } = await this.resolveTarget(input);
    if (!mapping.restartable) {
      throw new Error(`Kubernetes kind is not restartable: ${mapping.canonicalKind}`);
    }
    const name = requireString(input.name, "name");
    const restartedAt = new Date().toISOString();
    const patch = {
      spec: {
        template: {
          metadata: {
            annotations: {
              "kubectl.kubernetes.io/restartedAt": restartedAt,
            },
          },
        },
      },
    };
    const output = await client.request(
      "PATCH",
      this.resourcePath(mapping, namespace, name),
      patch,
      "application/strategic-merge-patch+json"
    );
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      restarted_at: restartedAt,
      summary_metrics: [
        {
          subject: "resource",
          field: "operation.status",
          value: "success",
          message: `${mapping.canonicalKind}/${name} 重启操作已提交`,
        },
      ],
      output_summary: sanitizeKubeObject(output),
    };
  }

  async scaleWorkload(input: ScaleWorkloadInput): Promise<Record<string, unknown>> {
    const { client, mapping, namespace } = await this.resolveTarget(input);
    if (!mapping.scalable) {
      throw new Error(`Kubernetes kind is not scalable: ${mapping.canonicalKind}`);
    }
    const name = requireString(input.name, "name");
    const replicas = Number(input.replicas);
    if (!Number.isInteger(replicas) || replicas < 0) {
      throw new Error("replicas must be a non-negative integer");
    }
    const output = await client.request(
      "PATCH",
      `${this.resourcePath(mapping, namespace, name)}/scale`,
      { spec: { replicas } },
      "application/merge-patch+json"
    );
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      replicas,
      summary_metrics: [
        {
          subject: "workload",
          field: "workload.desired_replicas",
          value: replicas,
          message: `${mapping.canonicalKind}/${name} 期望副本数为 ${replicas}`,
        },
        {
          subject: "resource",
          field: "operation.status",
          value: "success",
          message: `${mapping.canonicalKind}/${name} 扩缩容操作已提交`,
        },
      ],
      output_summary: sanitizeKubeObject(output),
    };
  }

  async patchResource(input: PatchResourceInput): Promise<Record<string, unknown>> {
    const { client, mapping, namespace } = await this.resolveTarget(input);
    const name = requireString(input.name, "name");
    const patch = input.patch;
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("patch must be an object");
    }
    if (PATCH_DENIED_KINDS.has(mapping.canonicalKind)) {
      throw new Error(
        `Kubernetes patch kind is not allowed: ${mapping.canonicalKind}`
      );
    }
    if (containsSensitivePatchKey(patch)) {
      throw new Error("Kubernetes patch contains sensitive credential fields");
    }
    if (
      ["Pod", "Deployment", "StatefulSet", "DaemonSet"].includes(
        mapping.canonicalKind
      ) && containsUnsafeWorkloadSetting(patch)
    ) {
      throw new Error("unsafe Kubernetes workload settings are not allowed");
    }
    const patchType = input.patch_type || input.patchType || "merge";
    const output = await client.request(
      "PATCH",
      this.resourcePath(mapping, namespace, name),
      patch,
      patchType === "strategic"
        ? "application/strategic-merge-patch+json"
        : "application/merge-patch+json"
    );
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      summary_metrics: [
        {
          subject: "resource",
          field: "operation.status",
          value: "success",
          message: `${mapping.canonicalKind}/${name} 更新操作已提交`,
        },
      ],
      output_summary: sanitizeKubeObject(output),
    };
  }

  async createResource(input: CreateResourceInput): Promise<Record<string, unknown>> {
    const manifest = normalizeManifest(input.manifest);
    const kind = requireString(manifest.kind, "manifest.kind");
    const mapping = resolveMapping(kind);
    if (!CREATE_ALLOWED_KINDS.has(mapping.canonicalKind)) {
      throw new Error(
        `Kubernetes create kind is not allowed: ${mapping.canonicalKind}`
      );
    }
    assertSafeWorkloadManifest(manifest, mapping.canonicalKind);
    if (
      mapping.canonicalKind === "ConfigMap" &&
      containsSensitivePatchKey((manifest as any).data)
    ) {
      throw new Error("Kubernetes manifest contains sensitive credential fields");
    }
    const contextId = requireString(
      input.context_id || input.contextId || input.region_name || input.regionName,
      "context_id or region_name"
    );
    const client = await this.options.credentialProvider.getClient(contextId);
    const namespace = requireString(
      input.namespace || readManifestNamespace(manifest) || client.defaultNamespace,
      "namespace"
    );
    const manifestNamespace = readManifestNamespace(manifest);
    if (manifestNamespace && manifestNamespace !== namespace) {
      throw new Error("manifest.metadata.namespace must match namespace");
    }
    ensureManifestMetadata(manifest).namespace = namespace;
    const name = requireString(
      (manifest.metadata as Record<string, unknown>).name,
      "manifest.metadata.name"
    );
    const output = await client.request(
      "POST",
      this.resourcePath(mapping, namespace),
      manifest,
      "application/json"
    );
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      created: true,
      summary_metrics: [
        {
          subject: "resource",
          field: "resource.exists",
          value: true,
          message: `${mapping.canonicalKind}/${name} 已创建`,
        },
        {
          subject: "resource",
          field: "operation.status",
          value: "success",
          message: `${mapping.canonicalKind}/${name} 创建操作已提交`,
        },
      ],
      output_summary: sanitizeKubeObject(output),
    };
  }

  async deleteResource(input: BaseInput): Promise<Record<string, unknown>> {
    const { client, mapping, namespace } = await this.resolveTarget(input);
    const name = requireString(input.name, "name");
    const output = await client.request("DELETE", this.resourcePath(mapping, namespace, name));
    return {
      context_id: client.contextId,
      namespace,
      kind: mapping.canonicalKind,
      name,
      deleted: true,
      summary_metrics: [
        {
          subject: "resource",
          field: "resource.exists",
          value: false,
          message: `${mapping.canonicalKind}/${name} 已删除`,
        },
        {
          subject: "resource",
          field: "operation.status",
          value: "success",
          message: `${mapping.canonicalKind}/${name} 删除操作已提交`,
        },
      ],
      output_summary: sanitizeKubeObject(output),
    };
  }

  async callTool(
    name: string,
    input: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<Record<string, unknown>> {
    try {
      switch (name) {
        case "rainbond_kube_list_resources":
          return await this.listResources(input);
        case "rainbond_kube_get_logs":
          return await this.getLogs(input);
        case "rainbond_kube_describe_resource":
          return await this.describeResource(input);
        case "rainbond_kube_restart_workload":
          return await this.restartWorkload(input);
        case "rainbond_kube_scale_workload":
          return await this.scaleWorkload(input);
        case "rainbond_kube_patch_resource":
          return await this.patchResource(input);
        case "rainbond_kube_create_resource":
          return await this.createResource(input);
        case "rainbond_kube_delete_resource":
          return await this.deleteResource(input);
        case "rainbond_kube_discover_api_resources":
          return await this.discoveryService.discoverApiResources(input);
        case "rainbond_kube_query_resources":
          return await this.discoveryService.queryResources(input);
        case "rainbond_kube_get_resource_metrics":
          return await this.observationService.getResourceMetrics(input);
        case "rainbond_kube_get_rollout_status":
          return await this.observationService.getRolloutStatus(input);
        case "rainbond_kube_diagnose_cluster":
          return { ...(await this.diagnosticService.diagnoseCluster(input)) };
        case "rainbond_kube_diagnose_resource":
          return { ...(await this.diagnosticService.diagnoseResource(input)) };
        case "rainbond_kube_wait_condition":
          return await this.observationService.waitCondition(input, options);
        case "rainbond_kube_manage_rollout":
          return await this.repairService.manageRollout(input);
        case "rainbond_kube_manage_node":
          return await this.repairService.manageNode(input);
        case "rainbond_kube_cleanup_pods":
          return await this.repairService.cleanupPods(input);
        case "rainbond_kube_expand_pvc":
          return await this.repairService.expandPvc(input);
        case "rainbond_kube_manage_job":
          return await this.repairService.manageJob(input);
        case "rainbond_kube_exec_diagnostic":
          return await this.execDiagnosticService.execute(input);
        default:
          throw new Error(`Unsupported Kubernetes tool: ${name}`);
      }
    } catch (error) {
      return {
        isError: true,
        error: sanitizeKubeError(error),
      };
    }
  }

  private async resolveTarget(input: BaseInput): Promise<{
    client: KubeRestClient;
    mapping: ResourceMapping;
    namespace: string;
  }> {
    const contextId = requireString(
      input.context_id || input.contextId || input.region_name || input.regionName,
      "context_id or region_name"
    );
    const mapping = resolveMapping(requireString(input.kind, "kind"));
    const client = await this.options.credentialProvider.getClient(contextId);
    const namespace = requireString(
      input.namespace || client.defaultNamespace,
      "namespace"
    );
    if (mapping.scope !== "namespaced") {
      return { client, mapping, namespace: "" };
    }
    return { client, mapping, namespace };
  }

  private resourcePath(
    mapping: ResourceMapping,
    namespace: string,
    name?: string
  ): string {
    if (mapping.scope === "namespaced" && !namespace) {
      throw new Error("namespace is required");
    }
    const collection =
      mapping.scope === "namespaced"
        ? `${mapping.apiPrefix}/namespaces/${encodeURIComponent(namespace)}/${mapping.resource}`
        : `${mapping.apiPrefix}/${mapping.resource}`;
    return name ? `${collection}/${encodeURIComponent(name)}` : collection;
  }

  private allNamespacesResourcePath(mapping: ResourceMapping): string {
    if (mapping.scope !== "namespaced") {
      return `${mapping.apiPrefix}/${mapping.resource}`;
    }
    return `${mapping.apiPrefix}/${mapping.resource}`;
  }
}

function resolveMapping(kind: string): ResourceMapping {
  const key = kind.replace(/\s+/g, "").toLowerCase();
  const mapping = RESOURCE_MAP[key];
  if (!mapping) {
    throw new Error(`Unsupported Kubernetes kind: ${kind}`);
  }
  return mapping;
}

function requireString(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  throw new Error(`${field} is required`);
}

function normalizeListNamespace(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  const namespace = value.trim();
  return namespace === "*" || namespace.toLowerCase() === "all" ? "" : namespace;
}

function normalizeManifest(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("manifest must be an object");
  }
  return value as Record<string, unknown>;
}

function ensureManifestMetadata(
  manifest: Record<string, unknown>
): Record<string, unknown> {
  if (!manifest.metadata || typeof manifest.metadata !== "object" || Array.isArray(manifest.metadata)) {
    manifest.metadata = {};
  }
  return manifest.metadata as Record<string, unknown>;
}

function readManifestNamespace(manifest: Record<string, unknown>): string {
  const metadata = manifest.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return "";
  }
  const namespace = (metadata as Record<string, unknown>).namespace;
  return typeof namespace === "string" ? namespace.trim() : "";
}

function containsSensitivePatchKey(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSensitivePatchKey(item));
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_PATCH_KEY_PATTERN.test(key)) {
      return true;
    }
    if (containsSensitivePatchKey(nested)) {
      return true;
    }
  }
  return false;
}

function assertSafeWorkloadManifest(
  manifest: Record<string, unknown>,
  kind: string
): void {
  if (kind !== "Pod" && kind !== "Deployment") return;
  const spec = kind === "Pod"
    ? manifest.spec
    : (manifest.spec as any)?.template?.spec;
  if (containsUnsafeWorkloadSetting(spec)) {
    throw new Error("unsafe Kubernetes workload settings are not allowed");
  }
}

function containsUnsafeWorkloadSetting(value: unknown, key = ""): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsUnsafeWorkloadSetting(item, key));
  }
  for (const [nestedKey, nestedValue] of Object.entries(
    value as Record<string, unknown>
  )) {
    const normalized = nestedKey.toLowerCase();
    if (
      ["privileged", "allowprivilegeescalation", "hostnetwork", "hostpid", "hostipc"].includes(normalized) &&
      nestedValue === true
    ) {
      return true;
    }
    if (normalized === "hostpath" || normalized === "hostport") return true;
    if (
      normalized === "add" &&
      key.toLowerCase() === "capabilities" &&
      Array.isArray(nestedValue) &&
      nestedValue.length > 0
    ) {
      return true;
    }
    if (containsUnsafeWorkloadSetting(nestedValue, nestedKey)) return true;
  }
  return false;
}

function truncateTextOutput(value: unknown, maxBytes: number): unknown {
  if (typeof value !== "string") return value;
  const bounded = Math.max(1024, Math.min(524288, Math.floor(maxBytes)));
  const buffer = Buffer.from(value, "utf8");
  if (buffer.byteLength <= bounded) return value;
  return `${buffer.subarray(0, bounded).toString("utf8")}\n...[truncated]`;
}

function toResourceSummary(item: unknown): Record<string, unknown> {
  const object = (item || {}) as Record<string, any>;
  const metadata = object.metadata || {};
  return sanitizeKubeObject({
    name: metadata.name,
    namespace: metadata.namespace,
    kind: object.kind,
    status: object.status,
    labels: metadata.labels,
    created_at: metadata.creationTimestamp,
  }) as Record<string, unknown>;
}

function toResourceSummaryMetrics(
  item: unknown,
  canonicalKind: string,
  contextId: string
): Record<string, unknown>[] {
  const object = (item || {}) as Record<string, any>;
  const metadata = object.metadata || {};
  const status = object.status || {};
  const spec = object.spec || {};
  const name = metadata.name || "";
  const namespace = metadata.namespace || null;
  const uid = metadata.uid || undefined;
  const labels =
    metadata.labels && typeof metadata.labels === "object" && !Array.isArray(metadata.labels)
      ? metadata.labels
      : undefined;
  const metrics: Record<string, unknown>[] = [];
  const observedAt = new Date().toISOString();
  const subjectIdentity = uid
    ? `uid:${uid}`
    : `${namespace || "cluster"}:${name || "unknown"}`;

  const buildMetric = (input: {
    metricKey: string;
    subjectKind: string;
    value: unknown;
    type: "string" | "number" | "boolean" | "object";
    message: string;
    sourcePath?: string;
  }) => ({
    schema_version: "v1",
    metric_id: `${input.metricKey}:${subjectIdentity}`,
    metric_key: input.metricKey,
    field: input.metricKey,
    subject: {
      kind: input.subjectKind,
      uid,
      cluster: contextId,
      name,
      namespace,
    },
    subject_uid: uid,
    subject_cluster: contextId,
    subject_name: name,
    subject_namespace: namespace,
    labels,
    value: input.value,
    type: input.type,
    value_type: input.type,
    observed_at: observedAt,
    quality: "observed",
    source_path: input.sourcePath,
    message: input.message,
  });

  if (canonicalKind === "Pod") {
    if (status.phase) {
      metrics.push(buildMetric({
        metricKey: "pod.phase",
        subjectKind: "pod",
        value: status.phase,
        type: "string",
        sourcePath: "status.phase",
        message: `Pod ${name} 当前阶段为 ${status.phase}`,
      }));
    }
    const conditions = Array.isArray(status.conditions) ? status.conditions : [];
    const ready = conditions.find((condition: any) => condition?.type === "Ready");
    if (ready) {
      metrics.push(buildMetric({
        metricKey: "pod.ready",
        subjectKind: "pod",
        value: ready.status === "True",
        type: "boolean",
        sourcePath: "status.conditions[Ready].status",
        message: `Pod ${name} Ready 状态为 ${ready.status}`,
      }));
    }
    const containerStatuses = Array.isArray(status.containerStatuses)
      ? status.containerStatuses
      : [];
    if (containerStatuses.length > 0) {
      const restartCount = containerStatuses.reduce(
        (sum: number, container: any) => sum + Number(container?.restartCount || 0),
        0
      );
      metrics.push(buildMetric({
        metricKey: "pod.restart_count",
        subjectKind: "pod",
        value: restartCount,
        type: "number",
        sourcePath: "status.containerStatuses[].restartCount",
        message: `Pod ${name} 容器重启次数为 ${restartCount}`,
      }));
    }
  }

  if (["Deployment", "StatefulSet"].includes(canonicalKind)) {
    const desiredReplicas =
      typeof spec.replicas === "number" ? spec.replicas : Number(status.replicas || 0);
    const readyReplicas = Number(status.readyReplicas || 0);
    metrics.push(buildMetric({
      metricKey: "workload.desired_replicas",
      subjectKind: "workload",
      value: desiredReplicas,
      type: "number",
      sourcePath: "spec.replicas",
      message: `${canonicalKind} ${name} 期望副本数为 ${desiredReplicas}`,
    }));
    metrics.push(buildMetric({
      metricKey: "workload.ready_replicas",
      subjectKind: "workload",
      value: readyReplicas,
      type: "number",
      sourcePath: "status.readyReplicas",
      message: `${canonicalKind} ${name} Ready 副本数为 ${readyReplicas}`,
    }));
  }

  if (canonicalKind === "DaemonSet") {
    const desiredNumberScheduled = Number(status.desiredNumberScheduled || 0);
    const numberReady = Number(status.numberReady || 0);
    metrics.push(buildMetric({
      metricKey: "workload.desired_replicas",
      subjectKind: "workload",
      value: desiredNumberScheduled,
      type: "number",
      sourcePath: "status.desiredNumberScheduled",
      message: `DaemonSet ${name} 期望调度数为 ${desiredNumberScheduled}`,
    }));
    metrics.push(buildMetric({
      metricKey: "workload.ready_replicas",
      subjectKind: "workload",
      value: numberReady,
      type: "number",
      sourcePath: "status.numberReady",
      message: `DaemonSet ${name} Ready 数为 ${numberReady}`,
    }));
  }

  return metrics;
}

function summaryMetricKeysForKind(canonicalKind: string): string[] {
  if (canonicalKind === "Pod") {
    return ["pod.phase", "pod.ready", "pod.restart_count"];
  }
  if (["Deployment", "StatefulSet", "DaemonSet"].includes(canonicalKind)) {
    return ["workload.desired_replicas", "workload.ready_replicas"];
  }
  return [];
}
