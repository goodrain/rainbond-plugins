import type { RequestActor } from "../../../shared/types.js";
import type { CallToolOptions } from "../rainbond-mcp/client.js";
import type { RainbondQueryToolClient } from "../rainbond-mcp/query-tools.js";
import type { McpToolDefinition, McpToolResult } from "../rainbond-mcp/types.js";
import type { KubeOperationService } from "./kube-operation-service.js";
import type { KubernetesLicenseAuthorizer } from "./kubernetes-license-service.js";
import { classifyMcpError } from "../../telemetry/mcp-error-classifier.js";

export const KUBE_TOOL_NAMES = {
  listResources: "rainbond_kube_list_resources",
  getLogs: "rainbond_kube_get_logs",
  describeResource: "rainbond_kube_describe_resource",
  createResource: "rainbond_kube_create_resource",
  restartWorkload: "rainbond_kube_restart_workload",
  scaleWorkload: "rainbond_kube_scale_workload",
  patchResource: "rainbond_kube_patch_resource",
  deleteResource: "rainbond_kube_delete_resource",
  discoverApiResources: "rainbond_kube_discover_api_resources",
  queryResources: "rainbond_kube_query_resources",
  getResourceMetrics: "rainbond_kube_get_resource_metrics",
  getRolloutStatus: "rainbond_kube_get_rollout_status",
  diagnoseCluster: "rainbond_kube_diagnose_cluster",
  diagnoseResource: "rainbond_kube_diagnose_resource",
  waitCondition: "rainbond_kube_wait_condition",
  execDiagnostic: "rainbond_kube_exec_diagnostic",
  manageRollout: "rainbond_kube_manage_rollout",
  manageNode: "rainbond_kube_manage_node",
  cleanupPods: "rainbond_kube_cleanup_pods",
  expandPvc: "rainbond_kube_expand_pvc",
  manageJob: "rainbond_kube_manage_job",
} as const;

const KUBE_TOOL_NAME_SET = new Set<string>(Object.values(KUBE_TOOL_NAMES));
const KUBE_INTERACTIVE_ONLY_TOOL_NAMES = new Set<string>([
  KUBE_TOOL_NAMES.createResource,
  KUBE_TOOL_NAMES.restartWorkload,
  KUBE_TOOL_NAMES.scaleWorkload,
  KUBE_TOOL_NAMES.patchResource,
  KUBE_TOOL_NAMES.deleteResource,
  KUBE_TOOL_NAMES.execDiagnostic,
  KUBE_TOOL_NAMES.manageRollout,
  KUBE_TOOL_NAMES.manageNode,
  KUBE_TOOL_NAMES.cleanupPods,
  KUBE_TOOL_NAMES.expandPvc,
  KUBE_TOOL_NAMES.manageJob,
]);

const targetProperties = {
  region_name: {
    type: "string",
    description:
      "Rainbond region name. Preferred when context_id is not known.",
  },
  context_id: {
    type: "string",
    description: "Kubernetes kubeconfig context id. Optional when region_name is provided.",
  },
  namespace: { type: "string", description: "Kubernetes namespace." },
  kind: {
    type: "string",
    enum: [
      "Pod",
      "Service",
      "Ingress",
      "Event",
      "ConfigMap",
      "Secret",
      "Deployment",
      "StatefulSet",
      "DaemonSet",
    ],
  },
  name: { type: "string" },
};

