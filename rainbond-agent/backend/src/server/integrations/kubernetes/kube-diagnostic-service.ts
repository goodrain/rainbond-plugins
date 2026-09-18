import { sanitizeKubeError } from "./kube-sanitize.js";
import type {
  KubeOperationCredentialProvider,
  KubeRestClient,
} from "./kube-operation-service.js";
import type {
  KubernetesDiagnosticEvidence,
  KubernetesDiagnosticFinding,
  KubernetesDiagnosticReport,
  KubernetesResourceRef,
} from "./kube-diagnostic-types.js";

interface DiagnoseClusterInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  namespaces?: string[];
  max_findings?: number;
  maxFindings?: number;
  namespace?: string;
  kind?: string;
  name?: string;
}

interface ScanTarget {
  key: string;
  path: string;
  required: boolean;
}

const SCAN_TARGETS: ScanTarget[] = [
  { key: "nodes", path: "/api/v1/nodes", required: true },
  { key: "pods", path: "/api/v1/pods", required: true },
  { key: "events", path: "/api/v1/events", required: true },
  { key: "deployments", path: "/apis/apps/v1/deployments", required: true },
  { key: "statefulsets", path: "/apis/apps/v1/statefulsets", required: true },
  { key: "daemonsets", path: "/apis/apps/v1/daemonsets", required: true },
  { key: "services", path: "/api/v1/services", required: true },
  { key: "endpointslices", path: "/apis/discovery.k8s.io/v1/endpointslices", required: true },
  { key: "pvcs", path: "/api/v1/persistentvolumeclaims", required: true },
  { key: "jobs", path: "/apis/batch/v1/jobs", required: true },
  { key: "ingresses", path: "/apis/networking.k8s.io/v1/ingresses", required: false },
  { key: "hpas", path: "/apis/autoscaling/v2/horizontalpodautoscalers", required: false },
  { key: "pdbs", path: "/apis/policy/v1/poddisruptionbudgets", required: false },
  { key: "resourcequotas", path: "/api/v1/resourcequotas", required: false },
  { key: "apiservices", path: "/apis/apiregistration.k8s.io/v1/apiservices", required: false },
  { key: "validatingwebhooks", path: "/apis/admissionregistration.k8s.io/v1/validatingwebhookconfigurations", required: false },
  { key: "mutatingwebhooks", path: "/apis/admissionregistration.k8s.io/v1/mutatingwebhookconfigurations", required: false },
];

export class KubeDiagnosticService {
  constructor(private readonly options: {
    credentialProvider: KubeOperationCredentialProvider;
  }) {}

