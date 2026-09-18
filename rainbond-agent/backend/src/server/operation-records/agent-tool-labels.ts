const BASE_LABELS: Record<string, string> = {
  rainbond_install_platform_plugin: "安装平台插件",
  rainbond_create_ai_engine_model_download: "下载 AI 模型",
  rainbond_delete_ai_engine_team_model: "删除 AI 模型",
  rainbond_create_ai_engine_instance: "创建 AI 模型实例",
  rainbond_update_ai_engine_instance_state: "更新 AI 模型实例状态",
  rainbond_delete_ai_engine_instance: "删除 AI 模型实例",
  rainbond_get_app_detail: "查看应用详情",
  rainbond_get_app_publish_candidates: "查询发布候选",
  rainbond_get_app_upgrade_info: "查看应用升级信息",
  rainbond_get_app_version_overview: "查看版本中心概览",
  rainbond_get_app_version_snapshot_detail: "查看快照详情",
  rainbond_get_component_build_logs: "查看构建日志",
  rainbond_get_component_build_source: "查看构建源",
  rainbond_get_component_check_result: "查看组件检测结果",
  rainbond_get_component_detail: "查看组件详情",
  rainbond_get_component_events: "查看组件事件",
  rainbond_get_component_logs: "查看运行日志",
  rainbond_get_component_pods: "查看组件 Pod",
  rainbond_get_component_summary: "查看组件概况",
  rainbond_get_copy_app_info: "查看应用复制信息",
  rainbond_get_current_user: "查看当前用户",
  rainbond_get_package_upload_status: "查询包上传状态",
  rainbond_get_pod_detail: "查看 Pod 详情",
  rainbond_get_region_detail: "查看集群详情",
  rainbond_get_region_node_detail: "查看集群节点详情",
  rainbond_get_team_apps: "查询团队应用",
  rainbond_get_yaml_app_check_result: "查看 YAML 应用检测结果",
  rainbond_list_app_share_events: "查询发布事件",
  rainbond_list_app_share_records: "查询发布记录",
  rainbond_list_app_version_rollback_records: "查询回滚记录",
  rainbond_list_app_version_snapshots: "查询应用快照列表",
  rainbond_query_app_model_versions: "查询模板版本",
  rainbond_query_app_monitor: "查询应用监控",
  rainbond_query_app_monitor_range: "查询监控时段",
  rainbond_query_app_upgrade_records: "查询升级记录",
  rainbond_query_apps: "查询应用列表",
  rainbond_query_cloud_app_models: "查询云市场模板",
  rainbond_query_cloud_markets: "查询云市场列表",
  rainbond_query_components: "查询应用组件",
  rainbond_query_enterprises: "查询企业列表",
  rainbond_query_local_app_models: "查询本地模板",
  rainbond_query_region_nodes: "查询集群节点",
  rainbond_query_region_rbd_components: "查询集群 Rainbond 组件",
  rainbond_query_regions: "查询集群列表",
  rainbond_query_teams: "查询团队列表",
  rainbond_create_app: "创建应用",
  rainbond_create_app_from_snapshot_version: "从快照创建应用",
  rainbond_create_app_from_yaml: "从 YAML 创建应用",
  rainbond_create_app_share_record: "创建发布草稿",
  rainbond_create_app_upgrade_record: "创建升级记录",
  rainbond_create_app_version_snapshot: "创建应用快照",
  rainbond_create_component: "创建组件",
  rainbond_create_component_from_image: "从镜像创建组件",
  rainbond_create_component_from_local_package: "从本地包创建组件",
  rainbond_create_component_from_package: "从安装包创建组件",
  rainbond_create_component_from_source: "从源码创建组件",
  rainbond_create_gateway_rules: "创建网关规则",
  rainbond_create_region: "创建集群",
  rainbond_build_component: "构建组件",
  rainbond_build_helm_app: "构建 Helm 应用",
  rainbond_check_component: "检测组件",
  rainbond_check_helm_app: "检测 Helm 应用",
  rainbond_check_yaml_app: "检测 YAML 应用",
  rainbond_install_app_by_market: "从应用市场安装",
  rainbond_install_app_model: "安装应用模板",
  rainbond_upgrade_app: "升级应用",
  rainbond_change_component_image: "更换组件镜像",
  rainbond_close_apps: "关闭应用",
  rainbond_copy_app: "复制应用",
  rainbond_delete_app: "删除应用",
  rainbond_delete_component: "删除组件",
  rainbond_delete_region: "删除集群",
  rainbond_horizontal_scale_component: "水平伸缩组件",
  rainbond_rollback_app_upgrade_record: "回滚升级",
  rainbond_rollback_app_version_snapshot: "回滚到快照",
  rainbond_update_component_build_source: "修改构建源",
  rainbond_update_region: "更新集群",
  rainbond_vertical_scale_component: "垂直伸缩组件",
  rainbond_complete_app_share: "完成应用发布",
  rainbond_delete_app_share_record: "删除发布记录",
  rainbond_get_app_share_event: "查看发布事件",
  rainbond_get_app_share_info: "查看发布信息",
  rainbond_get_app_share_record: "查看发布记录",
  rainbond_giveup_app_share: "放弃应用发布",
  rainbond_start_app_share_event: "启动发布事件",
  rainbond_submit_app_share_info: "提交发布信息",
  rainbond_deploy_app_upgrade_record: "部署升级记录",
  rainbond_execute_app_upgrade_record: "执行升级记录",
  rainbond_get_app_last_upgrade_record: "查看最近升级记录",
  rainbond_get_app_rollback_records: "查看升级回滚记录",
  rainbond_get_app_upgrade_changes: "查看升级变更",
  rainbond_get_app_upgrade_detail: "查看升级详情",
  rainbond_get_app_upgrade_record: "查看升级记录",
  rainbond_delete_app_version_rollback_record: "删除回滚记录",
  rainbond_delete_app_version_snapshot: "删除应用快照",
  rainbond_delete_package_upload: "删除上传包",
  rainbond_init_package_upload: "初始化包上传",
  rainbond_upload_package_file: "上传包文件",
  rainbond_bind_component_volume: "绑定组件存储",
  rainbond_handle_component_ports: "操作组件端口",
  rainbond_manage_component_autoscaler: "管理自动伸缩",
  rainbond_manage_component_connection_envs: "管理连接信息",
  rainbond_manage_component_dependency: "管理组件依赖",
  rainbond_manage_component_envs: "管理环境变量",
  rainbond_manage_component_ports: "管理组件端口",
  rainbond_manage_component_probe: "管理探针",
  rainbond_manage_component_storage: "管理存储",
  rainbond_operate_app: "操作组件运行状态",
  rainbond_update_component_envs: "更新环境变量",
  rainbond_kube_list_resources: "查询 Kubernetes 资源",
  rainbond_kube_describe_resource: "查看 Kubernetes 资源详情",
  rainbond_kube_get_logs: "查看 Kubernetes 日志",
  rainbond_kube_create_resource: "创建 Kubernetes 资源",
  rainbond_kube_restart_workload: "重启 Kubernetes 工作负载",
  rainbond_kube_scale_workload: "调整 Kubernetes 副本数",
  rainbond_kube_patch_resource: "修改 Kubernetes 资源",
  rainbond_kube_delete_resource: "删除 Kubernetes 资源",
  rainbond_kube_discover_api_resources: "发现 Kubernetes API 资源",
  rainbond_kube_query_resources: "查询 Kubernetes API 资源",
  rainbond_kube_get_resource_metrics: "查看 Kubernetes 资源指标",
  rainbond_kube_get_rollout_status: "查看 Kubernetes 发布状态",
  rainbond_kube_diagnose_cluster: "诊断 Kubernetes 集群",
  rainbond_kube_diagnose_resource: "诊断 Kubernetes 资源",
  rainbond_kube_wait_condition: "验证 Kubernetes 资源状态",
  rainbond_kube_exec_diagnostic: "执行 Kubernetes 容器诊断",
  rainbond_kube_manage_rollout: "管理 Kubernetes 发布",
  rainbond_kube_manage_node: "维护 Kubernetes 节点",
  rainbond_kube_cleanup_pods: "清理 Kubernetes 终态 Pod",
  rainbond_kube_expand_pvc: "扩容 Kubernetes PVC",
  rainbond_kube_manage_job: "管理 Kubernetes 任务",
};

