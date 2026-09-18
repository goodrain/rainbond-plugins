import { createHash } from "node:crypto";
import { sanitizeKubeObject } from "./kube-sanitize.js";
import type {
  KubeOperationCredentialProvider,
  KubeRestClient,
} from "./kube-operation-service.js";

interface BaseRepairInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  namespace?: string;
  kind?: string;
  name?: string;
  operation?: string;
  dry_run?: boolean;
  dryRun?: boolean;
  precheck_hash?: string;
  precheckHash?: string;
}

interface RolloutInput extends BaseRepairInput {
  replicas?: number;
  revision?: number;
}

interface CleanupPodsInput extends BaseRepairInput {
  selector?: string;
  max_pods?: number;
  maxPods?: number;
}

interface ExpandPvcInput extends BaseRepairInput {
  size?: string;
}

interface RepairPlanCore {
  operation: string;
  target: Record<string, unknown>;
  parameters: Record<string, unknown>;
  expected_uid?: string;
  expected_resource_version?: string;
  targets?: Array<Record<string, unknown>>;
  blockers: string[];
}

const PRECHECK_MAX_AGE_SECONDS = 5 * 60;

export class KubeRepairService {
  private readonly now: () => Date;

  constructor(private readonly options: {
    credentialProvider: KubeOperationCredentialProvider;
    now?: () => Date;
  }) {
    this.now = options.now || (() => new Date());
  }

  async manageRollout(input: RolloutInput): Promise<Record<string, any>> {
    const client = await this.client(input);
    const namespace = requireSegment(input.namespace, "namespace");
    const kind = requireRolloutKind(input.kind);
    const name = requireSegment(input.name, "name");
    const operation = requireEnum(input.operation, "operation", [
      "restart", "pause", "resume", "rollback", "scale",
    ]);
    if (operation === "scale" && (!Number.isInteger(input.replicas) || Number(input.replicas) < 0)) {
      throw new Error("replicas must be a non-negative integer");
    }
    if (operation === "rollback" && (!Number.isInteger(input.revision) || Number(input.revision) < 1)) {
      throw new Error("revision must be a positive integer");
    }
    const path = rolloutPath(kind, namespace, name);
    const object = asRecord(await client.request("GET", path));
    const blockers: string[] = [];
    let rollbackReplicaSet: Record<string, any> | undefined;
    if (operation === "rollback") {
      if (kind !== "Deployment") {
        blockers.push("rollback only supports Deployment");
      } else {
        try {
          rollbackReplicaSet = await this.findDeploymentRevision(
            client,
            namespace,
            object,
            Number(input.revision)
          );
          if (!rollbackReplicaSet) {
            blockers.push(`Deployment revision ${input.revision} not found`);
          }
        } catch (error) {
          blockers.push(error instanceof Error ? error.message : "Deployment revision lookup failed");
        }
      }
    }
    const core: RepairPlanCore = {
      ...buildCore(operation, kind, namespace, name, object, {
        ...(input.replicas !== undefined ? { replicas: input.replicas } : {}),
        ...(input.revision !== undefined ? { revision: input.revision } : {}),
      }),
      ...(rollbackReplicaSet ? { targets: [objectRef(rollbackReplicaSet, "ReplicaSet")] } : {}),
      blockers,
    };
    if (isDryRun(input)) return this.presentPlan(client, core);
    this.assertPrecheck(input, core);
    if (blockers.length > 0) throw new Error(`repair precheck has blockers: ${blockers.join("; ")}`);

    let output: unknown;
    if (operation === "restart") {
      output = await client.request("PATCH", path, {
        spec: { template: { metadata: { annotations: {
          "kubectl.kubernetes.io/restartedAt": this.now().toISOString(),
        } } } },
      }, "application/strategic-merge-patch+json");
    } else if (operation === "pause" || operation === "resume") {
      if (kind !== "Deployment") throw new Error("pause/resume only supports Deployment");
      output = await client.request("PATCH", path, {
        spec: { paused: operation === "pause" },
      }, "application/merge-patch+json");
    } else if (operation === "scale") {
      output = await client.request("PATCH", `${path}/scale`, {
        spec: { replicas: input.replicas },
      }, "application/merge-patch+json");
    } else {
      output = await this.rollbackDeployment(
        client,
        namespace,
        object,
        rollbackReplicaSet as Record<string, any>
      );
    }
    return operationResult(client, core, output);
  }