  async diagnoseCluster(input: DiagnoseClusterInput): Promise<KubernetesDiagnosticReport> {
    const contextId = requireContextId(input);
    let client: KubeRestClient;
    try {
      client = await this.options.credentialProvider.getClient(contextId);
      await client.request("GET", "/version");
    } catch (error) {
      return emptyReport(contextId, "blocked_by_kube_api", [
        `kubernetes_api:${sanitizeKubeError(error)}`,
      ]);
    }

    const data: Record<string, any[]> = {};
    const gaps: string[] = [];
    const checkedScopes: string[] = ["api:version"];
    const scanResults = await Promise.all(SCAN_TARGETS.map(async (target) => {
      try {
        const response = await client.request("GET", target.path);
        return {
          target,
          items: itemsOf(response).filter((item) =>
            namespaceIncluded(item, input.namespaces)
          ),
        };
      } catch (error) {
        return { target, items: [] as any[], error };
      }
    }));
    for (const result of scanResults) {
      data[result.target.key] = result.items;
      if (!result.error) {
        checkedScopes.push(`${result.target.key}:list`);
      } else if (result.target.required) {
        gaps.push(`${result.target.key}:list`);
      } else {
        gaps.push(`${result.target.key}:optional:${sanitizeKubeError(result.error)}`);
      }
    }

    const findings: KubernetesDiagnosticFinding[] = [];
    const evidence: KubernetesDiagnosticEvidence[] = [];
    inspectNodes(data.nodes, findings, evidence);
    inspectPods(data.pods, findings, evidence);
    inspectWorkloads(data, findings, evidence);
    inspectServices(data.services, data.endpointslices, findings, evidence);
    inspectPvcs(data.pvcs, findings, evidence);
    inspectJobs(data.jobs, findings, evidence);
    inspectApiServices(data.apiservices, findings, evidence);
    inspectIngresses(data.ingresses, data.services, findings, evidence);
    inspectHpas(data.hpas, findings, evidence);
    inspectPdbs(data.pdbs, findings, evidence);
    inspectResourceQuotas(data.resourcequotas, findings, evidence);
    inspectWebhooks(
      [...data.validatingwebhooks, ...data.mutatingwebhooks],
      data.services,
      data.endpointslices,
      findings,
      evidence
    );
    attachMatchingEvents(data.events, findings, evidence);

    const maxFindings = Math.max(
      1,
      Math.min(100, Number(input.max_findings ?? input.maxFindings) || 100)
    );
    const truncated = findings.length > maxFindings;
    const limitedFindings = findings.slice(0, maxFindings);
    const evidenceIds = new Set(limitedFindings.flatMap((item) => item.evidence_refs));
    const limitedEvidence = evidence.filter((item) => evidenceIds.has(item.id));
    const status = determineStatus(limitedFindings, gaps);
    return {
      context_id: client.contextId,
      status,
      summary: buildSummary(status, limitedFindings, gaps, truncated),
      impact: buildImpact(limitedFindings),
      findings: limitedFindings,
      evidence: limitedEvidence,
      excluded_causes: [],
      capability_gaps: gaps,
      proposed_repairs: buildRepairProposals(limitedFindings),
      manual_checks: buildManualChecks(limitedFindings, gaps),
      verification: null,
      truncated,
      checked_scopes: checkedScopes,
    };
  }

  async diagnoseResource(input: DiagnoseClusterInput): Promise<KubernetesDiagnosticReport> {
    const contextId = requireContextId(input);
    const kind = requireText(input.kind, "kind");
    const name = requireText(input.name, "name");
    const namespace = typeof input.namespace === "string" ? input.namespace.trim() : "";
    let client: KubeRestClient;
    try {
      client = await this.options.credentialProvider.getClient(contextId);
      await client.request("GET", "/version");
    } catch (error) {
      return emptyReport(contextId, "blocked_by_kube_api", [
        `kubernetes_api:${sanitizeKubeError(error)}`,
      ]);
    }
    const findings: KubernetesDiagnosticFinding[] = [];
    const evidence: KubernetesDiagnosticEvidence[] = [];
    const gaps: string[] = [];
    let object: any;
    try {
      object = await client.request("GET", diagnosticResourcePath(kind, namespace, name));
    } catch (error) {
      return emptyReport(client.contextId, "insufficient_evidence", [
        `resource:get:${sanitizeKubeError(error)}`,
      ]);
    }
    const key = kind.replace(/\s+/g, "").toLowerCase();
    if (key === "node") inspectNodes([object], findings, evidence);
    else if (key === "pod") inspectPods([object], findings, evidence);
    else if (["deployment", "statefulset", "daemonset"].includes(key)) {
      inspectWorkloads({
        deployments: key === "deployment" ? [object] : [],
        statefulsets: key === "statefulset" ? [object] : [],
        daemonsets: key === "daemonset" ? [object] : [],
      }, findings, evidence);
    } else if (key === "persistentvolumeclaim" || key === "pvc") {
      inspectPvcs([object], findings, evidence);
    } else if (key === "job") inspectJobs([object], findings, evidence);

    if (namespace) {
      try {
        const events = await client.request(
          "GET",
          `/api/v1/namespaces/${encodeURIComponent(namespace)}/events?fieldSelector=${encodeURIComponent(`involvedObject.uid=${object?.metadata?.uid || ""}`)}`
        );
        attachMatchingEvents(itemsOf(events), findings, evidence);
      } catch {
        gaps.push("events:list");
      }
    }
    const status = determineStatus(findings, gaps);
    return {
      context_id: client.contextId,
      status,
      summary: buildSummary(status, findings, gaps, false),
      impact: buildImpact(findings),
      findings,
      evidence,
      excluded_causes: [],
      capability_gaps: gaps,
      proposed_repairs: buildRepairProposals(findings),
      manual_checks: buildManualChecks(findings, gaps),
      verification: null,
      truncated: false,
      checked_scopes: [`${kind}/${namespace || "cluster"}/${name}:get`],
    };
  }
}