const OPERATION_VERB: Record<string, string> = {
  create: "新增",
  create_volume: "新增存储",
  add: "新增",
  insert: "新增",
  update: "更新",
  patch: "更新",
  modify: "修改",
  delete: "删除",
  remove: "删除",
  destroy: "删除",
  summary: "查看",
  describe: "查看",
  list: "查看",
  get: "查看",
  read: "查看",
  enable_inner: "启用对内访问",
  enable_outer: "启用对外访问",
  enable_outer_only: "仅启用对外访问",
  disable_inner: "禁用对内访问",
  disable_outer: "禁用对外访问",
  start: "启动",
  stop: "停止",
  restart: "重启",
  deploy: "部署",
  rollback: "回滚",
  upgrade: "升级",
  scale: "伸缩",
};

const OPERATION_LABEL_OVERRIDES: Record<string, Record<string, string>> = {
  rainbond_manage_component_envs: {
    replace_build_envs: "修改构建源",
  },
};

const NOUN_BY_TOOL: Record<string, string> = {
  rainbond_manage_component_autoscaler: "自动伸缩",
  rainbond_manage_component_connection_envs: "连接信息",
  rainbond_manage_component_dependency: "组件依赖",
  rainbond_manage_component_envs: "环境变量",
  rainbond_manage_component_ports: "组件端口",
  rainbond_manage_component_probe: "探针",
  rainbond_manage_component_storage: "组件存储",
  rainbond_handle_component_ports: "组件端口",
  rainbond_operate_app: "组件",
};