  async manageNode(input: BaseRepairInput): Promise<Record<string, any>> {
    const client = await this.client(input);
    const name = requireSegment(input.name, "name");
    const operation = requireEnum(input.operation, "operation", ["cordon", "drain", "uncordon"]);
    const nodePath = `/api/v1/nodes/${encodeURIComponent(name)}`;
    const node = asRecord(await client.request("GET", nodePath));
    let targets: Array<Record<string, unknown>> = [];
    const blockers: string[] = [];
    if (operation === "drain") {
      const pods = itemsOf(await client.request(
        "GET",
        `/api/v1/pods?fieldSelector=${encodeURIComponent(`spec.nodeName=${name}`)}`
      ));
      const pdbs = itemsOf(await client.request(
        "GET",
        "/apis/policy/v1/poddisruptionbudgets"
      ));
      for (const pod of pods) {
        if (isMirrorPod(pod) || ownedBy(pod, "DaemonSet")) continue;
        const ref = objectRef(pod, "Pod");
        if (array(pod.spec?.volumes).some((volume) => volume?.emptyDir !== undefined)) {
          blockers.push(`Pod ${ref.namespace}/${ref.name} uses emptyDir`);
        }
        const blockingPdb = pdbs.find((pdb) =>
          String(pdb.metadata?.namespace || "") === String(pod.metadata?.namespace || "") &&
          Number(pdb.status?.disruptionsAllowed || 0) <= 0 &&
          labelSelectorMatches(pod.metadata?.labels, pdb.spec?.selector)
        );
        if (blockingPdb) {
          blockers.push(`PDB ${blockingPdb.metadata?.namespace}/${blockingPdb.metadata?.name} blocks ${ref.namespace}/${ref.name}`);
        }
        targets.push(ref);
      }
    }
    const core: RepairPlanCore = {
      ...buildCore(operation, "Node", "", name, node, {}),
      targets,
      blockers,
    };
    if (isDryRun(input)) return this.presentPlan(client, core);
    this.assertPrecheck(input, core);
    if (blockers.length > 0) throw new Error(`repair precheck has blockers: ${blockers.join("; ")}`);
    if (operation === "cordon" || operation === "uncordon") {
      const output = await client.request("PATCH", nodePath, {
        spec: { unschedulable: operation === "cordon" },
      }, "application/merge-patch+json");
      return operationResult(client, core, output);
    }
    const results: unknown[] = [await client.request("PATCH", nodePath, {
      spec: { unschedulable: true },
    }, "application/merge-patch+json")];
    for (const target of targets) {
      results.push(await client.request(
        "POST",
        `/api/v1/namespaces/${encodeURIComponent(String(target.namespace))}/pods/${encodeURIComponent(String(target.name))}/eviction`,
        {
          apiVersion: "policy/v1",
          kind: "Eviction",
          metadata: { name: target.name, namespace: target.namespace },
          deleteOptions: { preconditions: { uid: target.uid } },
        },
        "application/json"
      ));
    }
    return operationResult(client, core, results);
  }

  async cleanupPods(input: CleanupPodsInput): Promise<Record<string, any>> {
    const client = await this.client(input);
    const namespace = requireSegment(input.namespace, "namespace");
    const maxPods = Math.max(1, Math.min(100, Number(input.max_pods ?? input.maxPods) || 100));
    const query = new URLSearchParams({ limit: String(maxPods + 1) });
    if (input.selector) query.set("labelSelector", input.selector);
    const collection = `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`;
    const pods = itemsOf(await client.request("GET", `${collection}?${query.toString()}`));
    const targets = pods.filter(isTerminalPod).map((pod) => objectRef(pod, "Pod"));
    if (targets.length > maxPods) throw new Error("terminal Pod selection exceeds max_pods");
    const core: RepairPlanCore = {
      operation: "cleanup_terminal_pods",
      target: { kind: "PodList", namespace },
      parameters: { selector: input.selector || "", max_pods: maxPods },
      targets,
      blockers: [],
    };
    if (isDryRun(input)) return this.presentPlan(client, core);
    this.assertPrecheck(input, core);
    const results: unknown[] = [];
    for (const target of targets) {
      results.push(await client.request(
        "DELETE",
        `${collection}/${encodeURIComponent(String(target.name))}`,
        { preconditions: { uid: target.uid } },
        "application/json"
      ));
    }
    return operationResult(client, core, results);
  }