function inspectNodes(
  nodes: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const node of nodes) {
    const ref = resourceRef(node, "Node");
    for (const condition of array(node.status?.conditions)) {
      const type = String(condition?.type || "");
      const status = String(condition?.status || "Unknown");
      let code = "";
      let severity: "critical" | "warning" = "warning";
      if (type === "DiskPressure" && status === "True") {
        code = "NODE_DISK_PRESSURE";
        severity = "critical";
      } else if (type === "MemoryPressure" && status === "True") {
        code = "NODE_MEMORY_PRESSURE";
        severity = "critical";
      } else if (type === "PIDPressure" && status === "True") {
        code = "NODE_PID_PRESSURE";
      } else if (type === "Ready" && status !== "True") {
        code = "NODE_NOT_READY";
        severity = "critical";
      }
      if (!code) continue;
      addFinding({
        code,
        severity,
        ref,
        message: `${ref.kind}/${ref.name} condition ${type}=${status}`,
        details: {
          type,
          status,
          reason: condition?.reason,
          lastTransitionTime: condition?.lastTransitionTime,
        },
        source: "condition",
        remediation: "manual",
      }, findings, evidence);
    }
  }
}

function inspectPods(
  pods: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const pod of pods) {
    const ref = resourceRef(pod, "Pod");
    const phase = String(pod.status?.phase || "Unknown");
    const reason = String(pod.status?.reason || "");
    if (reason === "Evicted") {
      addFinding({
        code: "POD_EVICTED",
        severity: "warning",
        ref,
        message: `${ref.kind}/${ref.namespace}/${ref.name} was evicted${pod.spec?.nodeName ? ` from ${pod.spec.nodeName}` : ""}`,
        details: { phase, reason, message: pod.status?.message, node: pod.spec?.nodeName },
        source: "status",
        remediation: "approval_required",
      }, findings, evidence);
    }
    for (const status of [
      ...array(pod.status?.initContainerStatuses),
      ...array(pod.status?.containerStatuses),
    ]) {
      const waitingReason = String(status?.state?.waiting?.reason || "");
      const terminatedReason = String(
        status?.state?.terminated?.reason || status?.lastState?.terminated?.reason || ""
      );
      if (waitingReason === "CrashLoopBackOff") {
        addPodStatusFinding("POD_CRASH_LOOP", "critical", pod, ref, status, findings, evidence);
      } else if (["ImagePullBackOff", "ErrImagePull"].includes(waitingReason)) {
        addPodStatusFinding("IMAGE_PULL_FAILED", "critical", pod, ref, status, findings, evidence);
      }
      if (terminatedReason === "OOMKilled") {
        addPodStatusFinding("POD_OOM_KILLED", "critical", pod, ref, status, findings, evidence);
      }
    }
    const scheduled = array(pod.status?.conditions).find(
      (condition) => condition?.type === "PodScheduled" && condition?.status === "False"
    );
    if (phase === "Pending" && scheduled) {
      const message = String(scheduled.message || "");
      const code = /insufficient cpu/i.test(message)
        ? "POD_UNSCHEDULABLE_INSUFFICIENT_CPU"
        : /insufficient memory/i.test(message)
          ? "POD_UNSCHEDULABLE_INSUFFICIENT_MEMORY"
          : /taint/i.test(message)
            ? "POD_UNSCHEDULABLE_TAINT"
            : /persistentvolumeclaim|pvc/i.test(message)
              ? "POD_UNSCHEDULABLE_PVC"
              : "POD_UNSCHEDULABLE";
      addFinding({
        code,
        severity: "critical",
        ref,
        message: message || `${ref.kind}/${ref.namespace}/${ref.name} is unschedulable`,
        details: { reason: scheduled.reason, message },
        source: "condition",
        remediation: "manual",
      }, findings, evidence);
    }
  }
}

