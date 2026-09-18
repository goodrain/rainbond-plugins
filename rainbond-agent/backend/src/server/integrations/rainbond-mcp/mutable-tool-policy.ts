import type { ApprovalScope, RiskLevel } from "../../../shared/types.js";
import { normalizeArgvParameterNames } from "./sensitive-tool-data.js";

export interface MutableToolPolicyEntry {
  name: string;
  scope: ApprovalScope;
  riskLevel: RiskLevel;
  approvalMessage: string;
  allowDirectExecution: boolean;
}

const component = "component" as const;
const app = "app" as const;
const team = "team" as const;
const enterprise = "enterprise" as const;

export const MUTABLE_TOOL_POLICY_LIST: MutableToolPolicyEntry[] = [
  { name: "rainbond_install_platform_plugin", scope: enterprise, riskLevel: "medium", approvalMessage: "安装平台插件 {plugin}", allowDirectExecution: false },
  { name: "rainbond_create_ai_engine_model_download", scope: team, riskLevel: "medium", approvalMessage: "下载 AI 模型 {model}", allowDirectExecution: false },
  { name: "rainbond_delete_ai_engine_team_model", scope: team, riskLevel: "high", approvalMessage: "删除 AI 模型 {model}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_create_ai_engine_instance", scope: team, riskLevel: "medium", approvalMessage: "创建 AI 模型实例 {instance}", allowDirectExecution: false },
  { name: "rainbond_update_ai_engine_instance_state", scope: team, riskLevel: "medium", approvalMessage: "将 AI 模型实例 {instance} 切换为 {target_state}", allowDirectExecution: false },
  { name: "rainbond_delete_ai_engine_instance", scope: team, riskLevel: "high", approvalMessage: "删除 AI 模型实例 {instance}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_build_component", scope: component, riskLevel: "medium", approvalMessage: "构建并部署组件 {component}", allowDirectExecution: false },
  { name: "rainbond_build_helm_app", scope: app, riskLevel: "medium", approvalMessage: "为应用 {app} 生成 Helm 模板并写入当前应用", allowDirectExecution: false },
  { name: "rainbond_change_component_image", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的镜像", allowDirectExecution: false },
  { name: "rainbond_check_component", scope: component, riskLevel: "low", approvalMessage: "重新触发组件 {component} 的源码检测", allowDirectExecution: true },
  { name: "rainbond_check_helm_app", scope: app, riskLevel: "low", approvalMessage: "校验 Helm 应用参数", allowDirectExecution: true },
  { name: "rainbond_check_yaml_app", scope: app, riskLevel: "low", approvalMessage: "校验 YAML/Compose 应用", allowDirectExecution: true },
  { name: "rainbond_close_apps", scope: app, riskLevel: "medium", approvalMessage: "批量停止当前应用下组件", allowDirectExecution: false },
  { name: "rainbond_complete_app_share", scope: app, riskLevel: "low", approvalMessage: "完成应用分享流程", allowDirectExecution: false },
  { name: "rainbond_copy_app", scope: app, riskLevel: "medium", approvalMessage: "复制应用 {app}", allowDirectExecution: false },
  { name: "rainbond_create_app", scope: team, riskLevel: "medium", approvalMessage: "创建应用 {app}", allowDirectExecution: false },
  { name: "rainbond_create_app_from_snapshot_version", scope: app, riskLevel: "medium", approvalMessage: "从快照版本创建应用", allowDirectExecution: false },
  { name: "rainbond_create_app_from_yaml", scope: app, riskLevel: "medium", approvalMessage: "基于 YAML/Compose 创建应用", allowDirectExecution: false },
  { name: "rainbond_create_app_share_record", scope: app, riskLevel: "low", approvalMessage: "创建应用分享记录", allowDirectExecution: false },
  { name: "rainbond_create_app_upgrade_record", scope: app, riskLevel: "low", approvalMessage: "创建应用升级记录", allowDirectExecution: true },
  { name: "rainbond_create_app_version_snapshot", scope: app, riskLevel: "low", approvalMessage: "为应用创建快照", allowDirectExecution: true },
  { name: "rainbond_create_component", scope: component, riskLevel: "medium", approvalMessage: "创建组件 {component}", allowDirectExecution: false },
  { name: "rainbond_create_component_from_image", scope: component, riskLevel: "medium", approvalMessage: "基于镜像创建组件 {component}", allowDirectExecution: false },
  { name: "rainbond_create_component_from_local_package", scope: component, riskLevel: "medium", approvalMessage: "基于本地软件包创建组件 {component}", allowDirectExecution: false },
  { name: "rainbond_create_component_from_package", scope: component, riskLevel: "medium", approvalMessage: "基于上传软件包创建组件 {component}", allowDirectExecution: false },
  { name: "rainbond_create_component_from_source", scope: component, riskLevel: "medium", approvalMessage: "基于源码创建组件 {component}", allowDirectExecution: false },
  { name: "rainbond_create_gateway_rules", scope: app, riskLevel: "medium", approvalMessage: "为组件 {component} 创建网关规则", allowDirectExecution: false },
  { name: "rainbond_create_region", scope: enterprise, riskLevel: "medium", approvalMessage: "创建集群 {region}", allowDirectExecution: false },
  { name: "rainbond_delete_app", scope: app, riskLevel: "high", approvalMessage: "删除应用 {app}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_delete_app_share_record", scope: app, riskLevel: "high", approvalMessage: "删除应用分享记录，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_delete_app_version_rollback_record", scope: app, riskLevel: "high", approvalMessage: "删除应用回滚记录，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_delete_app_version_snapshot", scope: app, riskLevel: "high", approvalMessage: "删除应用快照，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_delete_component", scope: component, riskLevel: "high", approvalMessage: "删除组件 {component}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_delete_package_upload", scope: component, riskLevel: "low", approvalMessage: "删除软件包上传会话", allowDirectExecution: true },
  { name: "rainbond_delete_region", scope: enterprise, riskLevel: "high", approvalMessage: "删除集群 {region}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_deploy_app_upgrade_record", scope: app, riskLevel: "medium", approvalMessage: "部署升级记录并变更应用运行版本", allowDirectExecution: false },
  { name: "rainbond_execute_app_upgrade_record", scope: app, riskLevel: "medium", approvalMessage: "执行应用升级记录", allowDirectExecution: false },
  { name: "rainbond_giveup_app_share", scope: app, riskLevel: "low", approvalMessage: "放弃应用分享流程", allowDirectExecution: false },
  { name: "rainbond_horizontal_scale_component", scope: component, riskLevel: "medium", approvalMessage: "调整组件 {component} 的实例数", allowDirectExecution: false },
  { name: "rainbond_init_package_upload", scope: component, riskLevel: "low", approvalMessage: "初始化软件包上传会话", allowDirectExecution: true },
  { name: "rainbond_install_app_by_market", scope: app, riskLevel: "medium", approvalMessage: "从市场安装应用 {market}", allowDirectExecution: false },
  { name: "rainbond_install_app_model", scope: app, riskLevel: "medium", approvalMessage: "安装模板 {template}", allowDirectExecution: false },
  { name: "rainbond_manage_component_autoscaler", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的伸缩策略", allowDirectExecution: false },
  { name: "rainbond_manage_component_connection_envs", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的连接信息", allowDirectExecution: false },
  { name: "rainbond_manage_component_dependency", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的依赖关系", allowDirectExecution: false },
  { name: "rainbond_manage_component_envs", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的环境变量", allowDirectExecution: false },
  { name: "rainbond_manage_component_ports", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的端口配置", allowDirectExecution: false },
  { name: "rainbond_manage_component_probe", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的探针配置", allowDirectExecution: false },
  { name: "rainbond_manage_component_storage", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的存储配置", allowDirectExecution: false },
  { name: "rainbond_operate_app", scope: component, riskLevel: "medium", approvalMessage: "对应用执行 {action} 操作", allowDirectExecution: false },
  { name: "rainbond_rollback_app_upgrade_record", scope: app, riskLevel: "medium", approvalMessage: "回滚应用升级记录", allowDirectExecution: false },
  { name: "rainbond_rollback_app_version_snapshot", scope: app, riskLevel: "medium", approvalMessage: "回滚到应用快照版本", allowDirectExecution: false },
  { name: "rainbond_start_app_share_event", scope: app, riskLevel: "low", approvalMessage: "启动应用分享流程", allowDirectExecution: false },
  { name: "rainbond_submit_app_share_info", scope: app, riskLevel: "low", approvalMessage: "提交应用分享信息", allowDirectExecution: false },
  { name: "rainbond_update_component_build_source", scope: component, riskLevel: "medium", approvalMessage: "修改组件 {component} 的构建源", allowDirectExecution: false },
  { name: "rainbond_update_region", scope: enterprise, riskLevel: "medium", approvalMessage: "更新集群 {region}", allowDirectExecution: false },
  { name: "rainbond_upgrade_app", scope: app, riskLevel: "medium", approvalMessage: "执行应用 {app} 的升级流程", allowDirectExecution: false },
  { name: "rainbond_upload_package_file", scope: component, riskLevel: "low", approvalMessage: "上传软件包文件", allowDirectExecution: true },
  { name: "rainbond_vertical_scale_component", scope: component, riskLevel: "medium", approvalMessage: "调整组件 {component} 的资源配置", allowDirectExecution: false },
  { name: "rainbond_kube_create_resource", scope: enterprise, riskLevel: "medium", approvalMessage: "创建 Kubernetes {kind} {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_restart_workload", scope: enterprise, riskLevel: "medium", approvalMessage: "重启 Kubernetes {kind} {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_scale_workload", scope: enterprise, riskLevel: "medium", approvalMessage: "调整 Kubernetes {kind} {resource} 的副本数", allowDirectExecution: false },
  { name: "rainbond_kube_patch_resource", scope: enterprise, riskLevel: "medium", approvalMessage: "修改 Kubernetes {kind} {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_delete_resource", scope: enterprise, riskLevel: "high", approvalMessage: "删除 Kubernetes {kind} {resource}，该操作可能不可逆", allowDirectExecution: false },
  { name: "rainbond_kube_exec_diagnostic", scope: enterprise, riskLevel: "high", approvalMessage: "在 Kubernetes Pod {resource} 内执行受限诊断", allowDirectExecution: false },
  { name: "rainbond_kube_manage_rollout", scope: enterprise, riskLevel: "medium", approvalMessage: "管理 Kubernetes 工作负载 {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_manage_node", scope: enterprise, riskLevel: "high", approvalMessage: "维护 Kubernetes Node {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_cleanup_pods", scope: enterprise, riskLevel: "high", approvalMessage: "清理 Kubernetes 终态 Pod", allowDirectExecution: false },
  { name: "rainbond_kube_expand_pvc", scope: enterprise, riskLevel: "medium", approvalMessage: "扩容 Kubernetes PVC {resource}", allowDirectExecution: false },
  { name: "rainbond_kube_manage_job", scope: enterprise, riskLevel: "medium", approvalMessage: "管理 Kubernetes Job {resource}", allowDirectExecution: false },
];

export const MUTABLE_TOOL_POLICY_MAP = new Map(
  MUTABLE_TOOL_POLICY_LIST.map((item) => [item.name, item])
);

export function getMutableToolPolicy(
  name: string
): MutableToolPolicyEntry | null {
  return MUTABLE_TOOL_POLICY_MAP.get(name) || null;
}

const SCOPE_LABELS: Record<ApprovalScope, string> = {
  enterprise: "企业级",
  team: "团队级",
  app: "应用级",
  component: "组件级",
  workflow: "流程级",
};

const RISK_LABELS: Record<RiskLevel, string> = {
  low: "提示",
  medium: "警告",
  high: "危险",
};

const KUBE_MUTATING_TOOLS = new Set([
  "rainbond_kube_create_resource",
  "rainbond_kube_restart_workload",
  "rainbond_kube_scale_workload",
  "rainbond_kube_patch_resource",
  "rainbond_kube_delete_resource",
  "rainbond_kube_exec_diagnostic",
  "rainbond_kube_manage_rollout",
  "rainbond_kube_manage_node",
  "rainbond_kube_cleanup_pods",
  "rainbond_kube_expand_pvc",
  "rainbond_kube_manage_job",
]);
const KUBE_STRUCTURED_REPAIR_TOOLS = new Set([
  "rainbond_kube_manage_rollout",
  "rainbond_kube_manage_node",
  "rainbond_kube_cleanup_pods",
  "rainbond_kube_expand_pvc",
  "rainbond_kube_manage_job",
]);
const KUBE_CORE_NAMESPACES = new Set(["rbd-system", "kube-system", "rbd-plugins"]);

export function getApprovalScopeLabel(scope?: ApprovalScope | null): string {
  if (!scope) {
    return "";
  }
  return SCOPE_LABELS[scope] || "";
}

export function getApprovalRiskLabel(risk?: RiskLevel | null): string {
  if (!risk) {
    return "";
  }
  return RISK_LABELS[risk] || "";
}

function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function buildTemplateValues(toolName: string, input: Record<string, unknown>) {
  const manifest =
    input.manifest && typeof input.manifest === "object" && !Array.isArray(input.manifest)
      ? (input.manifest as Record<string, unknown>)
      : {};
  const manifestMetadata =
    manifest.metadata && typeof manifest.metadata === "object" && !Array.isArray(manifest.metadata)
      ? (manifest.metadata as Record<string, unknown>)
      : {};
  return {
    tool: toolName,
    app:
      readString(
        input.app_name,
        input.group_name,
        input.target_app_name,
        input.app_alias,
        input.group_alias,
        input.app_id
      ) || "目标应用",
    template:
      readString(
        input.app_model_name,
        input.template_name
      ) || "目标模板",
    component:
      readString(
        input.service_cname,
        input.component_name,
        input.service_alias,
        input.service_id
      ) || "目标组件",
    region: readString(input.region_name, input.region_id) || "目标集群",
    market: readString(input.market_name, input.app_model_id) || "目标模板",
    action: readString(input.action, input.operation) || "目标操作",
    namespace: readString(input.namespace, manifestMetadata.namespace) || "目标命名空间",
    kind: readString(input.kind, manifest.kind) || "资源",
    resource: readString(input.name, input.resource_name, input.pod, manifestMetadata.name) || "目标资源",
    plugin: readString(input.plugin_id) || "目标插件",
    model: readString(input.model_key, input.catalog_model_id, input.modelscope_model) || "目标模型",
    instance: readString(input.instance_name, input.instance_id) || "目标实例",
    target_state: readString(input.target_state) || "目标状态",
  };
}

function buildSpecialApprovalMessage(
  toolName: string,
  input: Record<string, unknown>
): string {
  const regionName = readString(
    input.region_alias,
    input.region_name,
    input.name
  );
  const regionIdentifier = readString(input.region_id);
  const regionDisplay = regionName || "";
  const description = readString(input.desc, input.description);

  if (toolName === "rainbond_create_ai_engine_instance") {
    const values = buildTemplateValues(toolName, input);
    const names = normalizeArgvParameterNames(input.extra_argv);
    return names.length > 0
      ? `创建 AI 模型实例 ${values.instance}（高级参数：${names.join("、")}）`
      : `创建 AI 模型实例 ${values.instance}`;
  }

  if (toolName === "rainbond_update_region" && description) {
    return regionDisplay
      ? `将集群 ${regionDisplay} 的简介修改为 ${description}`
      : `将集群简介修改为 ${description}`;
  }

  if (toolName === "rainbond_delete_region") {
    return regionDisplay
      ? `删除集群 ${regionDisplay}，该操作可能不可逆`
      : regionIdentifier
        ? `删除集群 ${regionIdentifier}，该操作可能不可逆`
        : "";
  }

  if (toolName === "rainbond_create_region" && regionDisplay) {
    return `创建集群 ${regionDisplay}`;
  }

  if (
    toolName === "rainbond_manage_component_envs" &&
    readString(input.operation).toLowerCase() === "replace_build_envs"
  ) {
    return `修改组件 ${buildTemplateValues(toolName, input).component} 的构建源`;
  }

  if (toolName === "rainbond_operate_app") {
    const action = readString(input.action, input.operation).toLowerCase();
    const serviceIds = Array.isArray(input.service_ids)
      ? input.service_ids.filter(
          (item): item is string => typeof item === "string" && !!item
        )
      : [];
    const actionText =
      {
        stop: "关闭",
        start: "启动",
        restart: "重启",
        deploy: "部署",
        upgrade: "升级",
      }[action] || action || "执行";

    if (serviceIds.length === 1) {
      const componentDisplay =
        readString(
          input.service_cname,
          input.component_name,
          input.service_alias,
          serviceIds[0]
        ) || "目标组件";
      return `${actionText}组件 ${componentDisplay}`;
    }

    if (serviceIds.length > 1) {
      return `对 ${serviceIds.length} 个组件执行 ${actionText} 操作`;
    }
  }

  if (KUBE_MUTATING_TOOLS.has(toolName)) {
    const values = buildTemplateValues(toolName, input);
    const target = `${values.namespace}/${values.kind}/${values.resource}`;
    const actionText =
      {
        rainbond_kube_create_resource: "创建",
        rainbond_kube_restart_workload: "重启",
        rainbond_kube_scale_workload: "调整",
        rainbond_kube_patch_resource: "修改",
        rainbond_kube_delete_resource: "删除",
        rainbond_kube_exec_diagnostic: "诊断",
        rainbond_kube_manage_rollout: "管理发布",
        rainbond_kube_manage_node: "维护节点",
        rainbond_kube_cleanup_pods: "清理 Pod",
        rainbond_kube_expand_pvc: "扩容 PVC",
        rainbond_kube_manage_job: "管理任务",
      }[toolName] || "操作";
    const prefix = KUBE_CORE_NAMESPACES.has(values.namespace)
      ? "高风险"
      : "";
    return `${prefix}${actionText} Kubernetes ${target}`;
  }

  return "";
}

function interpolateApprovalMessage(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{([a-z_]+)\}/g, (_matched, key: string) => {
    return values[key] || "";
  });
}

export function renderMutableToolApprovalMessage(
  toolName: string,
  input: Record<string, unknown>
): string {
  const policy = getMutableToolPolicy(toolName);
  if (!policy) {
    return `执行 ${toolName}`;
  }

  const specialMessage = buildSpecialApprovalMessage(toolName, input);
  if (specialMessage) {
    return specialMessage;
  }

  return interpolateApprovalMessage(
    policy.approvalMessage,
    buildTemplateValues(toolName, input)
  );
}

export function evaluateMutableToolApproval(
  toolName: string,
  input: Record<string, unknown>
): {
  requiresApproval: boolean;
  risk: RiskLevel;
  reason: string;
  scope?: ApprovalScope;
  scopeLabel?: string;
  riskLabel?: string;
} {
  const policy = getMutableToolPolicy(toolName);
  if (!policy) {
    return {
      requiresApproval: true,
      risk: "high",
      reason: `执行 ${toolName}`,
      riskLabel: getApprovalRiskLabel("high"),
    };
  }

  const operation =
    typeof input.operation === "string" ? input.operation.trim() : "";

  if (
    KUBE_STRUCTURED_REPAIR_TOOLS.has(toolName) &&
    (input.dry_run === true || input.dryRun === true)
  ) {
    return {
      requiresApproval: false,
      risk: "low",
      reason: `预检 ${renderMutableToolApprovalMessage(toolName, input)}`,
      scope: policy.scope,
      scopeLabel: getApprovalScopeLabel(policy.scope),
      riskLabel: getApprovalRiskLabel("low"),
    };
  }

  const lowRiskSummaryOperationMap: Record<string, string[]> = {
    rainbond_manage_component_envs: ["summary"],
    rainbond_manage_component_connection_envs: ["summary"],
    rainbond_manage_component_dependency: ["summary"],
    rainbond_manage_component_ports: ["summary"],
    rainbond_manage_component_storage: ["summary", "list_unmounted"],
    rainbond_manage_component_autoscaler: ["summary", "get_rule", "records"],
    rainbond_manage_component_probe: ["summary", "get"],
  };

  if (
    operation &&
    lowRiskSummaryOperationMap[toolName] &&
    lowRiskSummaryOperationMap[toolName].includes(operation)
  ) {
    return {
      requiresApproval: false,
      risk: "low",
      reason: renderMutableToolApprovalMessage(toolName, input),
      scope: policy.scope,
      scopeLabel: getApprovalScopeLabel(policy.scope),
      riskLabel: getApprovalRiskLabel("low"),
    };
  }

  const dynamicScope = resolveDynamicScope(toolName, input, policy.scope);
  const risk = resolveDynamicRisk(toolName, input, policy.riskLevel);

  // high 风险口径收窄到"删除/不可逆"语义：仅 rainbond_delete_* 这类工具保留 high；
  // operate_app（含 stop/部署/重启）、close_apps、rollback_* 都视为可恢复的运行变更。
  return {
    requiresApproval: !policy.allowDirectExecution,
    risk,
    reason: renderMutableToolApprovalMessage(toolName, input),
    scope: dynamicScope,
    scopeLabel: getApprovalScopeLabel(dynamicScope),
    riskLabel: getApprovalRiskLabel(risk),
  };
}

// operate_app 的静态 scope 是 component，但实际作用范围取决于 service_ids：
// 单元素 = 真正的组件级；多元素或空 = 跨组件甚至整应用，按 app 范围标记
// 才不至于误导审批人。
function resolveDynamicScope(
  toolName: string,
  input: Record<string, unknown>,
  fallback: ApprovalScope
): ApprovalScope {
  if (toolName === "rainbond_operate_app") {
    const serviceIds = Array.isArray(input.service_ids) ? input.service_ids : [];
    return serviceIds.length === 1 ? "component" : "app";
  }
  return fallback;
}

function resolveDynamicRisk(
  toolName: string,
  input: Record<string, unknown>,
  fallback: RiskLevel
): RiskLevel {
  if (!KUBE_MUTATING_TOOLS.has(toolName)) {
    return fallback;
  }
  const values = buildTemplateValues(toolName, input);
  return KUBE_CORE_NAMESPACES.has(values.namespace) ? "high" : fallback;
}