  async expandPvc(input: ExpandPvcInput): Promise<Record<string, any>> {
    const client = await this.client(input);
    const namespace = requireSegment(input.namespace, "namespace");
    const name = requireSegment(input.name, "name");
    const size = requireQuantity(input.size);
    const path = `/api/v1/namespaces/${encodeURIComponent(namespace)}/persistentvolumeclaims/${encodeURIComponent(name)}`;
    const pvc = asRecord(await client.request("GET", path));
    const currentSize = requireQuantity(pvc.spec?.resources?.requests?.storage);
    if (quantityBytes(size) <= quantityBytes(currentSize)) {
      throw new Error("new PVC size must be greater than current size");
    }
    const storageClassName = requireSegment(pvc.spec?.storageClassName, "storageClassName");
    const storageClass = asRecord(await client.request(
      "GET",
      `/apis/storage.k8s.io/v1/storageclasses/${encodeURIComponent(storageClassName)}`
    ));
    const blockers = storageClass.allowVolumeExpansion === true
      ? []
      : [`StorageClass ${storageClassName} does not allow volume expansion`];
    const core: RepairPlanCore = {
      ...buildCore("expand", "PersistentVolumeClaim", namespace, name, pvc, {
        current_size: currentSize,
        requested_size: size,
        storage_class: storageClassName,
      }),
      blockers,
    };
    if (isDryRun(input)) return this.presentPlan(client, core);
    this.assertPrecheck(input, core);
    if (blockers.length > 0) throw new Error(`repair precheck has blockers: ${blockers.join("; ")}`);
    const output = await client.request("PATCH", path, {
      spec: { resources: { requests: { storage: size } } },
    }, "application/merge-patch+json");
    return operationResult(client, core, output);
  }

  async manageJob(input: BaseRepairInput): Promise<Record<string, any>> {
    const client = await this.client(input);
    const namespace = requireSegment(input.namespace, "namespace");
    const kind = requireEnum(input.kind, "kind", ["Job", "CronJob"]);
    const name = requireSegment(input.name, "name");
    const operation = requireEnum(input.operation, "operation", ["retry", "suspend", "resume", "trigger"]);
    if (kind === "Job" && operation !== "retry") throw new Error("Job only supports retry");
    if (kind === "CronJob" && operation === "retry") throw new Error("CronJob does not support retry");
    const resource = kind === "Job" ? "jobs" : "cronjobs";
    const path = `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/${resource}/${encodeURIComponent(name)}`;
    const object = asRecord(await client.request("GET", path));
    const core = buildCore(operation, kind, namespace, name, object, {});
    if (isDryRun(input)) return this.presentPlan(client, core);
    this.assertPrecheck(input, core);
    let output: unknown;
    if (operation === "suspend" || operation === "resume") {
      output = await client.request("PATCH", path, {
        spec: { suspend: operation === "suspend" },
      }, "application/merge-patch+json");
    } else {
      const rawSpec = kind === "Job" ? object.spec : object.spec?.jobTemplate?.spec;
      const spec = sanitizeJobSpec(rawSpec);
      const generatedName = `${name}-${operation}-${Math.floor(this.now().getTime() / 1000)}`.slice(0, 63);
      output = await client.request(
        "POST",
        `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs`,
        {
          apiVersion: "batch/v1",
          kind: "Job",
          metadata: {
            name: generatedName,
            namespace,
            labels: { "rainagent.io/source-job": name },
          },
          spec,
        },
        "application/json"
      );
    }
    return operationResult(client, core, output);
  }