function addPodStatusFinding(
  code: string,
  severity: "critical" | "warning",
  pod: any,
  ref: KubernetesResourceRef,
  status: any,
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  addFinding({
    code,
    severity,
    ref,
    message: `${ref.kind}/${ref.namespace}/${ref.name} container ${status?.name || "unknown"}: ${code}`,
    details: {
      container: status?.name,
      restartCount: status?.restartCount,
      waiting: status?.state?.waiting,
      terminated: status?.state?.terminated || status?.lastState?.terminated,
      node: pod.spec?.nodeName,
    },
    source: "status",
    remediation: "approval_required",
  }, findings, evidence);
}

function inspectWorkloads(
  data: Record<string, any[]>,
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const [key, kind] of [
    ["deployments", "Deployment"],
    ["statefulsets", "StatefulSet"],
    ["daemonsets", "DaemonSet"],
  ] as const) {
    for (const workload of data[key]) {
      const desired = kind === "DaemonSet"
        ? Number(workload.status?.desiredNumberScheduled || 0)
        : Number(workload.spec?.replicas ?? workload.status?.replicas ?? 0);
      const ready = kind === "DaemonSet"
        ? Number(workload.status?.numberReady || 0)
        : Number(workload.status?.readyReplicas || 0);
      if (ready >= desired) continue;
      const ref = resourceRef(workload, kind);
      const progress = array(workload.status?.conditions).find(
        (condition) => condition?.type === "Progressing" && condition?.reason === "ProgressDeadlineExceeded"
      );
      addFinding({
        code: progress ? "ROLLOUT_PROGRESS_DEADLINE" : "WORKLOAD_REPLICAS_UNAVAILABLE",
        severity: "critical",
        ref,
        message: `${kind}/${ref.namespace}/${ref.name} ready ${ready}/${desired}`,
        details: { desired, ready, conditions: workload.status?.conditions },
        source: "status",
        remediation: "approval_required",
      }, findings, evidence);
    }
  }
}