export const KUBE_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: KUBE_TOOL_NAMES.listResources,
    description: "List or get Kubernetes resources in an explicit context. Use namespace='all' or omit namespace to list namespaced resources across all namespaces.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        selector: { type: "string", description: "Optional label selector." },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["kind"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.getLogs,
    description: "Read recent logs from a Kubernetes Pod.",
    inputSchema: {
      type: "object",
      properties: {
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        name: { type: "string", description: "Pod name." },
        container: { type: "string" },
        tail_lines: { type: "integer", minimum: 1, maximum: 1000 },
        previous: { type: "boolean" },
        since_seconds: { type: "integer", minimum: 1, maximum: 86400 },
        timestamps: { type: "boolean" },
        max_bytes: { type: "integer", minimum: 1024, maximum: 524288 },
      },
      required: ["namespace", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.describeResource,
    description: "Get a Kubernetes resource and related events.",
    inputSchema: {
      type: "object",
      properties: targetProperties,
      required: ["namespace", "kind", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.createResource,
    description:
      "Create an allowed Kubernetes resource from a manifest. Allowed kinds: Pod, Deployment, ConfigMap. This requires approval.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        manifest: {
          type: "object",
          description:
            "Kubernetes manifest object. kind must be Pod, Deployment, or ConfigMap; metadata.name is required.",
        },
      },
      required: ["namespace", "manifest"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.restartWorkload,
    description: "Restart a Deployment, StatefulSet, or DaemonSet by patching restartedAt.",
    inputSchema: {
      type: "object",
      properties: targetProperties,
      required: ["namespace", "kind", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.scaleWorkload,
    description: "Scale a Deployment or StatefulSet replica count.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        replicas: { type: "integer", minimum: 0 },
      },
      required: ["namespace", "kind", "name", "replicas"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.patchResource,
    description: "Apply a controlled merge or strategic patch to a Kubernetes resource.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        patch: { type: "object" },
        patch_type: { type: "string", enum: ["merge", "strategic"] },
      },
      required: ["namespace", "kind", "name", "patch"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.deleteResource,
    description: "Delete a Kubernetes resource. This is high risk and requires approval.",
    inputSchema: {
      type: "object",
      properties: targetProperties,
      required: ["namespace", "kind", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.discoverApiResources,
    description: "L1 read-only: discover Kubernetes API resources available in an explicit cluster context.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        api_group: { type: "string" },
      },
    },
  },
  {
    name: KUBE_TOOL_NAMES.queryResources,
    description: "L1 read-only: safely GET or LIST a discovered Kubernetes resource. Secret data and dangerous subresources are never returned.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        group_version: { type: "string" },
        resource: { type: "string" },
        namespace: targetProperties.namespace,
        name: targetProperties.name,
        label_selector: { type: "string" },
        field_selector: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        continue_token: { type: "string" },
      },
      required: ["group_version", "resource"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.getResourceMetrics,
    description: "L1 read-only: read Kubernetes metrics.k8s.io Pod or Node usage. Unavailable metrics are reported as a capability gap.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        kind: { type: "string", enum: ["Pod", "Node"] },
        name: targetProperties.name,
      },
      required: ["kind"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.getRolloutStatus,
    description: "L1 read-only: inspect workload rollout status, revision, conditions and replica convergence.",
    inputSchema: {
      type: "object",
      properties: targetProperties,
      required: ["namespace", "kind", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.diagnoseCluster,
    description: "L1 read-only: run deterministic Kubernetes diagnostics and return status, findings, evidence, gaps and truncation state. Never treat an incomplete scan as healthy.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespaces: { type: "array", items: { type: "string" }, maxItems: 20 },
        lookback_seconds: { type: "integer", minimum: 60, maximum: 86400 },
        max_findings: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: KUBE_TOOL_NAMES.diagnoseResource,
    description: "L1 read-only: diagnose a Kubernetes resource and its related events and owner state with deterministic evidence.",
    inputSchema: {
      type: "object",
      properties: targetProperties,
      required: ["kind", "name"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.waitCondition,
    description: "L1 read-only verification: wait for an explicit Kubernetes condition. A write request succeeding is not repair success without this verification.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        condition_type: { type: "string" },
        condition_status: { type: "string", enum: ["True", "False", "Unknown"] },
        timeout_seconds: { type: "integer", minimum: 1, maximum: 300 },
      },
      required: ["kind", "name", "condition_type"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.execDiagnostic,
    description: "L2 approval-required: run one fixed, read-only diagnostic operation in a Pod after L1 evidence. Arbitrary commands, shells, stdin and TTY are forbidden.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        pod: { type: "string" },
        container: { type: "string" },
        operation: { type: "string", enum: ["process_snapshot", "listening_ports", "filesystem_usage", "dns_lookup", "tcp_connect", "http_get", "route_summary"] },
        arguments: { type: "object" },
      },
      required: ["namespace", "pod", "container", "operation"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.manageRollout,
    description: "L3 approval-required: dry-run or manage a Deployment, StatefulSet or DaemonSet rollout with preconditions and verification.",
    inputSchema: {
      type: "object",
      properties: {
        ...targetProperties,
        operation: { type: "string", enum: ["restart", "pause", "resume", "rollback", "scale"] },
        revision: { type: "integer", minimum: 1 },
        replicas: { type: "integer", minimum: 0 },
        dry_run: { type: "boolean" },
        precheck_hash: { type: "string" },
      },
      required: ["namespace", "kind", "name", "operation"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.manageNode,
    description: "L3 approval-required: dry-run or cordon, safely drain, or uncordon one Kubernetes Node.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        name: targetProperties.name,
        operation: { type: "string", enum: ["cordon", "drain", "uncordon"] },
        dry_run: { type: "boolean" },
        precheck_hash: { type: "string" },
      },
      required: ["name", "operation"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.cleanupPods,
    description: "L3 approval-required: dry-run or delete only terminal Succeeded, Failed or Evicted Pods with bounded selection.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        selector: { type: "string" },
        max_pods: { type: "integer", minimum: 1, maximum: 100 },
        dry_run: { type: "boolean" },
        precheck_hash: { type: "string" },
      },
      required: ["namespace"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.expandPvc,
    description: "L3 approval-required: dry-run or expand a PVC when its StorageClass supports expansion. Shrinking is forbidden.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        name: targetProperties.name,
        size: { type: "string" },
        dry_run: { type: "boolean" },
        precheck_hash: { type: "string" },
      },
      required: ["namespace", "name", "size"],
    },
  },
  {
    name: KUBE_TOOL_NAMES.manageJob,
    description: "L3 approval-required: dry-run or retry a Job, suspend/resume a CronJob, or trigger a Job from its existing template.",
    inputSchema: {
      type: "object",
      properties: {
        region_name: targetProperties.region_name,
        context_id: targetProperties.context_id,
        namespace: targetProperties.namespace,
        kind: { type: "string", enum: ["Job", "CronJob"] },
        name: targetProperties.name,
        operation: { type: "string", enum: ["retry", "suspend", "resume", "trigger"] },
        dry_run: { type: "boolean" },
        precheck_hash: { type: "string" },
      },
      required: ["namespace", "kind", "name", "operation"],
    },
  },
];

export function isKubernetesToolName(name: string): boolean {
  return KUBE_TOOL_NAME_SET.has(name);
}

export function isKubernetesReadOnlyToolName(name: string): boolean {
  return (
    name === KUBE_TOOL_NAMES.listResources ||
    name === KUBE_TOOL_NAMES.getLogs ||
    name === KUBE_TOOL_NAMES.describeResource ||
    name === KUBE_TOOL_NAMES.discoverApiResources ||
    name === KUBE_TOOL_NAMES.queryResources ||
    name === KUBE_TOOL_NAMES.getResourceMetrics ||
    name === KUBE_TOOL_NAMES.getRolloutStatus ||
    name === KUBE_TOOL_NAMES.diagnoseCluster ||
    name === KUBE_TOOL_NAMES.diagnoseResource ||
    name === KUBE_TOOL_NAMES.waitCondition
  );
}

export function createKubernetesToolClient(input: {
  delegate: RainbondQueryToolClient;
  actor: RequestActor;
  operationService: KubeOperationService;
  runId?: string;
  licenseAuthorizer?: KubernetesLicenseAuthorizer;
}): RainbondQueryToolClient {
  let consoleCatalogFailed = false;
  return {
    async listTools() {
      let tools: McpToolDefinition[];
      try {
        tools = await input.delegate.listTools();
        consoleCatalogFailed = false;
      } catch (error) {
        if (!isEnterpriseAdmin(input.actor)) {
          throw error;
        }
        console.warn("[mcp-catalog] delegated Console catalog unavailable", {
          errorCode: classifyMcpError(
            error instanceof Error ? error.message : ""
          ),
          sourceSystem: input.actor.sourceSystem || "unknown",
        });
        consoleCatalogFailed = true;
        tools = [];
      }
      if (!isEnterpriseAdmin(input.actor)) {
        return tools;
      }
      let kubernetesLicensed = true;
      if (input.licenseAuthorizer) {
        try {
          kubernetesLicensed =
            await input.licenseAuthorizer.hasAnyLicensedContext();
        } catch (error) {
          console.warn("[mcp-catalog] Kubernetes license discovery unavailable", {
            phase: "kubernetes_license",
            errorCode: classifyMcpError(
              error instanceof Error ? error.message : ""
            ),
            sourceSystem: input.actor.sourceSystem || "unknown",
            enterpriseAdmin: true,
          });
          kubernetesLicensed = false;
        }
      }
      if (!kubernetesLicensed) {
        return tools.filter((tool) => !isKubernetesToolName(tool.name));
      }
      const visibleDelegatedTools = isScheduledActor(input.actor)
        ? tools.filter((tool) => !KUBE_INTERACTIVE_ONLY_TOOL_NAMES.has(tool.name))
        : tools;
      const existing = new Set(visibleDelegatedTools.map((tool) => tool.name));
      const localDefinitions = isScheduledActor(input.actor)
        ? KUBE_TOOL_DEFINITIONS.filter(
            (tool) => !KUBE_INTERACTIVE_ONLY_TOOL_NAMES.has(tool.name)
          )
        : KUBE_TOOL_DEFINITIONS;
      return [
        ...visibleDelegatedTools,
        ...localDefinitions.filter((tool) => !existing.has(tool.name)),
      ];
    },
    async getAvailability() {
      if (consoleCatalogFailed) {
        return {
          consoleMcp: {
            status: "unavailable" as const,
            errorCode: isInternalFeishuActor(input.actor)
              ? "feishu_console_mcp_unavailable"
              : "console_mcp_unavailable",
          },
        };
      }
      return input.delegate.getAvailability
        ? input.delegate.getAvailability()
        : { consoleMcp: { status: "available" as const } };
    },
    async callTool<T = unknown>(
      name: string,
      arguments_: Record<string, unknown>,
      options?: CallToolOptions
    ): Promise<McpToolResult<T>> {
      if (!isKubernetesToolName(name)) {
        return input.delegate.callTool<T>(name, arguments_, options);
      }
      if (!isEnterpriseAdmin(input.actor)) {
        return {
          isError: true,
          structuredContent: {
            error: "Only enterprise administrators can use Kubernetes tools.",
          } as T,
          content: [
            {
              type: "text",
              text: "Only enterprise administrators can use Kubernetes tools.",
            },
          ],
        };
      }
      if (input.licenseAuthorizer) {
        const contextId =
          readScopeString(arguments_, "context_id", "contextId") ||
          readScopeString(arguments_, "region_name", "regionName");
        const allowed = contextId
          ? (await input.licenseAuthorizer.checkContext(contextId)).allowed
          : await input.licenseAuthorizer.hasAnyLicensedContext();
        if (!allowed) return licenseDenied<T>();
      }
      if (
        isScheduledActor(input.actor) &&
        KUBE_INTERACTIVE_ONLY_TOOL_NAMES.has(name)
      ) {
        return denied<T>("scheduled_kube_interactive_tool_denied");
      }
      if (name === KUBE_TOOL_NAMES.execDiagnostic) {
        if (!input.runId) return denied<T>("kube_diagnostic_run_unavailable");
        arguments_ = { ...arguments_, diagnostic_run_id: input.runId };
      }
      let guardedArguments = arguments_;
      if (isInternalFeishuActor(input.actor)) {
        const guarded = guardFeishuKubeArguments(arguments_);
        if (!guarded) return denied<T>("feishu_kube_scope_denied");
        guardedArguments = guarded;
      }
      const structuredContent = options
        ? await input.operationService.callTool(name, guardedArguments, options)
        : await input.operationService.callTool(name, guardedArguments);
      const isError = structuredContent.isError === true;
      return {
        isError,
        structuredContent: structuredContent as T,
        content: [
          {
            type: "text",
            text: JSON.stringify(structuredContent),
          },
        ],
      };
    },
  };
}

function licenseDenied<T>(): McpToolResult<T> {
  const error = {
    code: "license_not_entitled",
    message: "当前集群未获得有效授权，无法使用 Kubernetes 运维能力。",
  };
  return {
    isError: true,
    structuredContent: { error } as T,
    content: [{ type: "text", text: JSON.stringify({ error }) }],
  };
}

function isEnterpriseAdmin(actor: RequestActor): boolean {
  return (
    (Array.isArray(actor.roles) && actor.roles.includes("enterprise_admin")) ||
    Boolean(
      actor.authMode === "internal" &&
        actor.sourceSystem === "feishu" &&
        actor.groupDelegation?.groupPolicyId &&
        actor.groupDelegation.memberGrantId &&
        actor.groupDelegation.delegatedByUserId &&
        Number.isInteger(actor.groupDelegation.policyRevision) &&
        actor.groupDelegation.policyRevision > 0
    )
  );
}

function isInternalFeishuActor(actor: RequestActor): boolean {
  return actor.authMode === "internal" && actor.sourceSystem === "feishu";
}

function isScheduledActor(actor: RequestActor): boolean {
  return actor.sourceSystem === "scheduled_task" || actor.sourceSystem === "scheduled_task_test";
}

function guardFeishuKubeArguments(
  input: Record<string, unknown>
): Record<string, unknown> | null {
  const regionName = readScopeString(input, "region_name", "regionName");
  const contextId = readScopeString(input, "context_id", "contextId");
  const hasRegionInput = "region_name" in input || "regionName" in input;
  const hasContextInput = "context_id" in input || "contextId" in input;
  if ((hasRegionInput && !regionName) || (hasContextInput && !contextId)) {
    return null;
  }
  const resolvedContextId = contextId || regionName;
  if (!resolvedContextId) return null;
  if (containsDeniedKubeSemantic(input)) return null;
  return {
    ...input,
    ...(regionName ? { region_name: regionName } : {}),
    context_id: resolvedContextId,
  };
}

function readScopeString(
  input: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  const values = new Set<string>();
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) values.add(value.trim());
  }
  return values.size === 1 ? [...values][0] : undefined;
}

function containsDeniedKubeSemantic(value: unknown, key = ""): boolean {
  if (typeof value === "string") {
    const normalized = value.toLowerCase();
    if (key.toLowerCase() === "kind") {
      return normalized === "secret" || normalized === "tokenrequest";
    }
    return /(^|[/_-])(exec|attach|port-forward|portforward)([/_-]|$)/.test(
      normalized
    );
  }
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsDeniedKubeSemantic(item, key));
  }
  return Object.entries(value as Record<string, unknown>).some(
    ([nestedKey, nested]) => containsDeniedKubeSemantic(nested, nestedKey)
  );
}

function denied<T>(code: string): McpToolResult<T> {
  return {
    isError: true,
    structuredContent: { error: { code, message: code } } as T,
    content: [{ type: "text", text: code }],
  };
}
