import { sanitizeKubeError, sanitizeKubeObject } from "./kube-sanitize.js";
import type { KubeOperationCredentialProvider } from "./kube-operation-service.js";

interface TargetInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  namespace?: string;
  kind?: string;
  name?: string;
}

interface WaitInput extends TargetInput {
  condition_type?: string;
  conditionType?: string;
  condition_status?: string;
  conditionStatus?: string;
  timeout_seconds?: number;
  timeoutSeconds?: number;
}

interface WaitOptions {
  signal?: AbortSignal;
  onProgress?: (
    progress: Record<string, unknown>
  ) => void | Promise<void>;
}

const RESOURCE_PATHS: Record<string, { prefix: string; resource: string; namespaced: boolean }> = {
  pod: { prefix: "/api/v1", resource: "pods", namespaced: true },
  deployment: { prefix: "/apis/apps/v1", resource: "deployments", namespaced: true },
  statefulset: { prefix: "/apis/apps/v1", resource: "statefulsets", namespaced: true },
  daemonset: { prefix: "/apis/apps/v1", resource: "daemonsets", namespaced: true },
  job: { prefix: "/apis/batch/v1", resource: "jobs", namespaced: true },
  persistentvolumeclaim: { prefix: "/api/v1", resource: "persistentvolumeclaims", namespaced: true },
  node: { prefix: "/api/v1", resource: "nodes", namespaced: false },
};

export class KubeObservationService {
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: {
    credentialProvider: KubeOperationCredentialProvider;
    sleep?: (milliseconds: number) => Promise<void>;
  }) {
    this.sleep = options.sleep || ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds))
    );
  }

  async getResourceMetrics(input: TargetInput): Promise<Record<string, unknown>> {
    const contextId = requireContextId(input);
    const kind = requireString(input.kind, "kind");
    const client = await this.options.credentialProvider.getClient(contextId);
    let path: string;
    if (kind.toLowerCase() === "pod") {
      const namespace = optionalSegment(input.namespace);
      path = namespace
        ? `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(namespace)}/pods`
        : "/apis/metrics.k8s.io/v1beta1/pods";
      if (input.name) path += `/${encodeURIComponent(requireSegment(input.name, "name"))}`;
    } else if (kind.toLowerCase() === "node") {
      path = "/apis/metrics.k8s.io/v1beta1/nodes";
      if (input.name) path += `/${encodeURIComponent(requireSegment(input.name, "name"))}`;
    } else {
      throw new Error("metrics kind must be Pod or Node");
    }
    try {
      const raw = await client.request("GET", path);
      const record = asRecord(raw);
      const items = Array.isArray(record.items) ? record.items : [raw];
      return {
        context_id: client.contextId,
        available: true,
        kind: kind.toLowerCase() === "pod" ? "Pod" : "Node",
        items: sanitizeKubeObject(items),
      };
    } catch (error) {
      return {
        context_id: client.contextId,
        available: false,
        kind,
        finding: {
          code: "METRICS_API_UNAVAILABLE",
          confidence: "confirmed",
          message: sanitizeKubeError(error),
        },
        capability_gaps: ["metrics.k8s.io"],
      };
    }
  }

  async getRolloutStatus(input: TargetInput): Promise<Record<string, unknown>> {
    const contextId = requireContextId(input);
    const kind = requireString(input.kind, "kind");
    if (!["deployment", "statefulset", "daemonset"].includes(kind.toLowerCase())) {
      throw new Error("rollout kind must be Deployment, StatefulSet, or DaemonSet");
    }
    const client = await this.options.credentialProvider.getClient(contextId);
    const namespace = requireSegment(input.namespace, "namespace");
    const name = requireSegment(input.name, "name");
    const object = asRecord(await client.request(
      "GET",
      resourcePath(kind, namespace, name)
    ));
    const desired = kind.toLowerCase() === "daemonset"
      ? Number(object.status?.desiredNumberScheduled || 0)
      : Number(object.spec?.replicas ?? object.status?.replicas ?? 0);
    const ready = kind.toLowerCase() === "daemonset"
      ? Number(object.status?.numberReady || 0)
      : Number(object.status?.readyReplicas || 0);
    const updated = kind.toLowerCase() === "daemonset"
      ? Number(object.status?.updatedNumberScheduled || 0)
      : Number(object.status?.updatedReplicas || 0);
    const conditions = array(object.status?.conditions);
    const deadline = conditions.find(
      (condition) => condition?.reason === "ProgressDeadlineExceeded"
    );
    const observed = Number(object.status?.observedGeneration || 0);
    const generation = Number(object.metadata?.generation || 0);
    return {
      context_id: client.contextId,
      namespace,
      kind: canonicalKind(kind),
      name,
      desired_replicas: desired,
      ready_replicas: ready,
      updated_replicas: updated,
      observed_generation: observed,
      generation,
      converged: !deadline && observed >= generation && ready >= desired && updated >= desired,
      reason: deadline?.reason || (ready >= desired ? "Converged" : "ReplicasUnavailable"),
      conditions: sanitizeKubeObject(conditions),
    };
  }

  async waitCondition(
    input: WaitInput,
    options?: WaitOptions
  ): Promise<Record<string, unknown>> {
    const contextId = requireContextId(input);
    const kind = requireString(input.kind, "kind");
    const name = requireSegment(input.name, "name");
    const namespace = resourceIsNamespaced(kind)
      ? requireSegment(input.namespace, "namespace")
      : "";
    const conditionType = requireString(
      input.condition_type || input.conditionType,
      "condition_type"
    );
    const conditionStatus = requireString(
      input.condition_status || input.conditionStatus || "True",
      "condition_status"
    );
    if (!["True", "False", "Unknown"].includes(conditionStatus)) {
      throw new Error("condition_status is invalid");
    }
    const timeoutSeconds = Math.max(
      1,
      Math.min(300, Number(input.timeout_seconds ?? input.timeoutSeconds) || 300)
    );
    const client = await this.options.credentialProvider.getClient(contextId);
    const startedAt = Date.now();
    const deadline = Date.now() + timeoutSeconds * 1000;
    let latest: Record<string, any> = {};
    let attempt = 0;
    do {
      throwIfAborted(options?.signal);
      attempt += 1;
      latest = asRecord(await client.request("GET", resourcePath(kind, namespace, name)));
      const condition = array(latest.status?.conditions).find(
        (item) => item?.type === conditionType
      );
      if (condition?.status === conditionStatus) {
        return {
          context_id: client.contextId,
          namespace: namespace || undefined,
          kind: canonicalKind(kind),
          name,
          verified: true,
          condition_type: conditionType,
          condition_status: conditionStatus,
          observed_condition: sanitizeKubeObject(condition),
        };
      }
      if (Date.now() >= deadline) break;
      const nextPollMs = Math.min(5000, Math.max(1, deadline - Date.now()));
      try {
        await options?.onProgress?.({
          status: "running",
          phase: "waiting_condition",
          attempt,
          elapsed_seconds: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
          next_poll_seconds: Math.max(1, Math.ceil(nextPollMs / 1000)),
          condition_type: conditionType,
          condition_status: conditionStatus,
          observed_condition: sanitizeKubeObject(condition || null),
        });
      } catch (error) {
        console.error("Failed to publish Kubernetes wait progress", error);
      }
      await this.sleep(nextPollMs);
      throwIfAborted(options?.signal);
    } while (Date.now() <= deadline);
    return {
      context_id: client.contextId,
      namespace: namespace || undefined,
      kind: canonicalKind(kind),
      name,
      verified: false,
      condition_type: conditionType,
      condition_status: conditionStatus,
      reason: "condition_wait_timeout",
      observed_conditions: sanitizeKubeObject(latest.status?.conditions || []),
    };
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("Kubernetes condition wait was aborted");
  error.name = "AbortError";
  throw error;
}