function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function readFromInput(
  input: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!input) return "";
  for (const key of keys) {
    const value = input[key];
    const parsed = readString(value);
    if (parsed) return parsed;
  }
  return "";
}

function readOperation(input?: Record<string, unknown>): string {
  return readFromInput(input, "operation", "action").toLowerCase();
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isKubernetesTool(toolName: string): boolean {
  return toolName.startsWith("rainbond_kube_");
}

function readManifestMetadata(
  input: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  return asObject(asObject(input?.manifest)?.metadata);
}

function readKubernetesTarget(input: Record<string, unknown> | undefined): {
  cluster: string;
  namespace: string;
  kind: string;
  name: string;
} {
  const manifest = asObject(input?.manifest);
  const metadata = readManifestMetadata(input);
  return {
    cluster:
      readFromInput(input, "region_name", "regionName", "context_id", "contextId", "cluster") ||
      "目标集群",
    namespace:
      readFromInput(input, "namespace") ||
      readString(metadata?.namespace) ||
      "目标命名空间",
    kind:
      readFromInput(input, "kind") ||
      readString(manifest?.kind) ||
      "资源",
    name:
      readFromInput(input, "name", "resource_name", "pod") ||
      readString(metadata?.name) ||
      "目标资源",
  };
}

function kubernetesVerb(toolName: string): string {
  switch (toolName) {
    case "rainbond_kube_list_resources":
      return "查询";
    case "rainbond_kube_describe_resource":
    case "rainbond_kube_get_logs":
    case "rainbond_kube_get_resource_metrics":
    case "rainbond_kube_get_rollout_status":
      return "查看";
    case "rainbond_kube_discover_api_resources":
    case "rainbond_kube_query_resources":
      return "查询";
    case "rainbond_kube_diagnose_cluster":
    case "rainbond_kube_diagnose_resource":
    case "rainbond_kube_exec_diagnostic":
      return "诊断";
    case "rainbond_kube_wait_condition":
      return "验证";
    case "rainbond_kube_create_resource":
      return "新增";
    case "rainbond_kube_restart_workload":
      return "重启";
    case "rainbond_kube_scale_workload":
      return "调整";
    case "rainbond_kube_patch_resource":
      return "修改";
    case "rainbond_kube_delete_resource":
      return "删除";
    case "rainbond_kube_manage_rollout":
      return "管理发布";
    case "rainbond_kube_manage_node":
      return "维护";
    case "rainbond_kube_cleanup_pods":
      return "清理";
    case "rainbond_kube_expand_pvc":
      return "扩容";
    case "rainbond_kube_manage_job":
      return "管理任务";
    default:
      return "操作";
  }
}

function refineByOperation(
  toolName: string,
  input?: Record<string, unknown>
): string | null {
  const op = readOperation(input);
  if (!op) return null;
  const override = OPERATION_LABEL_OVERRIDES[toolName]?.[op];
  if (override) return override;
  const verb = OPERATION_VERB[op];
  const noun = NOUN_BY_TOOL[toolName];
  if (!verb || !noun) return null;
  return `${verb}${noun}`;
}

export function humanizeUnknownTool(toolName: string): string {
  if (!toolName) return "工具调用";
  if (!toolName.startsWith("rainbond_")) return toolName;
  const segments = toolName.slice("rainbond_".length).split("_").filter(Boolean);
  if (segments.length === 0) return toolName;
  const verbMap: Record<string, string> = {
    get: "查看",
    list: "查询",
    query: "查询",
    create: "新增",
    update: "更新",
    delete: "删除",
    rollback: "回滚",
    upgrade: "升级",
    install: "安装",
    build: "构建",
    operate: "操作",
    manage: "管理",
    handle: "操作",
    check: "检测",
    bind: "绑定",
    close: "关闭",
    copy: "复制",
    change: "修改",
    horizontal: "水平伸缩",
    vertical: "垂直伸缩",
  };
  const verbLabel = verbMap[segments[0].toLowerCase()] || segments[0];
  const nounLabel = segments.slice(1).join(" ");
  return nounLabel ? `${verbLabel} ${nounLabel}` : verbLabel;
}

export function formatToolLabel(
  toolName: string,
  input?: Record<string, unknown>
): string {
  if (!toolName) return "工具调用";
  const refined = refineByOperation(toolName, input);
  if (refined) return refined;
  return BASE_LABELS[toolName] || humanizeUnknownTool(toolName);
}

function targetFromDescription(description: string, noun: string): string {
  if (!description || !noun) return "";
  const match = description.match(new RegExp(`${noun}\\s+([^，,。]+)`));
  return match?.[1]?.trim() || "";
}

function readAppName(input: Record<string, unknown> | undefined, description: string): string {
  return (
    readFromInput(input, "app_name", "group_name", "target_app_name", "app_alias", "group_alias", "app_id") ||
    targetFromDescription(description, "应用") ||
    "目标应用"
  );
}

function readComponentName(
  input: Record<string, unknown> | undefined,
  description: string
): string {
  return (
    readFromInput(
      input,
      "service_cname",
      "component_name",
      "service_alias",
      "component_alias",
      "service_id",
      "component_id"
    ) ||
    targetFromDescription(description, "组件") ||
    "目标组件"
  );
}

export function replaceOperationTargetIdentifiers(
  content: string,
  context?: Record<string, unknown>
): string {
  const displayName = readFromInput(
    context,
    "service_cname",
    "component_name",
    "service_alias",
    "component_alias"
  );
  if (!content || !displayName) return content;

  const identifiers = [
    readFromInput(context, "service_id"),
    readFromInput(context, "component_id"),
    readFromInput(context, "service_alias"),
    readFromInput(context, "component_alias"),
  ].filter((value) => value && value !== displayName);

  return identifiers.reduce(
    (resolved, identifier) => resolved.split(identifier).join(displayName),
    content
  );
}

function readRegionName(input: Record<string, unknown> | undefined, description: string): string {
  return (
    readFromInput(input, "region_alias", "region_name", "name", "region_id") ||
    targetFromDescription(description, "集群") ||
    "目标集群"
  );
}

function readPlatformPluginName(
  input: Record<string, unknown> | undefined,
  description: string
): string {
  return (
    readFromInput(input, "plugin_id") ||
    targetFromDescription(description, "平台插件") ||
    "目标"
  );
}

function readAiModelName(
  input: Record<string, unknown> | undefined,
  description: string
): string {
  return (
    readFromInput(
      input,
      "model_key",
      "modelscope_model",
      "catalog_model_id",
      "display_name",
      "job_name"
    ) ||
    targetFromDescription(description, "模型") ||
    "目标"
  );
}

function readAiInstanceName(
  input: Record<string, unknown> | undefined,
  description: string
): string {
  return (
    readFromInput(input, "instance_name", "instance_id", "model_key") ||
    targetFromDescription(description, "模型实例") ||
    "目标"
  );
}

function aiInstanceStateVerb(input: Record<string, unknown> | undefined): string {
  const targetState = readFromInput(input, "target_state").toLowerCase();
  if (targetState === "running" || targetState === "start") return "启动";
  if (targetState === "stopped" || targetState === "stop") return "停止";
  return "更新";
}

function verbForOperation(input: Record<string, unknown> | undefined): string {
  const op = readOperation(input);
  if (["update", "patch", "modify"].includes(op)) return "修改";
  if (["create", "create_volume", "add", "insert"].includes(op)) return "新增";
  if (["delete", "remove", "destroy"].includes(op)) return "删除";
  if (["summary", "describe", "list", "get", "read"].includes(op)) return "查看";
  return OPERATION_VERB[op] || "修改";
}

export function formatOperationContent(params: {
  toolName: string;
  input?: Record<string, unknown>;
  description?: string;
}): string {
  const { toolName, input } = params;
  const description = params.description?.trim() || "";
  if (isKubernetesTool(toolName)) {
    const target = readKubernetesTarget(input);
    return `在 ${target.cluster} 集群的 ${target.namespace} 命名空间中，${kubernetesVerb(
      toolName
    )} ${target.kind} ${target.name}`;
  }
  const label = formatToolLabel(toolName, input);
  const appName = readAppName(input, description);
  const componentName = readComponentName(input, description);
  const regionName = readRegionName(input, description);
  const platformPluginName = readPlatformPluginName(input, description);
  const aiModelName = readAiModelName(input, description);
  const aiInstanceName = readAiInstanceName(input, description);
  const verb = verbForOperation(input);

  switch (toolName) {
    case "rainbond_install_platform_plugin":
      return `安装 ${platformPluginName} 平台插件`;
    case "rainbond_create_ai_engine_model_download":
      return `下载 ${aiModelName} 模型`;
    case "rainbond_delete_ai_engine_team_model":
      return `删除 ${aiModelName} 模型`;
    case "rainbond_create_ai_engine_instance":
      return `创建 ${aiInstanceName} 模型实例`;
    case "rainbond_update_ai_engine_instance_state":
      return `${aiInstanceStateVerb(input)} ${aiInstanceName} 模型实例`;
    case "rainbond_delete_ai_engine_instance":
      return `删除 ${aiInstanceName} 模型实例`;
    case "rainbond_create_app":
      return `新增 ${appName} 应用`;
    case "rainbond_create_app_from_yaml":
      return `基于 YAML 新增 ${appName} 应用`;
    case "rainbond_create_app_from_snapshot_version":
      return `基于快照新增 ${appName} 应用`;
    case "rainbond_delete_app":
      return `删除 ${appName} 应用`;
    case "rainbond_copy_app":
      return `复制 ${appName} 应用`;
    case "rainbond_install_app_by_market":
    case "rainbond_install_app_model":
      return `安装 ${appName} 应用`;
    case "rainbond_upgrade_app":
      return `升级 ${appName} 应用`;
    case "rainbond_create_component":
    case "rainbond_create_component_from_image":
    case "rainbond_create_component_from_source":
    case "rainbond_create_component_from_package":
    case "rainbond_create_component_from_local_package":
      return `新增 ${componentName} 组件`;
    case "rainbond_delete_component":
      return `删除 ${componentName} 组件`;
    case "rainbond_change_component_image":
      return `修改 ${componentName} 的镜像`;
    case "rainbond_update_component_build_source":
      return `修改 ${componentName} 的构建源`;
    case "rainbond_build_component":
      return `构建并部署 ${componentName} 组件`;
    case "rainbond_horizontal_scale_component":
      return `调整 ${componentName} 的实例数`;
    case "rainbond_vertical_scale_component":
      return `调整 ${componentName} 的资源配置`;
    case "rainbond_manage_component_storage":
      return `${verb} ${componentName} 的存储配置`;
    case "rainbond_manage_component_envs":
      return `${verb} ${componentName} 的环境变量`;
    case "rainbond_manage_component_ports":
    case "rainbond_handle_component_ports":
      return `${verb} ${componentName} 的端口配置`;
    case "rainbond_manage_component_probe":
      return `${verb} ${componentName} 的探针配置`;
    case "rainbond_manage_component_autoscaler":
      return `${verb} ${componentName} 的伸缩策略`;
    case "rainbond_manage_component_dependency":
      return `${verb} ${componentName} 的依赖关系`;
    case "rainbond_manage_component_connection_envs":
      return `${verb} ${componentName} 的连接信息`;
    case "rainbond_operate_app":
      return `${verb} ${componentName}`;
    case "rainbond_create_region":
      return `新增 ${regionName} 集群`;
    case "rainbond_update_region":
      return `修改 ${regionName} 集群`;
    case "rainbond_delete_region":
      return `删除 ${regionName} 集群`;
    default:
      if (description && !description.includes("rainbond_")) return description;
      return label;
  }
}

export const agentToolLabelInternals = {
  BASE_LABELS,
  OPERATION_VERB,
  NOUN_BY_TOOL,
};