function inspectServices(
  services: any[],
  endpointSlices: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  const slicesByService = new Map<string, any[]>();
  for (const slice of endpointSlices) {
    const namespace = String(slice.metadata?.namespace || "");
    const service = String(slice.metadata?.labels?.["kubernetes.io/service-name"] || "");
    if (!service) continue;
    const key = `${namespace}/${service}`;
    slicesByService.set(key, [...(slicesByService.get(key) || []), slice]);
  }
  for (const service of services) {
    if (!service.spec?.selector || service.spec?.type === "ExternalName") continue;
    const ref = resourceRef(service, "Service");
    const slices = slicesByService.get(`${ref.namespace || ""}/${ref.name}`) || [];
    const readyEndpoints = slices.flatMap((slice) => array(slice.endpoints)).filter(
      (endpoint) => endpoint?.conditions?.ready !== false && array(endpoint?.addresses).length > 0
    );
    if (readyEndpoints.length > 0) continue;
    addFinding({
      code: "SERVICE_NO_READY_ENDPOINTS",
      severity: "critical",
      ref,
      message: `Service/${ref.namespace}/${ref.name} has no ready EndpointSlice addresses`,
      details: { selector: service.spec.selector, endpointSliceCount: slices.length },
      source: "status",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectPvcs(
  pvcs: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const pvc of pvcs) {
    if (pvc.status?.phase !== "Pending") continue;
    const ref = resourceRef(pvc, "PersistentVolumeClaim");
    addFinding({
      code: "PVC_PENDING",
      severity: "critical",
      ref,
      message: `PVC/${ref.namespace}/${ref.name} is Pending`,
      details: { storageClassName: pvc.spec?.storageClassName, conditions: pvc.status?.conditions },
      source: "status",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectJobs(
  jobs: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const job of jobs) {
    const failed = Number(job.status?.failed || 0);
    const failedCondition = array(job.status?.conditions).find(
      (condition) => condition?.type === "Failed" && condition?.status === "True"
    );
    if (!failedCondition && failed === 0) continue;
    const ref = resourceRef(job, "Job");
    addFinding({
      code: "JOB_FAILED",
      severity: "critical",
      ref,
      message: `Job/${ref.namespace}/${ref.name} failed`,
      details: { failed, condition: failedCondition },
      source: "condition",
      remediation: "approval_required",
    }, findings, evidence);
  }
}

function inspectApiServices(
  apiServices: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const apiService of apiServices) {
    const available = array(apiService.status?.conditions).find(
      (condition) => condition?.type === "Available"
    );
    if (!available || available.status === "True") continue;
    const ref = resourceRef(apiService, "APIService");
    addFinding({
      code: "APISERVICE_UNAVAILABLE",
      severity: "warning",
      ref,
      message: `APIService/${ref.name} is unavailable`,
      details: { condition: available },
      source: "condition",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectIngresses(
  ingresses: any[],
  services: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  const serviceKeys = new Set(services.map((service) =>
    `${service.metadata?.namespace || ""}/${service.metadata?.name || ""}`
  ));
  for (const ingress of ingresses) {
    const ref = resourceRef(ingress, "Ingress");
    const backends = [
      ingress.spec?.defaultBackend,
      ...array(ingress.spec?.rules).flatMap((rule) =>
        array(rule?.http?.paths).map((path) => path?.backend)
      ),
    ].filter(Boolean);
    for (const backend of backends) {
      const serviceName = String(backend?.service?.name || "");
      if (!serviceName || serviceKeys.has(`${ref.namespace || ""}/${serviceName}`)) continue;
      addFinding({
        code: "INGRESS_BACKEND_SERVICE_MISSING",
        severity: "critical",
        ref,
        message: `Ingress/${ref.namespace}/${ref.name} references missing Service ${serviceName}`,
        details: { service: serviceName, port: backend?.service?.port },
        source: "status",
        remediation: "manual",
      }, findings, evidence);
    }
  }
}

function inspectHpas(
  hpas: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const hpa of hpas) {
    const inactive = array(hpa.status?.conditions).find((condition) =>
      ["AbleToScale", "ScalingActive"].includes(condition?.type) && condition?.status === "False"
    );
    if (!inactive) continue;
    const ref = resourceRef(hpa, "HorizontalPodAutoscaler");
    addFinding({
      code: "HPA_SCALING_INACTIVE",
      severity: "warning",
      ref,
      message: `HPA/${ref.namespace}/${ref.name} ${inactive.type}=False`,
      details: { condition: inactive },
      source: "condition",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectPdbs(
  pdbs: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const pdb of pdbs) {
    if (Number(pdb.status?.expectedPods || 0) === 0 || Number(pdb.status?.disruptionsAllowed || 0) > 0) continue;
    const ref = resourceRef(pdb, "PodDisruptionBudget");
    addFinding({
      code: "PDB_BLOCKS_EVICTION",
      severity: "warning",
      ref,
      message: `PDB/${ref.namespace}/${ref.name} allows no disruptions`,
      details: {
        currentHealthy: pdb.status?.currentHealthy,
        desiredHealthy: pdb.status?.desiredHealthy,
        expectedPods: pdb.status?.expectedPods,
      },
      source: "status",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectResourceQuotas(
  quotas: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  for (const quota of quotas) {
    const hard = quota.status?.hard || {};
    const used = quota.status?.used || {};
    const exhausted = Object.keys(hard).filter((key) =>
      typeof hard[key] === "string" && hard[key] === used[key]
    );
    if (exhausted.length === 0) continue;
    const ref = resourceRef(quota, "ResourceQuota");
    addFinding({
      code: "RESOURCE_QUOTA_EXHAUSTED",
      severity: "warning",
      ref,
      message: `ResourceQuota/${ref.namespace}/${ref.name} exhausted: ${exhausted.join(", ")}`,
      details: { exhausted, hard, used },
      source: "status",
      remediation: "manual",
    }, findings, evidence);
  }
}

function inspectWebhooks(
  configurations: any[],
  services: any[],
  endpointSlices: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  const serviceKeys = new Set(services.map((service) =>
    `${service.metadata?.namespace || ""}/${service.metadata?.name || ""}`
  ));
  const readyBackendKeys = new Set<string>();
  for (const slice of endpointSlices) {
    if (!array(slice.endpoints).some((endpoint) =>
      endpoint?.conditions?.ready !== false && array(endpoint?.addresses).length > 0
    )) continue;
    readyBackendKeys.add(
      `${slice.metadata?.namespace || ""}/${slice.metadata?.labels?.["kubernetes.io/service-name"] || ""}`
    );
  }
  for (const configuration of configurations) {
    const ref = resourceRef(configuration, configuration.kind || "WebhookConfiguration");
    for (const webhook of array(configuration.webhooks)) {
      const service = webhook?.clientConfig?.service;
      if (!service?.namespace || !service?.name) continue;
      const key = `${service.namespace}/${service.name}`;
      if (serviceKeys.has(key) && readyBackendKeys.has(key)) continue;
      addFinding({
        code: "WEBHOOK_BACKEND_UNAVAILABLE",
        severity: "critical",
        ref,
        message: `${ref.kind}/${ref.name} webhook backend ${key} is unavailable`,
        details: {
          webhook: webhook?.name,
          service_exists: serviceKeys.has(key),
          ready_endpoints: readyBackendKeys.has(key),
        },
        source: "status",
        remediation: "manual",
      }, findings, evidence);
    }
  }
}

function attachMatchingEvents(
  events: any[],
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  const refs = new Map<string, KubernetesDiagnosticFinding>();
  for (const finding of findings) {
    if (finding.resource.uid) refs.set(finding.resource.uid, finding);
  }
  for (const event of events) {
    const uid = String(event.involvedObject?.uid || "");
    const finding = refs.get(uid);
    if (!finding) continue;
    const id = `event:${event.metadata?.uid || event.metadata?.name || evidence.length}`;
    evidence.push({
      id,
      source: "event",
      resource: finding.resource,
      observed_at: String(event.lastTimestamp || event.eventTime || event.metadata?.creationTimestamp || new Date().toISOString()),
      message: `${event.reason || "Event"}: ${event.message || ""}`.trim(),
      details: { count: event.count, type: event.type },
    });
    finding.evidence_refs.push(id);
  }
}

function addFinding(
  input: {
    code: string;
    severity: "critical" | "warning" | "info";
    ref: KubernetesResourceRef;
    message: string;
    details?: Record<string, unknown>;
    source: KubernetesDiagnosticEvidence["source"];
    remediation: KubernetesDiagnosticFinding["remediation_class"];
  },
  findings: KubernetesDiagnosticFinding[],
  evidence: KubernetesDiagnosticEvidence[]
): void {
  const id = `evidence:${input.code}:${input.ref.uid || `${input.ref.namespace || "cluster"}:${input.ref.name}`}`;
  evidence.push({
    id,
    source: input.source,
    resource: input.ref,
    observed_at: new Date().toISOString(),
    message: input.message,
    details: input.details,
  });
  findings.push({
    code: input.code,
    severity: input.severity,
    confidence: "confirmed",
    resource: input.ref,
    message: input.message,
    evidence_refs: [id],
    remediation_class: input.remediation,
  });
}

function determineStatus(
  findings: KubernetesDiagnosticFinding[],
  gaps: string[]
): KubernetesDiagnosticReport["status"] {
  if (findings.length > 0) return "root_cause_confirmed";
  if (gaps.some((gap) => !gap.includes(":optional:"))) {
    return "blocked_by_missing_capability";
  }
  return "healthy";
}

function buildSummary(
  status: KubernetesDiagnosticReport["status"],
  findings: KubernetesDiagnosticFinding[],
  gaps: string[],
  truncated: boolean
): string {
  if (status === "healthy") return "已完成必要检查，未发现 Kubernetes API 可观测异常。";
  if (status === "blocked_by_missing_capability") {
    return `必要检查未完成，不能判断集群正常：${gaps.join(", ")}`;
  }
  const suffix = truncated ? "，结果已截断" : "";
  return `发现 ${findings.length} 个有直接证据的 Kubernetes 异常${suffix}。`;
}

function buildImpact(findings: KubernetesDiagnosticFinding[]): string[] {
  return [...new Set(findings.map((item) =>
    `${item.resource.kind}/${item.resource.namespace ? `${item.resource.namespace}/` : ""}${item.resource.name}`
  ))];
}

function buildRepairProposals(findings: KubernetesDiagnosticFinding[]): Array<Record<string, unknown>> {
  const proposals: Array<Record<string, unknown>> = [];
  if (findings.some((item) => item.code === "POD_EVICTED")) {
    proposals.push({ operation: "cleanup_terminal_pods", approval_required: true });
  }
  if (findings.some((item) => item.code.startsWith("ROLLOUT_") || item.code === "WORKLOAD_REPLICAS_UNAVAILABLE")) {
    proposals.push({ operation: "manage_rollout", approval_required: true });
  }
  return proposals;
}

function buildManualChecks(
  findings: KubernetesDiagnosticFinding[],
  gaps: string[]
): string[] {
  const checks = gaps.map((gap) => `补充或恢复 ${gap} 查询能力`);
  if (findings.some((item) => item.code.startsWith("NODE_"))) {
    checks.push("检查对应节点的 kubelet、容器运行时和主机资源使用情况");
  }
  return checks;
}

function emptyReport(
  contextId: string,
  status: KubernetesDiagnosticReport["status"],
  gaps: string[]
): KubernetesDiagnosticReport {
  return {
    context_id: contextId,
    status,
    summary: "Kubernetes API 不可达，无法继续资源层诊断。",
    impact: [],
    findings: [],
    evidence: [],
    excluded_causes: [],
    capability_gaps: gaps,
    proposed_repairs: [],
    manual_checks: ["检查 Kubernetes API 地址、网络、TLS 和认证状态"],
    verification: null,
    truncated: false,
    checked_scopes: [],
  };
}

function namespaceIncluded(item: any, namespaces?: string[]): boolean {
  if (!namespaces || namespaces.length === 0) return true;
  const namespace = item?.metadata?.namespace;
  return !namespace || namespaces.includes(namespace);
}

function resourceRef(value: any, fallbackKind: string): KubernetesResourceRef {
  return {
    kind: String(value?.kind || fallbackKind),
    name: String(value?.metadata?.name || "unknown"),
    ...(value?.metadata?.namespace ? { namespace: String(value.metadata.namespace) } : {}),
    ...(value?.metadata?.uid ? { uid: String(value.metadata.uid) } : {}),
  };
}

function itemsOf(value: unknown): any[] {
  if (!value || typeof value !== "object") return [];
  const items = (value as { items?: unknown }).items;
  return Array.isArray(items) ? items : [];
}

function array(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function requireContextId(input: DiagnoseClusterInput): string {
  for (const value of [input.context_id, input.contextId, input.region_name, input.regionName]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  throw new Error("context_id or region_name is required");
}

function requireText(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${field} is required`);
}

function diagnosticResourcePath(kind: string, namespace: string, name: string): string {
  const key = kind.replace(/\s+/g, "").toLowerCase();
  const mappings: Record<string, { prefix: string; resource: string; namespaced: boolean }> = {
    pod: { prefix: "/api/v1", resource: "pods", namespaced: true },
    node: { prefix: "/api/v1", resource: "nodes", namespaced: false },
    deployment: { prefix: "/apis/apps/v1", resource: "deployments", namespaced: true },
    statefulset: { prefix: "/apis/apps/v1", resource: "statefulsets", namespaced: true },
    daemonset: { prefix: "/apis/apps/v1", resource: "daemonsets", namespaced: true },
    job: { prefix: "/apis/batch/v1", resource: "jobs", namespaced: true },
    pvc: { prefix: "/api/v1", resource: "persistentvolumeclaims", namespaced: true },
    persistentvolumeclaim: { prefix: "/api/v1", resource: "persistentvolumeclaims", namespaced: true },
  };
  const mapping = mappings[key];
  if (!mapping) throw new Error(`unsupported diagnostic kind: ${kind}`);
  if (mapping.namespaced && !namespace) throw new Error("namespace is required");
  return mapping.namespaced
    ? `${mapping.prefix}/namespaces/${encodeURIComponent(namespace)}/${mapping.resource}/${encodeURIComponent(name)}`
    : `${mapping.prefix}/${mapping.resource}/${encodeURIComponent(name)}`;
}
