import React, { Component } from 'react'
import { Alert, Button, Col, Collapse, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Radio, Row, Select, Space, Switch, Table, Tag, Timeline, Tooltip, Typography, notification } from 'antd'
import ReactMarkdown from 'react-markdown'
import {
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  ExperimentOutlined,
  HistoryOutlined,
  LoadingOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import {
  createScheduledTask,
  createScheduledTaskRunHandoff,
  decideApproval,
  deleteScheduledTask,
  getScheduledTaskNotificationReadiness,
  getScheduledTaskRun,
  queryFeishuConfig,
  queryFeishuGroups,
  queryScheduledTaskRunEvents,
  queryScheduledTaskRuns,
  queryScheduledTasks,
  setScheduledTaskEnabled,
  testScheduledTask,
  updateScheduledTask,
} from '../../api'
import {
  formatBeijingTime,
  getEnterpriseId,
  isEnterpriseAdmin,
  renderRisk,
  renderOperationStatus,
} from './helpers'
import styles from './index.less'

const { Text } = Typography
const { TextArea } = Input
const RECORDS_DRAWER_Z_INDEX = 1010
const TASK_MODAL_Z_INDEX = 1030
const RUN_DETAIL_MODAL_Z_INDEX = 1040
const TERMINAL_RUN_STATUSES = ['completed', 'failed', 'cancelled', 'rejected', 'skipped']
const SCHEDULED_TASK_DEMO_VALUES = {
  taskName: '集群稳定性每日巡检',
  targetDescription: `你是一名负责日常值守的平台工程师。请结合当前所选集群最近一段时间的运行情况，判断它现在是稳定、存在风险，还是已经不稳定。

判断时不要只看某一个瞬间或某一个 Pod，而要像真正值班巡检一样综合观察：节点是否经常掉线或承受较大压力；CPU、内存、磁盘等资源是否长期接近上限；应用副本是否齐全；Pod 是否频繁重启、长时间等待或启动失败；最近是否反复出现调度失败、内存不足、镜像拉取、健康检查、存储挂载等告警。
`,
  resultMode: 'assertion',
  scheduleType: 'loop',
  cronExpr: '0 9 * * *',
  notifyStrategy: 'record_only',
  approvalMode: 'manual',
  enabled: true,
}

function isTerminalRunStatus(status) {
  return TERMINAL_RUN_STATUSES.includes(status)
}

function normalizeTask(item = {}) {
  const context = item.target_context || {}
  const approvalPolicy = item.approval_policy || {}
  const clusterName = context.region_name || context.cluster || ''
  const clusterDisplayName = context.region_alias || context.regionName || clusterName
  const teamName = context.team_name || ''
  const teamDisplayName = context.team_display_name || context.team_alias || context.tenant_alias || teamName
  const appName = context.app_name || context.appName || context.group_name || context.groupName || ''
  const appId = context.app_id || context.appId || context.group_id || context.groupId || ''
  const componentName = context.component_name || context.componentName || context.service_cname || context.serviceCname || ''
  const componentId = context.component_id || context.componentId || context.service_id || context.serviceId || context.component_alias || ''
  return {
    id: item.task_id,
    taskId: item.task_id,
    taskName: item.name,
    cluster: clusterName,
    clusterId: context.region_id || '',
    clusterAlias: clusterDisplayName,
    team: teamName,
    teamDisplayName,
    app: appName,
    appId,
    component: componentName,
    componentId,
    targetDescription: item.prompt || item.description || '',
    resultMode: item.result_mode === 'report' ? 'report' : 'assertion',
    approvalMode: approvalPolicy.mode === 'auto' ? 'auto' : 'manual',
    scheduleType: item.enabled ? 'loop' : 'once',
    cronExpr: item.cron_expr,
    notifyStrategy: item.notification_policy || 'record_only',
    enabled: !!item.enabled,
    updatedAt: formatBeijingTime(item.updated_at),
    latestRun: item.latest_run ? normalizeRun(item.latest_run) : null,
    pendingApproval: normalizePendingApproval(item.pending_approval),
    inspectionConclusion: normalizeInspectionConclusion(item.inspection_conclusion),
    raw: item,
  }
}

function appendLabelSuffix(value, suffix) {
  const text = String(value || '').trim()
  if (!text) return ''
  return text.endsWith(suffix) ? text : `${text}${suffix}`
}

function buildTargetText(record = {}) {
  const parts = [
    appendLabelSuffix(record.clusterAlias || record.cluster, '集群'),
    appendLabelSuffix(record.teamDisplayName || record.team, '团队'),
    appendLabelSuffix(record.app || record.appId, '应用'),
    appendLabelSuffix(record.component || record.componentId, '组件'),
  ].filter(Boolean)
  return parts.length ? parts.join(' / ') : '-'
}

function getInspectionTagColor(status) {
  switch (status) {
    case 'normal':
      return 'success'
    case 'abnormal':
    case 'check_failed':
      return 'error'
    case 'warning':
    case 'needs_confirmation':
      return 'warning'
    case 'processing':
      return 'processing'
    default:
      return 'default'
  }
}

function renderInspectionConclusion(conclusion) {
  if (!conclusion) return <Tag>暂无执行</Tag>
  return <Tag color={getInspectionTagColor(conclusion.status)}>{conclusion.label || '未知'}</Tag>
}

function readContextValue(context = {}, keys = []) {
  for (const key of keys) {
    const value = context[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function buildHandoffNavigationPath(context = {}) {
  const regionName = readContextValue(context, ['region_name', 'regionName', 'cluster'])
  const teamName = readContextValue(context, ['team_name', 'teamName', 'namespace'])
  const appId = readContextValue(context, ['app_id', 'appId', 'group_id', 'groupId'])
  const componentId = readContextValue(context, [
    'service_alias',
    'serviceAlias',
    'component_alias',
    'componentAlias',
    'component_id',
    'componentId',
    'service_id',
    'serviceId',
  ])

  if (!regionName || !teamName) return ''

  const teamPath = `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/index`
  if (!appId) return teamPath

  const appPath = `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/apps/${encodeURIComponent(appId)}/overview`
  if (!componentId) return appPath

  return `${appPath}?type=components&componentID=${encodeURIComponent(componentId)}&tab=overview`
}

function normalizeRun(item = {}) {
  return {
    id: item.task_run_id,
    taskRunId: item.task_run_id,
    triggerSource: item.trigger_type === 'manual_test' ? '测试' : item.trigger_type === 'schedule' ? '定时' : '重试',
    runStatus: item.status,
    summary: item.result_summary || item.error_message || '',
    startedAt: formatBeijingTime(item.started_at || item.created_at),
    finishedAt: formatBeijingTime(item.finished_at),
    queryContent: item.input_prompt,
    errorMessage: item.error_message || '',
    pendingApproval: normalizePendingApproval(item.pending_approval),
    inspectionConclusion: normalizeInspectionConclusion(item.inspection_conclusion),
    raw: item,
  }
}

function normalizePendingApproval(item = {}) {
  if (!item || !item.approval_id) return null
  return {
    count: Number(item.count || 1),
    approvalId: item.approval_id,
    taskRunId: item.task_run_id,
    description: item.description || '',
    risk: item.risk || '',
    requestedAt: formatBeijingTime(item.requested_at),
  }
}

function normalizeInspectionConclusion(item = {}) {
  if (!item || !item.status) return null
  return {
    status: item.status,
    label: item.label || '',
    confidence: item.confidence || '',
    reason: item.reason || '',
    handoffAction: item.handoff_action || '',
    handoffLabel: item.handoff_label || '',
    evidence: Array.isArray(item.evidence) ? item.evidence : [],
    assertionResults: Array.isArray(item.assertion_results) ? item.assertion_results : [],
  }
}

function formatAssertionValue(value) {
  if (Array.isArray(value)) return value.join(' / ')
  if (value === undefined || value === null || value === '') return '-'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

function renderAssertionResultTag(matched) {
  if (matched === true) return <Tag color="success">符合</Tag>
  if (matched === false) return <Tag color="error">不符合</Tag>
  return <Tag color="warning">需确认</Tag>
}

function normalizeEvent(item = {}) {
  return {
    id: `${item.task_run_id}-${item.sequence}`,
    sequence: item.sequence,
    eventType: item.event_type,
    createdAt: formatBeijingTime(item.created_at),
    data: item.event_data || {},
  }
}

function getRunEventDedupeKey(event = {}) {
  const data = event.data || {}
  if (event.eventType === 'approval.requested' || event.eventType === 'approval.resolved') {
    const approvalId = data.approval_id || ''
    const status = data.status || data.decision || ''
    return approvalId ? `${event.eventType}:${approvalId}:${status}` : ''
  }
  if (event.eventType === 'ai.step.finished') {
    const description = getEventDescription(data).replace(/\s+/g, ' ')
    return description ? `${event.eventType}:${description}` : ''
  }
  return ''
}

function dedupeRunEvents(events = []) {
  const seen = {}
  return events.filter((event) => {
    const key = getRunEventDedupeKey(event)
    if (!key) return true
    if (seen[key]) return false
    seen[key] = true
    return true
  })
}

function responseData(res) {
  return res && res.data && res.data.data !== undefined ? res.data.data : res && res.data
}

function responseList(res) {
  const data = responseData(res)
  if (Array.isArray(data)) {
    return data
  }
  if (data && Array.isArray(data.items)) {
    return data.items
  }
  return []
}

function buildNewTaskGroupReadiness(configResponse, groupsResponse) {
  const config = responseData(configResponse) || {}
  if (!config.app_id || !config.has_app_secret) {
    return {
      notification_ready: false,
      notification_reason: 'feishu_not_configured'
    }
  }
  if (!config.enabled) {
    return {
      notification_ready: false,
      notification_reason: 'feishu_disabled'
    }
  }
  const currentGroup = responseList(groupsResponse).find(
    (group) => group.status !== 'revoked'
  )
  if (!currentGroup) {
    return {
      notification_ready: false,
      notification_reason: 'feishu_group_missing'
    }
  }
  if (currentGroup.status !== 'active') {
    return {
      notification_ready: false,
      notification_reason: `feishu_group_${currentGroup.status}`,
      group: currentGroup
    }
  }
  const expiresAt = currentGroup.expiresAt || currentGroup.expires_at
  if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
    return {
      notification_ready: false,
      notification_reason: 'feishu_group_expired',
      group: currentGroup
    }
  }
  return {
    notification_ready: true,
    notification_reason: null,
    group: currentGroup
  }
}

function notificationReadinessReason(reason) {
  const reasons = {
    feishu_not_configured: '飞书应用尚未完成配置。',
    feishu_disabled: '飞书应用当前已停用。',
    feishu_group_missing: '当前企业尚未登记飞书群聊。',
    feishu_group_pending: '当前群聊已登记，但尚未完成成员配置并启用。',
    feishu_group_disabled: '当前群聊授权已暂停。',
    feishu_group_expired: '当前群聊授权已过期。',
    feishu_group_revoked: '该任务原群聊已解除，请确认当前群聊后重新测试。',
    feishu_status_unavailable: '暂时无法检查飞书群聊配置。'
  }
  return reasons[reason] || '当前飞书群聊无法接收定时任务通知。'
}

function readList(value, paths = []) {
  if (Array.isArray(value)) return value
  for (const path of paths) {
    const parts = path.split('.')
    let current = value
    for (const part of parts) {
      current = current && current[part]
    }
    if (Array.isArray(current)) return current
  }
  return []
}

function uniqueOptions(options) {
  const seen = {}
  return options.filter((item) => {
    if (!item || !item.value || seen[item.value]) return false
    seen[item.value] = true
    return true
  })
}

function escapeMarkdownHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInlineMarkdownToHtml(value) {
  const escaped = escapeMarkdownHtml(value)
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
}

function isMarkdownTableSeparator(line = '') {
  return /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line)
}

function parseTableLine(line = '') {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function renderMarkdownTables(source = '') {
  const lines = String(source || '').split('\n')
  const output = []

  for (let index = 0; index < lines.length; index += 1) {
    const currentLine = lines[index] || ''
    const nextLine = lines[index + 1] || ''

    if (currentLine.trim().startsWith('|') && isMarkdownTableSeparator(nextLine)) {
      const headerCells = parseTableLine(currentLine)
      const rowLines = []
      index += 2

      while (index < lines.length && (lines[index] || '').trim().startsWith('|')) {
        rowLines.push(lines[index])
        index += 1
      }

      index -= 1

      const rows = rowLines.map(parseTableLine)
      const headerHtml = headerCells
        .map((cell) => `<th>${renderInlineMarkdownToHtml(cell)}</th>`)
        .join('')
      const bodyHtml = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdownToHtml(cell)}</td>`).join('')}</tr>`)
        .join('')

      output.push(`<table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`)
      continue
    }

    output.push(currentLine)
  }

  return output.join('\n')
}

function renderMarkdownSource(content = '') {
  return renderMarkdownTables(content)
}

function normalizeClusterOptions(list = []) {
  return uniqueOptions(
    list.map((item) => {
      const regionName = item.region_name || item.regionName || item.name
      return {
        value: regionName,
        label: item.region_alias || item.regionAlias || regionName,
        regionName,
        regionId: item.region_id || item.regionID || item.regionId || regionName,
        raw: item,
      }
    })
  )
}

function normalizeTeamOptions(list = []) {
  return uniqueOptions(
    list.map((item) => {
      const teamName = item.team_name || item.tenant_name || item.name
      return {
        value: teamName,
        label: item.team_alias || item.tenant_alias || item.team_display_name || item.name || teamName,
        teamName,
        namespace: item.namespace || item.tenant_name || teamName,
        raw: item,
      }
    })
  )
}

function normalizeAppOptions(list = []) {
  return uniqueOptions(
    list.map((item) => {
      const appId = item.group_id || item.app_id || item.ID || item.id
      const appName = item.group_name || item.app_name || item.appName || item.k8s_app || item.name
      return {
        value: appId ? String(appId) : appName,
        label: appName || String(appId || ''),
        appId: appId ? String(appId) : '',
        appName,
        raw: item,
      }
    })
  )
}

function normalizeComponentOptions(list = []) {
  return uniqueOptions(
    list.map((item) => {
      const componentId = item.service_alias || item.component_alias || item.service_id || item.component_id || item.id
      const componentName = item.service_cname || item.component_name || item.service_name || item.service_alias || item.name
      return {
        value: componentId ? String(componentId) : componentName,
        label: componentName || String(componentId || ''),
        componentId: item.service_id || item.component_id || '',
        componentAlias: item.service_alias || item.component_alias || componentId || '',
        componentName,
        raw: item,
      }
    })
  )
}

function eventTitle(event) {
  const labels = {
    'task_run.started': '任务开始',
    'ai.plan.created': '生成执行计划',
    'ai.step.started': 'AI 执行中',
    'ai.step.finished': 'AI 输出',
    'tool.started': '开始调用工具',
    'tool.finished': '工具调用完成',
    'tool.failed': '工具调用失败',
    'approval.requested': '等待审批',
    'approval.resolved': '审批已处理',
    'task_run.completed': '任务完成',
    'task_run.failed': '任务失败',
    'task_run.cancelled': '任务取消',
    'task_run.skipped': '任务跳过',
  }
  return labels[event.eventType] || event.eventType
}

const toolNameMeta = {
  rainbond_get_app_detail: '查看应用详情',
  rainbond_get_app_publish_candidates: '查询发布候选',
  rainbond_get_app_upgrade_info: '查看应用升级信息',
  rainbond_get_app_version_overview: '查看版本中心概览',
  rainbond_get_app_version_snapshot_detail: '查看快照详情',
  rainbond_get_component_build_logs: '查看构建日志',
  rainbond_get_component_build_source: '查看构建源',
  rainbond_get_component_check_result: '查看组件检测结果',
  rainbond_get_component_detail: '查看组件详情',
  rainbond_get_copy_app_info: '查看应用复制信息',
  rainbond_get_package_upload_status: '查询包上传状态',
  rainbond_get_pod_detail: '查看 Pod 详情',
  rainbond_get_region_node_detail: '查看集群节点详情',
  rainbond_get_yaml_app_check_result: '查看 YAML 应用检测结果',
  rainbond_list_app_share_events: '查询发布事件',
  rainbond_list_app_share_records: '查询发布记录',
  rainbond_list_app_version_rollback_records: '查询回滚记录',
  rainbond_list_app_version_snapshots: '查询应用快照列表',
  rainbond_query_app_model_versions: '查询模板版本',
  rainbond_query_app_monitor: '查询应用监控',
  rainbond_query_app_monitor_range: '查询监控时段',
  rainbond_query_app_upgrade_records: '查询升级记录',
  rainbond_query_apps: '查询应用列表',
  rainbond_query_cloud_app_models: '查询云市场模板',
  rainbond_query_cloud_markets: '查询云市场列表',
  rainbond_query_enterprises: '查询企业列表',
  rainbond_query_local_app_models: '查询本地模板',
  rainbond_query_region_nodes: '查询集群节点',
  rainbond_get_current_user: '获取当前用户',
  rainbond_query_regions: '查询集群列表',
  rainbond_get_region_detail: '查看集群详情',
  rainbond_query_region_rbd_components: '查询平台组件',
  rainbond_query_teams: '查询团队列表',
  rainbond_get_team_apps: '查询团队应用',
  rainbond_query_components: '查询应用组件',
  rainbond_get_component_summary: '查看组件概览',
  rainbond_get_component_pods: '查看组件实例',
  rainbond_get_component_events: '查看组件事件',
  rainbond_get_component_logs: '查看组件日志',
  rainbond_create_app: '创建应用',
  rainbond_create_app_from_snapshot_version: '从快照创建应用',
  rainbond_create_app_from_yaml: '从 YAML 创建应用',
  rainbond_create_app_share_record: '创建发布草稿',
  rainbond_create_app_upgrade_record: '创建升级记录',
  rainbond_create_app_version_snapshot: '创建应用快照',
  rainbond_create_component: '创建组件',
  rainbond_create_component_from_local_package: '从本地包创建组件',
  rainbond_create_component_from_package: '从安装包创建组件',
  rainbond_create_gateway_rules: '创建网关规则',
  rainbond_create_region: '创建集群',
  rainbond_operate_app: '操作应用或组件',
  rainbond_build_component: '构建组件',
  rainbond_build_helm_app: '构建 Helm 应用',
  rainbond_check_component: '检测组件',
  rainbond_check_helm_app: '检测 Helm 应用',
  rainbond_check_yaml_app: '检测 YAML 应用',
  rainbond_install_app_by_market: '从应用市场安装',
  rainbond_install_app_model: '安装应用模板',
  rainbond_upgrade_app: '升级应用',
  rainbond_change_component_image: '更换组件镜像',
  rainbond_close_apps: '关闭应用',
  rainbond_copy_app: '复制应用',
  rainbond_create_component_from_image: '基于镜像创建组件',
  rainbond_create_component_from_source: '基于源码创建组件',
  rainbond_delete_component: '删除组件',
  rainbond_delete_app: '删除应用',
  rainbond_delete_region: '删除集群',
  rainbond_horizontal_scale_component: '水平伸缩组件',
  rainbond_rollback_app_upgrade_record: '回滚升级',
  rainbond_rollback_app_version_snapshot: '回滚到快照',
  rainbond_update_component_build_source: '修改构建源',
  rainbond_update_region: '更新集群',
  rainbond_vertical_scale_component: '垂直伸缩组件',
  rainbond_complete_app_share: '完成应用发布',
  rainbond_delete_app_share_record: '删除发布记录',
  rainbond_get_app_share_event: '查看发布事件',
  rainbond_get_app_share_info: '查看发布信息',
  rainbond_get_app_share_record: '查看发布记录',
  rainbond_giveup_app_share: '放弃应用发布',
  rainbond_start_app_share_event: '启动发布事件',
  rainbond_submit_app_share_info: '提交发布信息',
  rainbond_deploy_app_upgrade_record: '部署升级记录',
  rainbond_execute_app_upgrade_record: '执行升级记录',
  rainbond_get_app_last_upgrade_record: '查看最近升级记录',
  rainbond_get_app_rollback_records: '查看升级回滚记录',
  rainbond_get_app_upgrade_changes: '查看升级变更',
  rainbond_get_app_upgrade_detail: '查看升级详情',
  rainbond_get_app_upgrade_record: '查看升级记录',
  rainbond_delete_app_version_rollback_record: '删除回滚记录',
  rainbond_delete_app_version_snapshot: '删除应用快照',
  rainbond_delete_package_upload: '删除上传包',
  rainbond_init_package_upload: '初始化包上传',
  rainbond_upload_package_file: '上传包文件',
  rainbond_bind_component_volume: '绑定组件存储',
  rainbond_handle_component_ports: '操作组件端口',
  rainbond_manage_component_autoscaler: '管理自动伸缩',
  rainbond_manage_component_dependency: '管理组件依赖',
  rainbond_manage_component_storage: '管理存储',
  rainbond_manage_component_ports: '管理组件端口',
  rainbond_manage_component_envs: '管理组件环境变量',
  rainbond_manage_component_connection_envs: '管理组件连接信息',
  rainbond_manage_component_volumes: '管理组件存储',
  rainbond_manage_component_probe: '管理组件探针',
  get_current_user: '获取当前用户',
  query_regions: '查询集群列表',
  get_region_detail: '查看集群详情',
  query_region_rbd_components: '查询平台组件',
  query_teams: '查询团队列表',
  get_team_apps: '查询团队应用',
  query_components: '查询应用组件',
  get_component_summary: '查看组件概览',
  get_component_pods: '查看组件实例',
  get_component_events: '查看组件事件',
  get_component_logs: '查看组件日志',
  get_pod_detail: '查看 Pod 详情',
  get_component_build_logs: '查看构建日志',
  get_component_build_source: '查看构建源',
  get_component_check_result: '查看组件检测结果',
  get_component_detail: '查看组件详情',
  get_region_node_detail: '查看集群节点详情',
  operate_app: '操作应用或组件',
  build_component: '构建组件',
  check_component: '检测组件',
  close_apps: '关闭应用',
  copy_app: '复制应用',
  change_component_image: '更换组件镜像',
  horizontal_scale_component: '水平伸缩组件',
  vertical_scale_component: '垂直伸缩组件',
  create_component_from_image: '基于镜像创建组件',
  create_component_from_source: '基于源码创建组件',
  create_component: '创建组件',
  create_app: '创建应用',
  delete_component: '删除组件',
  delete_app: '删除应用',
  update_component_build_source: '修改构建源',
  manage_component_ports: '管理组件端口',
  manage_component_envs: '管理组件环境变量',
  manage_component_connection_envs: '管理组件连接信息',
  manage_component_volumes: '管理组件存储',
  manage_component_probe: '管理组件探针',
  rainbond_kube_list_resources: '查询 Kubernetes 资源',
  rainbond_kube_describe_resource: '查看 Kubernetes 资源详情',
  rainbond_kube_get_logs: '查看 Kubernetes 日志',
  rainbond_kube_create_resource: '创建 Kubernetes 资源',
  rainbond_kube_patch_resource: '修改 Kubernetes 资源',
  rainbond_kube_delete_resource: '删除 Kubernetes 资源',
  rainbond_kube_restart_workload: '重启 Kubernetes 工作负载',
  rainbond_kube_scale_workload: '调整 Kubernetes 工作负载副本',
  rainbondkubelist_resources: '查询 Kubernetes 资源',
  rainbondkubedescribe_resource: '查看 Kubernetes 资源详情',
  rainbondkubeget_logs: '查看 Kubernetes 日志',
  rainbondkubecreate_resource: '创建 Kubernetes 资源',
  rainbondkubepatch_resource: '修改 Kubernetes 资源',
  rainbondkubedelete_resource: '删除 Kubernetes 资源',
  rainbondkuberestart_workload: '重启 Kubernetes 工作负载',
  rainbondkubescale_workload: '调整 Kubernetes 工作负载副本',
  kube_list_resources: '查询 Kubernetes 资源',
  kube_describe_resource: '查看 Kubernetes 资源详情',
  kube_get_logs: '查看 Kubernetes 日志',
  kube_create_resource: '创建 Kubernetes 资源',
  kube_patch_resource: '修改 Kubernetes 资源',
  kube_delete_resource: '删除 Kubernetes 资源',
  kube_restart_workload: '重启 Kubernetes 工作负载',
  kube_scale_workload: '调整 Kubernetes 工作负载副本',
}

const operationVerbMeta = {
  create: '新增',
  create_volume: '新增存储',
  add: '新增',
  insert: '新增',
  update: '更新',
  patch: '更新',
  modify: '修改',
  delete: '删除',
  remove: '删除',
  destroy: '删除',
  summary: '查看',
  describe: '查看',
  list: '查看',
  get: '查看',
  read: '查看',
  enable_inner: '启用对内访问',
  enable_outer: '启用对外访问',
  enable_outer_only: '仅启用对外访问',
  disable_inner: '禁用对内访问',
  disable_outer: '禁用对外访问',
  start: '启动',
  stop: '停止',
  restart: '重启',
  deploy: '部署',
  rollback: '回滚',
  upgrade: '升级',
  scale: '伸缩',
}

const operationLabelOverrides = {
  rainbond_manage_component_envs: {
    replace_build_envs: '修改构建源',
  },
}

const nounByTool = {
  rainbond_manage_component_autoscaler: '自动伸缩',
  rainbond_manage_component_connection_envs: '连接信息',
  rainbond_manage_component_dependency: '组件依赖',
  rainbond_manage_component_envs: '环境变量',
  rainbond_manage_component_ports: '组件端口',
  rainbond_manage_component_probe: '探针',
  rainbond_manage_component_storage: '组件存储',
  rainbond_handle_component_ports: '组件端口',
  rainbond_operate_app: '组件',
}

function readOperationLabel(toolName, input) {
  if (!input || typeof input !== 'object') return ''
  const op =
    typeof input.operation === 'string'
      ? input.operation.toLowerCase()
      : typeof input.action === 'string'
        ? input.action.toLowerCase()
        : ''
  if (!op) return ''
  const override = operationLabelOverrides[toolName] && operationLabelOverrides[toolName][op]
  if (override) return override
  const verb = operationVerbMeta[op]
  const noun = nounByTool[toolName]
  return verb && noun ? `${verb}${noun}` : ''
}

function humanizeUnknownTool(toolName) {
  if (!toolName || typeof toolName !== 'string') return '工具调用'
  const normalized = toolName.replace(/\s+/g, '_').toLowerCase()
  const name = normalized.startsWith('rainbond_') ? normalized.slice('rainbond_'.length) : normalized
  const segments = name.split('_').filter(Boolean)
  if (!segments.length) return '工具调用'
  const verbMap = {
    get: '查看',
    list: '查询',
    query: '查询',
    create: '新增',
    update: '更新',
    delete: '删除',
    rollback: '回滚',
    upgrade: '升级',
    install: '安装',
    build: '构建',
    operate: '操作',
    manage: '管理',
    handle: '操作',
    check: '检测',
    bind: '绑定',
    close: '关闭',
    copy: '复制',
    change: '修改',
    horizontal: '水平伸缩',
    vertical: '垂直伸缩',
  }
  const verb = verbMap[segments[0]] || segments[0]
  const noun = segments.slice(1).join(' ')
  return noun ? `${verb} ${noun}` : verb
}

function readDataValue(data = {}, keys = []) {
  for (const key of keys) {
    if (data[key] !== undefined && data[key] !== null && data[key] !== '') {
      return data[key]
    }
  }
  return ''
}

function getEventDescription(data = {}) {
  const description = readDataValue(data, ['description', 'message', 'content'])
  return typeof description === 'string' ? description.trim() : ''
}

function getToolDisplayName(data = {}) {
  const rawName = readDataValue(data, ['tool_name', 'toolName'])
  if (!rawName) return ''
  const rawText = String(rawName).trim()
  const snakeName = rawText.replace(/\s+/g, '_').toLowerCase()
  const normalized = snakeName.replace(/^rainbond/, 'rainbond_').replace(/__+/g, '_')
  const withoutRainbond = normalized.replace(/^rainbond_?/, '')
  const candidates = [rawText, snakeName, normalized, withoutRainbond]
  const input = data.input_summary || data.input || {}
  const refined = readOperationLabel(normalized, input)
  if (refined) return refined
  for (const candidate of candidates) {
    if (toolNameMeta[candidate]) return toolNameMeta[candidate]
  }
  return humanizeUnknownTool(rawText)
}

function buildEventSummary(event = {}) {
  const data = event.data || {}
  const description = getEventDescription(data)
  const toolName = getToolDisplayName(data)

  switch (event.eventType) {
    case 'task_run.started':
      return description || '任务已开始执行。'
    case 'ai.plan.created':
      return description || '已生成执行计划，开始按步骤执行。'
    case 'ai.step.started':
      return description || 'AI 正在分析任务并准备执行。'
    case 'ai.step.finished':
      return description || 'AI 已输出执行结果。'
    case 'tool.started':
      return toolName ? `准备${toolName}。` : description || '准备调用工具。'
    case 'tool.finished':
      return toolName ? `${toolName}已完成。` : description || '工具调用已完成。'
    case 'tool.failed':
      return description ? `工具调用失败：${description}` : toolName ? `${toolName}失败。` : '工具调用失败。'
    case 'approval.requested':
      if (data.auto_approval_eligible === true) {
        return description || '当前步骤符合任务自动审批策略，系统将自动批准后继续执行。'
      }
      return description || '当前步骤需要管理员审批，审批通过后继续执行。'
    case 'approval.resolved': {
      const status = readDataValue(data, ['status', 'decision'])
      const comment = readDataValue(data, ['comment'])
      if (status === 'approved') return comment || '审批已通过，任务继续执行。'
      if (status === 'rejected') return '审批已拒绝，任务停止执行。'
      return description || '审批已处理。'
    }
    case 'task_run.completed':
      return description || '任务已执行完成。'
    case 'task_run.failed':
      return description || '任务执行失败。'
    case 'task_run.cancelled':
      return description || '任务已取消。'
    case 'task_run.skipped':
      return description || '任务被跳过。'
    default:
      return description || event.eventType || '-'
  }
}

function eventColor(event) {
  if (event.eventType.indexOf('failed') >= 0) return 'red'
  if (event.eventType.indexOf('approval') >= 0) return 'orange'
  if (event.eventType.indexOf('completed') >= 0 || event.eventType.indexOf('finished') >= 0) return 'green'
  return 'blue'
}

function MarkdownBody({ content }) {
  return (
    <div className={styles.markdownBody}>
      <ReactMarkdown source={renderMarkdownSource(content || '-')} escapeHtml={false} />
    </div>
  )
}

export default class InspectionTab extends Component {
  constructor(props) {
    super(props)
    this.formRef = React.createRef()
    this.pollTimer = null
    this.taskListTimer = null
    this.state = {
      tasks: [],
      loading: false,
      saving: false,
      editingTaskId: null,
      taskModalVisible: false,
      recordsVisible: false,
      selectedTask: null,
      runs: [],
      runsLoading: false,
      detailVisible: false,
      decidingApprovalId: '',
      handoffLoading: false,
      notificationReadiness: null,
      notificationReadinessLoading: false,
      demoLoading: false,
      selectedRun: null,
      runEvents: [],
      runDetailLoading: false,
      runTimelineExpanded: false,
      clusterOptions: [],
      teamOptions: [],
      appOptions: [],
      componentOptions: [],
      cascadeLoading: {
        clusters: false,
        teams: false,
        apps: false,
        components: false,
      },
    }
  }

  componentDidMount() {
    if (!isEnterpriseAdmin(this.props)) return
    this.loadTasks()
    this.loadClusters()
    this.startTaskListPolling()
  }

  componentWillUnmount() {
    this.stopPolling()
    this.stopTaskListPolling()
  }

  getDefaultValues = () => ({
    taskName: '',
    cluster: 'rainbond',
    team: '',
    app: '',
    component: '',
    targetDescription: '',
    resultMode: 'assertion',
    scheduleType: 'loop',
    cronExpr: '0 9 * * *',
    notifyStrategy: 'record_only',
    approvalMode: 'manual',
    enabled: true,
  })

  getHostDispatch = () => (typeof this.props.dispatch === 'function' ? this.props.dispatch : null)

  startTaskListPolling = () => {
    this.stopTaskListPolling()
    this.taskListTimer = setInterval(() => {
      this.loadTasks({ silent: true })
    }, 10000)
  }

  stopTaskListPolling = () => {
    if (this.taskListTimer) {
      clearInterval(this.taskListTimer)
      this.taskListTimer = null
    }
  }

  navigateTo = (path) => {
    if (!path) return
    const dispatch = this.getHostDispatch()
    if (dispatch) {
      dispatch({
        type: '@@router/CALL_HISTORY_METHOD',
        payload: {
          method: 'push',
          args: [path],
        },
      })
      return
    }
    if (window && window.location) {
      window.location.hash = path
    }
  }

  getFallbackClusters = () => {
    const clusters = readList(this.props.cluster_info, []).length
      ? this.props.cluster_info
      : readList(this.props, ['baseInfo.cluster_info', 'reduxInfo.region.cluster_info', 'region.cluster_info'])
    return normalizeClusterOptions(clusters)
  }

  getFallbackTeams = (regionName) => {
    const currentUser = this.props.currentUser || this.props?.baseInfo?.currentUser || this.props?.user?.currentUser || {}
    const teams = readList(currentUser.teams)
    return normalizeTeamOptions(
      teams.filter((team) => {
        const regions = readList(team.region)
        if (!regionName || !regions.length) return true
        return regions.some((region) => (region.team_region_name || region.region_name) === regionName)
      })
    )
  }

  dispatchRequest = (type, payload, handleError) =>
    new Promise((resolve, reject) => {
      const dispatch = this.getHostDispatch()
      if (!dispatch) {
        reject(new Error('宿主 dispatch 不可用'))
        return
      }
      dispatch({
        type,
        payload,
        callback: resolve,
        handleError: (err) => {
          if (handleError) handleError(err)
          reject(err || new Error('请求失败'))
        },
      })
    })

  setCascadeLoading = (key, loading) => {
    this.setState((state) => ({
      cascadeLoading: {
        ...state.cascadeLoading,
        [key]: loading,
      },
    }))
  }

  findOption = (key, value) => {
    const list = this.state[key] || []
    return list.find((item) => String(item.value) === String(value))
  }

  loadClusters = () => {
    const enterpriseId = getEnterpriseId(this.props)
    const fallback = this.getFallbackClusters()
    if (!this.getHostDispatch() || !enterpriseId) {
      this.setState({ clusterOptions: fallback })
      return Promise.resolve(fallback)
    }
    this.setCascadeLoading('clusters', true)
    return this.dispatchRequest('region/fetchEnterpriseClusters', {
      enterprise_id: enterpriseId,
      check_status: 'yes',
    })
      .then((res) => {
        const list = normalizeClusterOptions(readList(res, ['list', 'data.list']))
        const clusterOptions = list.length ? list : fallback
        this.setState({ clusterOptions })
        return clusterOptions
      })
      .catch(() => {
        this.setState({ clusterOptions: fallback })
        return fallback
      })
      .finally(() => this.setCascadeLoading('clusters', false))
  }

  loadTeams = (regionName) => {
    const enterpriseId = getEnterpriseId(this.props)
    const cluster = this.findOption('clusterOptions', regionName)
    const fallback = this.getFallbackTeams(regionName)
    this.setState({ teamOptions: fallback, appOptions: [], componentOptions: [] })
    if (!this.getHostDispatch() || !enterpriseId || !cluster) {
      return Promise.resolve(fallback)
    }
    this.setCascadeLoading('teams', true)
    return this.dispatchRequest('region/fetchEnterpriseClusterTenants', {
      enterprise_id: enterpriseId,
      region_id: cluster.regionId || regionName,
      page: 1,
      pageSize: 1000,
    })
      .then((res) => {
        const list = normalizeTeamOptions(readList(res, ['bean.tenants', 'data.bean.tenants', 'list']))
        const teamOptions = list.length ? list : fallback
        this.setState({ teamOptions })
        return teamOptions
      })
      .catch(() => fallback)
      .finally(() => this.setCascadeLoading('teams', false))
  }

  loadApps = (teamName, regionName) => {
    this.setState({ appOptions: [], componentOptions: [] })
    if (!this.getHostDispatch() || !teamName) {
      return Promise.resolve([])
    }
    this.setCascadeLoading('apps', true)
    return this.dispatchRequest('global/fetchGroups', {
      team_name: teamName,
      region_name: regionName,
      noModels: true,
    })
      .then((list) => {
        const appOptions = normalizeAppOptions(readList(list))
        this.setState({ appOptions })
        return appOptions
      })
      .catch(() => [])
      .finally(() => this.setCascadeLoading('apps', false))
  }

  loadComponents = (teamName, regionName, appValue) => {
    this.setState({ componentOptions: [] })
    const app = this.findOption('appOptions', appValue)
    const groupId = app?.appId || appValue
    if (!this.getHostDispatch() || !teamName || !groupId) {
      return Promise.resolve([])
    }
    this.setCascadeLoading('components', true)
    return this.dispatchRequest('application/fetchApps', {
      team_name: teamName,
      region_name: regionName,
      group_id: groupId,
      page: 1,
      page_size: 200,
    })
      .then((res) => {
        const componentOptions = normalizeComponentOptions(readList(res, ['list', 'data.list']))
        this.setState({ componentOptions })
        return componentOptions
      })
      .catch(() => [])
      .finally(() => this.setCascadeLoading('components', false))
  }

  loadTasks = (options = {}) => {
    if (!isEnterpriseAdmin(this.props)) return
    const silent = !!options.silent
    if (!silent) this.setState({ loading: true })
    queryScheduledTasks({ page: 1, page_size: 50 })
      .then((res) => {
        this.setState({ tasks: responseList(res).map(normalizeTask) })
      })
      .catch((err) => {
        if (!silent) {
          notification.error({ message: '获取定时任务失败', description: err.message })
        }
      })
      .finally(() => {
        if (!silent) this.setState({ loading: false })
      })
  }

  openCreateTask = () => {
    this.setState({
      editingTaskId: null,
      taskModalVisible: true,
      notificationReadiness: null,
      notificationReadinessLoading: false,
      demoLoading: false,
    }, () => {
      if (this.formRef.current) {
        this.formRef.current.setFieldsValue(this.getDefaultValues())
      }
      const values = this.getDefaultValues()
      this.loadClusters().then(() => this.loadTeams(values.cluster))
    })
  }

  fillScheduledTaskDemo = async () => {
    const form = this.formRef.current
    if (!form || this.state.editingTaskId || this.state.demoLoading) return

    this.setState({
      demoLoading: true,
      notificationReadiness: null,
      notificationReadinessLoading: false,
    })
    form.setFieldsValue({
      ...SCHEDULED_TASK_DEMO_VALUES,
      cluster: undefined,
      team: undefined,
      app: undefined,
      component: undefined,
    })

    try {
      const clusters = this.state.clusterOptions.length
        ? this.state.clusterOptions
        : await this.loadClusters()
      if (!this.state.taskModalVisible || this.state.editingTaskId) return

      const demoCluster = clusters.find((item) => item.value === 'rainbond') || clusters[0]
      const cluster = demoCluster?.value || 'rainbond'
      form.setFieldsValue({
        cluster,
        team: undefined,
        app: undefined,
        component: undefined,
      })
      await this.loadTeams(cluster)

      if (this.state.taskModalVisible && !this.state.editingTaskId) {
        notification.success({ message: '集群巡检 Demo 已填充' })
      }
    } finally {
      this.setState({ demoLoading: false })
    }
  }

  closeTaskModal = () => {
    this.setState({
      taskModalVisible: false,
      editingTaskId: null,
      teamOptions: [],
      appOptions: [],
      componentOptions: [],
      notificationReadiness: null,
      notificationReadinessLoading: false,
      demoLoading: false,
    })
  }

  buildPayload = (values) => {
    const { editingTaskId } = this.state
    const enterpriseId = getEnterpriseId(this.props)
    const cluster = this.findOption('clusterOptions', values.cluster)
    const team = this.findOption('teamOptions', values.team)
    const app = this.findOption('appOptions', values.app)
    const component = this.findOption('componentOptions', values.component)
    const targetContext = {
      enterprise_id: enterpriseId,
      region_name: values.cluster || 'rainbond',
      region_id: cluster?.regionId || values.cluster || 'rainbond',
      region_alias: cluster?.label || values.cluster || 'rainbond',
      cluster: values.cluster || 'rainbond',
      team_name: values.team || '',
      team_display_name: team?.label || values.team || '',
      namespace: team?.namespace || values.team || '',
      app_id: app?.appId || values.app || '',
      group_id: app?.appId || values.app || '',
      app_name: app?.appName || app?.label || values.app || '',
      component_id: component?.componentAlias || component?.componentId || values.component || '',
      service_id: component?.componentId || '',
      component_alias: component?.componentAlias || values.component || '',
      component_name: component?.componentName || component?.label || values.component || '',
    }
    return {
      enterprise_id: enterpriseId,
      name: values.taskName,
      description: values.targetDescription,
      cron_expr: values.cronExpr || '0 9 * * *',
      timezone: 'Asia/Shanghai',
      enabled: !!values.enabled,
      task_type: 'kubernetes',
      prompt: values.targetDescription,
      result_mode: editingTaskId
        ? values.resultMode === 'report'
          ? 'report'
          : 'assertion'
        : 'assertion',
      target_context: targetContext,
      approval_policy: {
        mode: values.approvalMode === 'auto' ? 'auto' : 'manual',
        scope: 'task',
        high_risk_requires_manual: true,
        delete_requires_manual: true,
      },
      notification_policy: values.notifyStrategy,
      concurrency_policy: 'forbid',
      timeout_seconds: 600,
    }
  }

  handleSaveTask = () => {
    if (!this.formRef.current) return
    this.formRef.current.validateFields().then((values) => {
      const payload = this.buildPayload(values)
      const { editingTaskId } = this.state
      this.setState({ saving: true })
      const request = editingTaskId
        ? updateScheduledTask(editingTaskId, payload)
        : createScheduledTask(payload)
      request
        .then(() => {
          notification.success({ message: editingTaskId ? '定时任务已更新' : '定时任务已新增' })
          this.setState({ taskModalVisible: false, editingTaskId: null })
          this.loadTasks()
        })
        .catch((err) => notification.error({ message: '保存定时任务失败', description: err.message }))
        .finally(() => this.setState({ saving: false }))
    })
  }

  handleEditTask = (task) => {
    this.setState({
      editingTaskId: task.taskId,
      taskModalVisible: true,
      notificationReadiness: null,
      notificationReadinessLoading: false,
    }, () => {
      if (this.formRef.current) {
        this.formRef.current.setFieldsValue({
          taskName: task.taskName,
          cluster: task.cluster || 'rainbond',
          team: task.team,
          app: task.appId || task.app,
          component: task.componentId || task.component,
          targetDescription: task.targetDescription,
          resultMode: task.resultMode || 'assertion',
          approvalMode: task.approvalMode || 'manual',
          scheduleType: task.scheduleType,
          cronExpr: task.cronExpr,
          notifyStrategy: task.notifyStrategy,
          enabled: task.enabled,
        })
      }
      const cluster = task.cluster || 'rainbond'
      this.loadClusters()
        .then(() => this.loadTeams(cluster))
        .then(() => (task.team ? this.loadApps(task.team, cluster) : []))
        .then(() => (task.team && (task.appId || task.app) ? this.loadComponents(task.team, cluster, task.appId || task.app) : []))
      if (task.notifyStrategy !== 'record_only') {
        this.loadNotificationReadiness(task.taskId)
      }
    })
  }

  loadNotificationReadiness = (taskId) => {
    this.setState({ notificationReadinessLoading: true })
    const request = taskId
      ? getScheduledTaskNotificationReadiness(taskId)
      : Promise.all([queryFeishuConfig(), queryFeishuGroups()]).then(
          ([configResponse, groupsResponse]) => ({
            data: buildNewTaskGroupReadiness(configResponse, groupsResponse)
          })
        )
    return request
      .then((res) => {
        const data = responseData(res) || {}
        const readiness = {
          notification_ready: data.notification_ready === true,
          notification_reason: data.notification_reason || null,
          group: data.group || null,
        }
        this.setState({ notificationReadiness: readiness })
        return readiness
      })
      .catch((err) => {
        const readiness = {
          notification_ready: false,
          notification_reason: err?.response?.data?.error?.reason || 'feishu_status_unavailable',
        }
        this.setState({ notificationReadiness: readiness })
        return readiness
      })
      .finally(() => this.setState({ notificationReadinessLoading: false }))
  }

  handleNotifyStrategyChange = (value) => {
    if (value === 'record_only') {
      this.setState({ notificationReadiness: null, notificationReadinessLoading: false })
      return
    }
    this.loadNotificationReadiness(this.state.editingTaskId)
  }

  openFeishuConfiguration = () => {
    if (typeof this.props.onOpenConfiguration === 'function') {
      this.props.onOpenConfiguration('feishu')
    }
  }

  renderNotificationReadiness = () => {
    const { notificationReadiness, notificationReadinessLoading } = this.state
    if (notificationReadinessLoading) {
      return <Alert showIcon type="info" message="正在检查飞书 IM 配置" />
    }
    if (!notificationReadiness) return null
    if (!notificationReadiness.notification_ready) {
      return (
        <Alert
          showIcon
          type="warning"
          message="飞书群聊尚未具备定时任务通知条件"
          description={
            <Space direction="vertical" size={4}>
              <Text>{notificationReadinessReason(notificationReadiness.notification_reason)}</Text>
              <Text type="secondary">请完成飞书应用配置，并登记、启用当前企业唯一的飞书群聊。</Text>
              <Button type="link" style={{ padding: 0 }} onClick={this.openFeishuConfiguration}>
                去配置飞书群聊
              </Button>
            </Space>
          }
        />
      )
    }
    const group = notificationReadiness.group || {}
    const groupName = group.display_name || group.displayName
    return (
      <Alert
        showIcon
        type="success"
        message={groupName ? `定时任务结果将发送到群聊：${groupName}` : '定时任务群聊通知已就绪'}
      />
    )
  }

  handleClusterChange = (cluster) => {
    if (this.formRef.current) {
      this.formRef.current.setFieldsValue({ team: undefined, app: undefined, component: undefined })
    }
    this.loadTeams(cluster)
  }

  handleTeamChange = (team) => {
    const cluster = this.formRef.current?.getFieldValue('cluster')
    if (this.formRef.current) {
      this.formRef.current.setFieldsValue({ app: undefined, component: undefined })
    }
    this.loadApps(team, cluster)
  }

  handleAppChange = (app) => {
    const cluster = this.formRef.current?.getFieldValue('cluster')
    const team = this.formRef.current?.getFieldValue('team')
    if (this.formRef.current) {
      this.formRef.current.setFieldsValue({ component: undefined })
    }
    this.loadComponents(team, cluster, app)
  }

  handleToggleTask = (task) => {
    setScheduledTaskEnabled(task.taskId, !task.enabled)
      .then(() => {
        notification.success({ message: !task.enabled ? '定时任务已启用' : '定时任务已停用' })
        this.loadTasks()
      })
      .catch((err) => notification.error({ message: '修改任务状态失败', description: err.message }))
  }

  handleTestTask = (task) => {
    testScheduledTask(task.taskId)
      .then((res) => {
        const run = normalizeRun(responseData(res) || {})
        notification.success({ message: '测试任务已提交' })
        this.loadTasks({ silent: true })
        this.openRunDetail(run)
      })
      .catch((err) => notification.error({ message: '触发测试失败', description: err.message }))
  }

  handleDeleteTask = (task) => {
    deleteScheduledTask(task.taskId)
      .then(() => {
        notification.success({ message: '定时任务已删除' })
        this.loadTasks()
      })
      .catch((err) => notification.error({ message: '删除定时任务失败', description: err.message }))
  }

  openRecords = (task, focusRunId) => {
    this.setState({
      recordsVisible: true,
      selectedTask: task,
      runsLoading: true,
    })
    queryScheduledTaskRuns(task.taskId, { page: 1, page_size: 20 })
      .then((res) => {
        const runs = responseList(res).map(normalizeRun)
        this.setState({ runs })
        if (focusRunId) {
          const targetRun = runs.find((run) => run.taskRunId === focusRunId)
          if (targetRun) {
            this.openRunDetail(targetRun)
          }
        }
      })
      .catch((err) => notification.error({ message: '获取执行记录失败', description: err.message }))
      .finally(() => this.setState({ runsLoading: false }))
  }

  openPendingApproval = (task) => {
    const pending = task.pendingApproval
    const runId = pending && pending.taskRunId
    if (!runId) {
      notification.warning({ message: '暂无待审批执行记录' })
      return
    }
    this.openRecords(task, runId)
  }

  closeRecords = () => {
    this.setState({
      recordsVisible: false,
      selectedTask: null,
      runs: [],
    })
  }

  stopPolling = () => {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  openRunDetail = (run) => {
    this.stopPolling()
    this.setState({
      detailVisible: true,
      selectedRun: run,
      runEvents: [],
      runDetailLoading: true,
      runTimelineExpanded: !isTerminalRunStatus(run.runStatus),
    })
    this.loadRunDetail(run.taskRunId)
    this.pollTimer = setInterval(() => {
      this.loadRunDetail(run.taskRunId, true)
    }, 3000)
  }

  loadRunDetail = (taskRunId, silent = false) => {
    if (!silent) this.setState({ runDetailLoading: true })
    Promise.all([
      getScheduledTaskRun(taskRunId),
      queryScheduledTaskRunEvents(taskRunId, { page_size: 200 }),
    ])
      .then(([runRes, eventRes]) => {
        const run = normalizeRun(responseData(runRes) || {})
        const events = responseList(eventRes).map(normalizeEvent)
        this.setState((state) => {
          const previousTerminal = state.selectedRun ? isTerminalRunStatus(state.selectedRun.runStatus) : false
          const currentTerminal = isTerminalRunStatus(run.runStatus)
          let runTimelineExpanded = state.runTimelineExpanded
          if (previousTerminal !== currentTerminal) {
            runTimelineExpanded = !currentTerminal
          }
          return { selectedRun: run, runEvents: events, runTimelineExpanded }
        })
        this.loadTasks({ silent: true })
        if (isTerminalRunStatus(run.runStatus)) {
          this.stopPolling()
        }
      })
      .catch((err) => {
        if (!silent) {
          notification.error({ message: '获取执行详情失败', description: err.message })
        }
      })
      .finally(() => {
        if (!silent) this.setState({ runDetailLoading: false })
      })
  }

  closeRunDetail = () => {
    this.stopPolling()
    this.setState({
      detailVisible: false,
      decidingApprovalId: '',
      selectedRun: null,
      runEvents: [],
      runTimelineExpanded: false,
    })
  }

  handleApprovalDecision = (event, decision) => {
    const approvalId = event && event.data && event.data.approval_id
    const { selectedRun } = this.state
    if (!approvalId) {
      notification.error({ message: '处理审批失败', description: '缺少审批 ID' })
      return
    }
    this.setState({ decidingApprovalId: approvalId })
    decideApproval(approvalId, { decision })
      .then(() => {
        notification.success({ message: decision === 'approved' ? '已批准' : '已拒绝' })
        if (selectedRun && selectedRun.taskRunId) {
          this.loadRunDetail(selectedRun.taskRunId, true)
        }
      })
      .catch((err) => notification.error({ message: '处理审批失败', description: err.message }))
      .finally(() => this.setState({ decidingApprovalId: '' }))
  }

  handleRunHandoff = () => {
    const { selectedRun } = this.state
    if (!selectedRun || !selectedRun.taskRunId) {
      notification.warning({ message: '暂无可交接的执行记录' })
      return
    }
    const dispatch = this.getHostDispatch()
    if (!dispatch) {
      notification.error({ message: '打开 AI 对话失败', description: '宿主 dispatch 不可用' })
      return
    }
    this.setState({ handoffLoading: true })
    createScheduledTaskRunHandoff(selectedRun.taskRunId)
      .then((res) => {
        const data = responseData(res) || {}
        const message = data.message || ''
        const context = data.context || {}
        const navigationPath = buildHandoffNavigationPath(context)
        if (navigationPath) {
          this.navigateTo(navigationPath)
        }
        dispatch({ type: 'agent/syncContext', payload: context })
        dispatch({
          type: 'agent/saveState',
          payload: {
            visible: true,
            draft: message,
            context,
            updatedAt: Date.now(),
          },
        })
        notification.success({ message: '已打开 AI 对话', description: '巡检结果已填入输入框，确认后可继续处理。' })
      })
      .catch((err) => notification.error({ message: '打开 AI 对话失败', description: err.message }))
      .finally(() => this.setState({ handoffLoading: false }))
  }

  renderEventBody(event, resolvedApprovals) {
    const approvalId = event && event.data && event.data.approval_id
    const resolvedApproval = approvalId && resolvedApprovals[approvalId]
    const isResolved = !!resolvedApproval
    const resolvedComment = resolvedApproval && resolvedApproval.comment
    const resolvedStatus = resolvedApproval && resolvedApproval.status
    const autoApprovalEligible = event && event.data && event.data.auto_approval_eligible === true
    const autoApproved =
      (resolvedApproval && resolvedApproval.auto_approved === true) ||
      (event && event.data && event.data.auto_approved === true) ||
      (resolvedComment && String(resolvedComment).indexOf('自动批准') >= 0)
    let approvalStatusLabel = '待审批'
    if (isResolved && resolvedStatus === 'approved') {
      approvalStatusLabel = autoApproved ? '已自动批准' : '已批准'
    } else if (isResolved && resolvedStatus === 'rejected') {
      approvalStatusLabel = '已拒绝'
    } else if (isResolved) {
      approvalStatusLabel = '已处理'
    } else if (autoApprovalEligible) {
      approvalStatusLabel = '自动审批中'
    }
    if (event.eventType === 'approval.requested') {
      const showDecisionButtons = approvalId && !isResolved && !autoApprovalEligible
      return (
        <div className={styles.approvalCard}>
          <div className={styles.approvalInfo}>
            <div className={styles.approvalSummary}>{buildEventSummary(event)}</div>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="操作内容" span={2}>
                {getEventDescription(event.data) || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="风险">{renderRisk(event.data && event.data.risk)}</Descriptions.Item>
              <Descriptions.Item label="状态">{approvalStatusLabel}</Descriptions.Item>
              {resolvedComment || autoApprovalEligible ? (
                <Descriptions.Item label="处理说明" span={2}>
                  {resolvedComment || '当前操作符合任务自动审批策略，系统将自动批准。'}
                </Descriptions.Item>
              ) : null}
            </Descriptions>
          </div>
          {showDecisionButtons ? (
            <Space className={styles.approvalActions} direction="vertical" size={8}>
              <Button
                type="primary"
                size="small"
                icon={<CheckOutlined />}
                loading={this.state.decidingApprovalId === approvalId}
                onClick={() => this.handleApprovalDecision(event, 'approved')}
              >
                批准
              </Button>
              <Button
                danger
                size="small"
                icon={<CloseOutlined />}
                loading={this.state.decidingApprovalId === approvalId}
                onClick={() => this.handleApprovalDecision(event, 'rejected')}
              >
                拒绝
              </Button>
            </Space>
          ) : null}
        </div>
      )
    }
    if (event.eventType === 'ai.step.finished') {
      return <MarkdownBody content={buildEventSummary(event)} />
    }
    return <div>{buildEventSummary(event)}</div>
  }

  renderRunDetail() {
    const { selectedRun, runEvents, runDetailLoading, handoffLoading, runTimelineExpanded } = this.state
    const normalizedRunEvents = dedupeRunEvents(runEvents)
    const resolvedApprovals = normalizedRunEvents.reduce((acc, event) => {
      const approvalId = event && event.data && event.data.approval_id
      if (event.eventType === 'approval.resolved' && approvalId) {
        acc[approvalId] = event.data || {}
      }
      return acc
    }, {})
    const requestedApprovals = normalizedRunEvents.reduce((acc, event) => {
      const approvalId = event && event.data && event.data.approval_id
      if (event.eventType === 'approval.requested' && approvalId) {
        acc[approvalId] = true
      }
      return acc
    }, {})
    const displayRunEvents = normalizedRunEvents.filter((event) => {
      const approvalId = event && event.data && event.data.approval_id
      return !(event.eventType === 'approval.resolved' && approvalId && requestedApprovals[approvalId])
    })
    const inspectionEvidence =
      selectedRun && selectedRun.inspectionConclusion && Array.isArray(selectedRun.inspectionConclusion.evidence)
        ? selectedRun.inspectionConclusion.evidence
        : []
    const assertionResults =
      selectedRun && selectedRun.inspectionConclusion && Array.isArray(selectedRun.inspectionConclusion.assertionResults)
        ? selectedRun.inspectionConclusion.assertionResults
        : []
    const runFinished = selectedRun ? isTerminalRunStatus(selectedRun.runStatus) : false
    const timelinePending = !!selectedRun && !runFinished
    const timelineItems = [
      {
        key: 'timeline',
        label: (
          <div className={styles.runTimelineHeader}>
            <Text strong>执行时间线</Text>
            {timelinePending ? (
              <Text type="secondary">
                <LoadingOutlined spin /> 正在执行
              </Text>
            ) : (
              <Text type="secondary">{displayRunEvents.length} 个事件</Text>
            )}
          </div>
        ),
        children: (
          <div className={styles.runTimeline}>
            <Timeline
              pending={timelinePending ? '任务执行中' : runDetailLoading ? '加载中' : false}
              pendingDot={timelinePending ? <LoadingOutlined spin /> : undefined}
              items={displayRunEvents.map((event) => ({
                color: eventColor(event),
                children: (
                  <div>
                    <div className={styles.runEventTitle}>
                      <span>{eventTitle(event)}</span>
                      <Text type="secondary">{event.createdAt}</Text>
                    </div>
                    {this.renderEventBody(event, resolvedApprovals)}
                  </div>
                ),
              }))}
            />
          </div>
        ),
      },
    ]
    return (
      <Modal
        title="任务执行详情"
        open={this.state.detailVisible}
        onCancel={this.closeRunDetail}
        zIndex={RUN_DETAIL_MODAL_Z_INDEX}
        footer={
          <Space>
            {selectedRun ? (
              <Button type="primary" loading={handoffLoading} onClick={this.handleRunHandoff}>
                {(selectedRun.inspectionConclusion && selectedRun.inspectionConclusion.handoffLabel) || '继续分析'}
              </Button>
            ) : null}
            <Button onClick={this.closeRunDetail}>关闭</Button>
          </Space>
        }
        width={960}
      >
        {selectedRun ? (
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="执行 ID">{selectedRun.taskRunId}</Descriptions.Item>
            <Descriptions.Item label="状态">{renderOperationStatus(selectedRun.runStatus)}</Descriptions.Item>
            <Descriptions.Item label="触发方式">{selectedRun.triggerSource}</Descriptions.Item>
            <Descriptions.Item label="巡检结论">{renderInspectionConclusion(selectedRun.inspectionConclusion)}</Descriptions.Item>
            <Descriptions.Item label="开始时间">{selectedRun.startedAt}</Descriptions.Item>
            <Descriptions.Item label="结束时间">{selectedRun.finishedAt}</Descriptions.Item>
            {selectedRun.inspectionConclusion && selectedRun.inspectionConclusion.reason ? (
              <Descriptions.Item label="判断依据" span={2}>
                {selectedRun.inspectionConclusion.reason}
              </Descriptions.Item>
            ) : null}
            {assertionResults.length ? (
              <Descriptions.Item label="判断标准" span={2}>
                <div className={styles.assertionList}>
                  {assertionResults.map((item, index) => (
                    <div className={styles.assertionItem} key={`${item.assertion_id || item.field || 'assertion'}-${index}`}>
                      <div className={styles.assertionHeader}>
                        <Text>{item.description || item.field || '-'}</Text>
                        {renderAssertionResultTag(item.matched)}
                      </div>
                      <Text type="secondary" className={styles.evidenceMeta}>
                        {item.field || '-'} / 期望 {formatAssertionValue(item.expected)} / 实际 {formatAssertionValue(item.actual)}
                      </Text>
                      {item.message ? <Text type="secondary" className={styles.evidenceMeta}>{item.message}</Text> : null}
                    </div>
                  ))}
                </div>
              </Descriptions.Item>
            ) : null}
            {inspectionEvidence.length ? (
              <Descriptions.Item label="结构化依据" span={2}>
                <div className={styles.evidenceList}>
                  {inspectionEvidence.map((item, index) => (
                    <div className={styles.evidenceItem} key={`${item.source || 'source'}-${item.field || 'field'}-${index}`}>
                      <Text>{item.message || item.field || '-'}</Text>
                      <Text type="secondary" className={styles.evidenceMeta}>
                        {item.source || '-'} / {item.field || '-'} / 期望 {item.expected || '-'} / 实际 {item.actual || '-'}
                      </Text>
                    </div>
                  ))}
                </div>
              </Descriptions.Item>
            ) : null}
          </Descriptions>
        ) : null}
        <Collapse
          className={styles.runTimelineCollapse}
          activeKey={runTimelineExpanded ? ['timeline'] : []}
          items={timelineItems}
          onChange={(keys) => this.setState({ runTimelineExpanded: Array.isArray(keys) ? keys.includes('timeline') : keys === 'timeline' })}
        />
        {selectedRun && runFinished ? (
          <div className={styles.runSummary}>
            <Text strong>执行摘要</Text>
            <MarkdownBody content={selectedRun.summary} />
          </div>
        ) : null}
      </Modal>
    )
  }

  render() {
    if (!isEnterpriseAdmin(this.props)) {
      return (
        <div className={styles.tabBody}>
          <Alert
            type="warning"
            showIcon
            message="仅企业管理员可以查看和管理定时任务"
            description="定时任务可能触发集群级查询、写操作和审批流程，因此只对企业管理员开放。"
          />
        </div>
      )
    }
    const {
      tasks,
      loading,
      saving,
      editingTaskId,
      demoLoading,
      taskModalVisible,
      recordsVisible,
      selectedTask,
      runs,
      runsLoading,
      clusterOptions,
      teamOptions,
      appOptions,
      componentOptions,
      cascadeLoading,
    } = this.state
    const taskColumns = [
      {
        title: '任务名称',
        dataIndex: 'taskName',
        key: 'taskName',
        width: 180,
        fixed: 'left',
      },
      {
        title: '目标',
        key: 'target',
        width: 380,
        render: (_, record) => <span>{buildTargetText(record)}</span>,
      },
      {
        title: '执行计划',
        key: 'schedule',
        width: 150,
        render: (_, record) => record.cronExpr || '-',
      },
      {
        title: '状态',
        dataIndex: 'enabled',
        key: 'enabled',
        width: 90,
        render: (enabled) => <Tag color={enabled ? 'success' : 'default'}>{enabled ? '启用' : '停用'}</Tag>,
      },
      {
        title: '执行情况',
        key: 'inspection',
        width: 190,
        render: (_, record) => (
          <Space direction="vertical" size={4}>
            {renderInspectionConclusion(record.inspectionConclusion)}
            {record.pendingApproval ? (
              <Button type="link" className={styles.inlineActionButton} onClick={() => this.openPendingApproval(record)}>
                待审批 {record.pendingApproval.count > 1 ? record.pendingApproval.count : ''}
              </Button>
            ) : null}
          </Space>
        ),
      },
      {
        title: '更新时间',
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        width: 170,
      },
      {
        title: '操作',
        key: 'action',
        width: 380,
        fixed: 'right',
        render: (_, record) => (
          <Space className={styles.tableActionGroup} size={2}>
            <Button type="link" icon={<HistoryOutlined />} onClick={() => this.openRecords(record)}>
              记录
            </Button>
            <Button type="link" icon={<EditOutlined />} onClick={() => this.handleEditTask(record)}>
              编辑
            </Button>
            <Button type="link" icon={<ReloadOutlined />} onClick={() => this.handleTestTask(record)}>
              测试
            </Button>
            <Button type="link" icon={<PlayCircleOutlined />} onClick={() => this.handleToggleTask(record)}>
              {record.enabled ? '停用' : '启用'}
            </Button>
            <Popconfirm
              title="确认删除该定时任务？"
              okText="删除"
              cancelText="取消"
              onConfirm={() => this.handleDeleteTask(record)}
            >
              <Button type="link" danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ),
      },
    ]

    const recordColumns = [
      {
        title: '触发方式',
        dataIndex: 'triggerSource',
        key: 'triggerSource',
        width: 100,
      },
      {
        title: '状态',
        dataIndex: 'runStatus',
        key: 'runStatus',
        width: 120,
        render: renderOperationStatus,
      },
      {
        title: '巡检结论',
        key: 'inspection',
        width: 120,
        render: (_, record) => renderInspectionConclusion(record.inspectionConclusion),
      },
      {
        title: '开始时间',
        dataIndex: 'startedAt',
        key: 'startedAt',
        width: 170,
      },
      {
        title: '结束时间',
        dataIndex: 'finishedAt',
        key: 'finishedAt',
        width: 170,
      },
      {
        title: '详情',
        key: 'detail',
        width: 90,
        render: (_, record) => (
          <Button type="link" icon={<EyeOutlined />} onClick={() => this.openRunDetail(record)}>
            详情
          </Button>
        ),
      },
    ]

    return (
      <div className={styles.tabBody}>
        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <div>
              <h3>定时任务</h3>
              <Text type="secondary">创建任务后可手动测试，并在执行详情中查看 AI 阶段、工具调用、审批和结果</Text>
            </div>
            <Space>
              <Button icon={<ReloadOutlined />} onClick={this.loadTasks}>
                刷新
              </Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={this.openCreateTask}>
                新增任务
              </Button>
            </Space>
          </div>
          <Table
            className={styles.auditTable}
            rowKey="id"
            columns={taskColumns}
            dataSource={tasks}
            loading={loading}
            pagination={false}
            size="middle"
            scroll={{ x: 1560 }}
          />
        </div>

        <Modal
          title={editingTaskId ? '编辑定时任务' : '新增定时任务'}
          open={taskModalVisible}
          onCancel={this.closeTaskModal}
          width={920}
          zIndex={TASK_MODAL_Z_INDEX}
          forceRender
          footer={
            <Space>
              <Button onClick={this.closeTaskModal}>取消</Button>
              <Button loading={saving} type="primary" icon={editingTaskId ? <SaveOutlined /> : <PlusOutlined />} onClick={this.handleSaveTask}>
                {editingTaskId ? '保存修改' : '新增任务'}
              </Button>
            </Space>
          }
        >
          <Form ref={this.formRef} layout="vertical" initialValues={this.getDefaultValues()}>
            <Row gutter={16}>
              <Col xs={24} md={8}>
                <Form.Item
                  label={(
                    <Space size={4}>
                      <span>任务名称</span>
                      {!editingTaskId && (
                        <Tooltip title="填充集群巡检 Demo">
                          <Button
                            aria-label="填充集群巡检 Demo"
                            className={styles.taskDemoButton}
                            type="text"
                            size="small"
                            icon={<ExperimentOutlined />}
                            loading={demoLoading}
                            onClick={this.fillScheduledTaskDemo}
                          />
                        </Tooltip>
                      )}
                    </Space>
                  )}
                  name="taskName"
                  rules={[{ required: true, message: '请输入任务名称' }]}
                >
                  <Input placeholder="例如：rbd-plugins Pod 健康巡检" />
                </Form.Item>
              </Col>
              <Col xs={24} md={8}>
                <Form.Item label="执行时间" name="cronExpr">
                  <Input prefix={<ClockCircleOutlined />} placeholder="0 9 * * *" />
                </Form.Item>
              </Col>
              <Col xs={24} md={8}>
                <Form.Item label="结果处理" name="notifyStrategy">
                  <Select
                    onChange={this.handleNotifyStrategyChange}
                    options={[
                      { label: '仅记录', value: 'record_only' },
                      { label: '总是通知到群聊', value: 'always' },
                      { label: '异常或不确定时通知到群聊', value: 'attention_required' },
                    ]}
                  />
                </Form.Item>
              </Col>
            </Row>

            {this.renderNotificationReadiness()}

            <Row gutter={16}>
              <Col xs={24} md={6}>
                <Form.Item label="集群" name="cluster">
                  <Select
                    showSearch
                    allowClear
                    loading={cascadeLoading.clusters}
                    placeholder="请选择集群"
                    optionFilterProp="label"
                    options={clusterOptions}
                    onChange={this.handleClusterChange}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={6}>
                <Form.Item label="团队" name="team">
                  <Select
                    showSearch
                    allowClear
                    loading={cascadeLoading.teams}
                    placeholder="请选择团队"
                    optionFilterProp="label"
                    options={teamOptions}
                    onChange={this.handleTeamChange}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={6}>
                <Form.Item label="应用" name="app">
                  <Select
                    showSearch
                    allowClear
                    loading={cascadeLoading.apps}
                    placeholder="请选择应用"
                    optionFilterProp="label"
                    options={appOptions}
                    onChange={this.handleAppChange}
                    disabled={!this.formRef.current?.getFieldValue('team')}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={6}>
                <Form.Item label="组件" name="component">
                  <Select
                    showSearch
                    allowClear
                    loading={cascadeLoading.components}
                    placeholder="请选择组件"
                    optionFilterProp="label"
                    options={componentOptions}
                    disabled={!this.formRef.current?.getFieldValue('app')}
                  />
                </Form.Item>
              </Col>
            </Row>

            {editingTaskId && (
              <Form.Item label="任务目的" name="resultMode">
                <Radio.Group buttonStyle="solid">
                  <Radio.Button value="assertion">判断是否正常</Radio.Button>
                  <Radio.Button value="report">仅汇总信息</Radio.Button>
                </Radio.Group>
              </Form.Item>
            )}

            <Form.Item label="任务内容" name="targetDescription" rules={[{ required: true, message: '请输入任务内容' }]}>
              <TextArea
                rows={4}
                placeholder="例如：查看 rainbond 集群 rbd-plugins 命名空间中的 Pod 状态，只做只读检查，发现异常时输出摘要。"
              />
            </Form.Item>

            <Row gutter={16}>
              <Col xs={24} md={24}>
                <Form.Item
                  label="审批方式"
                  name="approvalMode"
                  extra="选择自动审批后，仅中低风险且非删除类操作会按任务策略自动批准，删除操作仍需手动审批"
                >
                  <Radio.Group>
                    <Radio.Button value="manual">手动审批</Radio.Button>
                    <Radio.Button value="auto">自动审批</Radio.Button>
                  </Radio.Group>
                </Form.Item>
              </Col>
              <Col xs={24} md={6}>
                <Form.Item label="是否启用" name="enabled" valuePropName="checked">
                  <Switch checkedChildren="启用" unCheckedChildren="停用" />
                </Form.Item>
              </Col>
            </Row>
          </Form>
        </Modal>

        <Drawer
          title={selectedTask ? `${selectedTask.taskName} - 执行记录` : '执行记录'}
          open={recordsVisible}
          onClose={this.closeRecords}
          width={860}
          zIndex={RECORDS_DRAWER_Z_INDEX}
          destroyOnClose
        >
          <Table
            rowKey="id"
            columns={recordColumns}
            dataSource={runs}
            loading={runsLoading}
            pagination={false}
            size="middle"
          />
        </Drawer>
        {this.renderRunDetail()}
      </div>
    )
  }
}