  private async client(input: BaseRepairInput): Promise<KubeRestClient> {
    const contextId = requireString(
      input.context_id || input.contextId || input.region_name || input.regionName,
      "context_id or region_name"
    );
    return this.options.credentialProvider.getClient(contextId);
  }

  private presentPlan(client: KubeRestClient, core: RepairPlanCore): Record<string, any> {
    const issuedAt = Math.floor(this.now().getTime() / 1000);
    return {
      context_id: client.contextId,
      dry_run: true,
      executable: core.blockers.length === 0,
      ...core,
      precheck_hash: signPrecheck(core, issuedAt),
      expires_at: new Date((issuedAt + PRECHECK_MAX_AGE_SECONDS) * 1000).toISOString(),
    };
  }

  private assertPrecheck(input: BaseRepairInput, core: RepairPlanCore): void {
    const provided = input.precheck_hash || input.precheckHash;
    if (typeof provided !== "string") throw new Error("precheck_hash is required");
    const [issuedRaw] = provided.split(".", 1);
    const issuedAt = Number(issuedRaw);
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    if (!Number.isInteger(issuedAt) || issuedAt > nowSeconds || nowSeconds - issuedAt > PRECHECK_MAX_AGE_SECONDS) {
      throw new Error("repair precheck has expired");
    }
    if (provided !== signPrecheck(core, issuedAt)) {
      throw new Error("repair precheck no longer matches current resource state");
    }
  }

  private async findDeploymentRevision(
    client: KubeRestClient,
    namespace: string,
    deployment: Record<string, any>,
    revision: number
  ): Promise<Record<string, any> | undefined> {
    const labels = asRecord(deployment.spec?.selector?.matchLabels);
    if (Object.keys(labels).length === 0) throw new Error("Deployment selector is unavailable");
    const selector = Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(",");
    const replicaSets = itemsOf(await client.request(
      "GET",
      `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/replicasets?labelSelector=${encodeURIComponent(selector)}`
    ));
    return replicaSets.find((item) =>
      Number(item.metadata?.annotations?.["deployment.kubernetes.io/revision"]) === revision
    );
  }

  private async rollbackDeployment(
    client: KubeRestClient,
    namespace: string,
    deployment: Record<string, any>,
    replicaSet: Record<string, any>
  ): Promise<unknown> {
    if (!replicaSet?.spec?.template) throw new Error("Deployment revision template is unavailable");
    return client.request(
      "PATCH",
      rolloutPath("Deployment", namespace, String(deployment.metadata?.name)),
      { spec: { template: replicaSet.spec.template } },
      "application/strategic-merge-patch+json"
    );
  }
}

function buildCore(
  operation: string,
  kind: string,
  namespace: string,
  name: string,
  object: Record<string, any>,
  parameters: Record<string, unknown>
): RepairPlanCore {
  return {
    operation,
    target: { kind, name, ...(namespace ? { namespace } : {}) },
    parameters,
    expected_uid: String(object.metadata?.uid || ""),
    expected_resource_version: String(object.metadata?.resourceVersion || ""),
    blockers: [],
  };
}