export function resourcePath(kind: string, namespace: string, name?: string): string {
  const mapping = RESOURCE_PATHS[kind.replace(/\s+/g, "").toLowerCase()];
  if (!mapping) throw new Error(`unsupported Kubernetes kind: ${kind}`);
  const collection = mapping.namespaced
    ? `${mapping.prefix}/namespaces/${encodeURIComponent(namespace)}/${mapping.resource}`
    : `${mapping.prefix}/${mapping.resource}`;
  return name ? `${collection}/${encodeURIComponent(name)}` : collection;
}

export function canonicalKind(kind: string): string {
  const key = kind.replace(/\s+/g, "").toLowerCase();
  const values: Record<string, string> = {
    pod: "Pod",
    deployment: "Deployment",
    statefulset: "StatefulSet",
    daemonset: "DaemonSet",
    job: "Job",
    persistentvolumeclaim: "PersistentVolumeClaim",
    node: "Node",
  };
  return values[key] || kind;
}

export function resourceIsNamespaced(kind: string): boolean {
  const mapping = RESOURCE_PATHS[kind.replace(/\s+/g, "").toLowerCase()];
  if (!mapping) throw new Error(`unsupported Kubernetes kind: ${kind}`);
  return mapping.namespaced;
}

function requireContextId(input: TargetInput): string {
  return requireString(
    input.context_id || input.contextId || input.region_name || input.regionName,
    "context_id or region_name"
  );
}

function requireString(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${field} is required`);
}

function requireSegment(value: unknown, field: string): string {
  const segment = requireString(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) {
    throw new Error(`${field} is invalid`);
  }
  return segment;
}

function optionalSegment(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return requireSegment(value, "namespace");
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function array(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}