function signPrecheck(core: RepairPlanCore, issuedAt: number): string {
  return `${issuedAt}.${createHash("sha256")
    .update(`${issuedAt}:${stableStringify(core)}`)
    .digest("hex")}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) =>
      `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function operationResult(
  client: KubeRestClient,
  core: RepairPlanCore,
  output: unknown
): Record<string, any> {
  return {
    context_id: client.contextId,
    operation: core.operation,
    target: core.target,
    submitted: true,
    verification_required: true,
    output_summary: sanitizeKubeObject(output),
  };
}

function rolloutPath(kind: string, namespace: string, name: string): string {
  const resource = kind === "Deployment"
    ? "deployments"
    : kind === "StatefulSet"
      ? "statefulsets"
      : "daemonsets";
  return `/apis/apps/v1/namespaces/${encodeURIComponent(namespace)}/${resource}/${encodeURIComponent(name)}`;
}

function requireRolloutKind(value: unknown): "Deployment" | "StatefulSet" | "DaemonSet" {
  const raw = requireString(value, "kind").toLowerCase();
  if (raw === "deployment") return "Deployment";
  if (raw === "statefulset") return "StatefulSet";
  if (raw === "daemonset") return "DaemonSet";
  throw new Error("rollout kind is invalid");
}

function isDryRun(input: BaseRepairInput): boolean {
  return input.dry_run === true || input.dryRun === true;
}

function isTerminalPod(pod: any): boolean {
  return pod?.status?.phase === "Succeeded" || pod?.status?.phase === "Failed" || pod?.status?.reason === "Evicted";
}

function isMirrorPod(pod: any): boolean {
  return Boolean(pod?.metadata?.annotations?.["kubernetes.io/config.mirror"]);
}

function ownedBy(pod: any, kind: string): boolean {
  return array(pod?.metadata?.ownerReferences).some((owner) => owner?.kind === kind);
}

function labelSelectorMatches(labels: unknown, selector: unknown): boolean {
  const actual = asRecord(labels);
  if (!selector || typeof selector !== "object" || Array.isArray(selector)) return false;
  const normalizedSelector = asRecord(selector);
  const expected = asRecord(normalizedSelector.matchLabels);
  if (!Object.entries(expected).every(([key, value]) => actual[key] === value)) return false;
  return array(normalizedSelector.matchExpressions).every((expression) => {
    const key = String(expression?.key || "");
    const operator = String(expression?.operator || "");
    const values = array(expression?.values).map(String);
    const present = Object.prototype.hasOwnProperty.call(actual, key);
    if (operator === "In") return present && values.includes(String(actual[key]));
    if (operator === "NotIn") return present && !values.includes(String(actual[key]));
    if (operator === "Exists") return present;
    if (operator === "DoesNotExist") return !present;
    return true;
  });
}

function objectRef(object: any, kind: string): Record<string, unknown> {
  return {
    kind,
    name: String(object?.metadata?.name || ""),
    namespace: String(object?.metadata?.namespace || ""),
    uid: String(object?.metadata?.uid || ""),
    resource_version: String(object?.metadata?.resourceVersion || ""),
  };
}

function sanitizeJobSpec(value: unknown): Record<string, unknown> {
  const spec = structuredClone(asRecord(value));
  delete spec.selector;
  delete spec.manualSelector;
  const labels = asRecord(spec.template?.metadata?.labels);
  delete labels["controller-uid"];
  delete labels["batch.kubernetes.io/controller-uid"];
  delete labels["job-name"];
  delete labels["batch.kubernetes.io/job-name"];
  if (spec.template?.metadata) spec.template.metadata.labels = labels;
  return spec;
}

function requireQuantity(value: unknown): string {
  const quantity = requireString(value, "size");
  if (!/^[1-9][0-9]*(?:Ki|Mi|Gi|Ti|Pi)$/.test(quantity)) {
    throw new Error("size must be a positive binary Kubernetes quantity");
  }
  return quantity;
}

function quantityBytes(value: string): bigint {
  const match = value.match(/^([1-9][0-9]*)(Ki|Mi|Gi|Ti|Pi)$/);
  if (!match) throw new Error("invalid Kubernetes quantity");
  const powers: Record<string, bigint> = {
    Ki: 1n, Mi: 2n, Gi: 3n, Ti: 4n, Pi: 5n,
  };
  return BigInt(match[1]) * (1024n ** powers[match[2]]);
}

function requireEnum<T extends string>(
  value: unknown,
  field: string,
  values: readonly T[]
): T {
  const normalized = requireString(value, field);
  const matched = values.find((item) => item.toLowerCase() === normalized.toLowerCase());
  if (!matched) throw new Error(`${field} is invalid`);
  return matched;
}

function requireString(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${field} is required`);
}

function requireSegment(value: unknown, field: string): string {
  const segment = requireString(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) throw new Error(`${field} is invalid`);
  return segment;
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function itemsOf(value: unknown): any[] {
  return array(asRecord(value).items);
}

function array(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}
