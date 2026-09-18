import React from 'react'
import { Badge, Tag, Tooltip } from 'antd'
import styles from './index.less'

const statusMeta = {
  running: {
    label: '正在执行',
    status: 'processing',
  },
  completed: {
    label: '执行完毕',
    status: 'default',
  },
}

const outcomeMeta = {
  success: {
    label: '正常',
    color: 'success',
  },
  warning: {
    label: '警告',
    color: 'warning',
  },
  error: {
    label: '异常',
    color: 'error',
  },
}

const operationStatusMeta = {
  pending: { label: '待执行', color: 'default' },
  running: { label: '执行中', color: 'processing' },
  waiting_approval: { label: '等待审批', color: 'warning' },
  completed: { label: '已完成', color: 'success' },
  failed: { label: '失败', color: 'error' },
  cancelled: { label: '已取消', color: 'default' },
  rejected: { label: '已拒绝', color: 'error' },
}

const riskMeta = {
  none: { label: '无', color: 'default' },
  low: { label: '低', color: 'blue' },
  medium: { label: '中', color: 'orange' },
  high: { label: '高', color: 'red' },
}

const approvalStatusMeta = {
  none: { label: '无需审批', color: 'default' },
  pending: { label: '待审批', color: 'warning' },
  approved: { label: '已通过', color: 'success' },
  rejected: { label: '已拒绝', color: 'error' },
}

const sourceLabelMeta = {
  chat: '对话',
  scheduled_task_test: '定时任务测试',
  scheduled_task: '定时任务执行',
  feishu: '飞书对话',
  rainskills_cli: 'RainSkills CLI',
}

const approvalModeMeta = {
  manual: { label: '手动审批', color: 'blue' },
  auto: { label: '自动审批', color: 'green' },
  unknown: { label: '未知', color: 'default' },
}

const operationTypeFallback = {
  智能体操作: '平台级操作',
  智能体审批: '平台级操作',
  Kubernetes查询: '平台级操作',
  Kubernetes修改: '平台级操作',
  Kubernetes高风险变更: '平台级操作',
}

const actionMeta = [
  { keyword: '新增', className: styles.actionCreate },
  { keyword: '创建', className: styles.actionCreate },
  { keyword: '删除', className: styles.actionDelete },
  { keyword: '移除', className: styles.actionDelete },
  { keyword: '修改', className: styles.actionUpdate },
  { keyword: '更新', className: styles.actionUpdate },
  { keyword: '启用对外访问', className: styles.actionEnable },
  { keyword: '启用对内访问', className: styles.actionEnable },
  { keyword: '启用', className: styles.actionEnable },
  { keyword: '禁用', className: styles.actionDelete },
  { keyword: '启动', className: styles.actionEnable },
  { keyword: '停止', className: styles.actionDelete },
  { keyword: '重启', className: styles.actionUpdate },
  { keyword: '部署', className: styles.actionEnable },
  { keyword: '升级', className: styles.actionUpdate },
].sort((a, b) => b.keyword.length - a.keyword.length)

function normalizeOperationType(value) {
  const raw = value || '平台级操作'
  const compact = String(raw).replace(/\s/g, '')
  return operationTypeFallback[compact] || raw
}

function padNumber(value) {
  return String(value).padStart(2, '0')
}

export function formatBeijingTime(value) {
  if (!value) {
    return '-'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(date)
    .reduce((acc, part) => {
      if (part.type !== 'literal') {
        acc[part.type] = part.value
      }
      return acc
    }, {})

  return `${parts.year}-${parts.month}-${parts.day} ${padNumber(parts.hour)}:${padNumber(
    parts.minute
  )}:${padNumber(parts.second)}`
}

export function renderRunStatus(value) {
  const meta = statusMeta[value] || statusMeta.completed
  return <Badge status={meta.status} text={meta.label} />
}

export function renderOutcome(value) {
  const meta = outcomeMeta[value] || outcomeMeta.success
  return <Tag color={meta.color}>{meta.label}</Tag>
}

export function renderOperationStatus(value) {
  const meta = operationStatusMeta[value] || operationStatusMeta.pending
  return <Tag color={meta.color}>{meta.label}</Tag>
}

export function renderRisk(value) {
  const meta = riskMeta[value] || riskMeta.none
  return <Tag color={meta.color}>{meta.label}</Tag>
}

export function renderApprovalStatus(value, row = {}) {
  const normalized = value && value !== 'none' ? value : row.requires_approval ? 'pending' : 'none'
  const meta = approvalStatusMeta[normalized] || approvalStatusMeta.none
  return <Tag color={meta.color}>{meta.label}</Tag>
}

export function renderSourceLabel(value) {
  return sourceLabelMeta[value] || value || '-'
}

export function renderApprovalMode(value) {
  const meta = approvalModeMeta[value] || approvalModeMeta.manual
  return <Tag color={meta.color}>{meta.label}</Tag>
}

export function renderApprovalSummary(summary = {}, operation = {}) {
  if (operation.source === 'rainskills_cli') {
    return <Tag color="blue">对话审批</Tag>
  }
  const manual = summary.manual || 0
  const auto = summary.auto || 0
  if (auto > 0) {
    return <Tag color="green">自动审批</Tag>
  }
  if (manual > 0) {
    return <Tag color="blue">手动审批</Tag>
  }
  if (summary.mode === 'auto') {
    return <Tag color="green">自动审批</Tag>
  }
  if (summary.mode === 'manual') {
    return <Tag color="blue">手动审批</Tag>
  }
  if (!(summary.total || 0)) {
    return <Tag color="default">无审批</Tag>
  }
  return <Tag color="blue">手动审批</Tag>
}

export function renderLongText(value) {
  return (
    <Tooltip title={value}>
      <span className={styles.ellipsisText}>{value || '-'}</span>
    </Tooltip>
  )
}

export function renderOperationConversation(operation = {}) {
  if (operation.question) {
    return renderLongText(operation.question)
  }
  if (operation.source === 'rainskills_cli') {
    const content = operation.operation_content || operation.operationContent
    return renderLongText(content ? `RainSkills CLI 对话触发：${content}` : 'RainSkills CLI 对话触发')
  }
  return '-'
}

export function getEnterpriseId(props = {}) {
  const { baseInfo = {} } = props
  if (baseInfo.currentUser && baseInfo.currentUser.enterprise_id) {
    return baseInfo.currentUser.enterprise_id
  }
  const hash = window.location.hash || ''
  const pathname = hash.replace(/^#/, '').split('?')[0]
  const match = pathname.match(/\/enterprise\/([^/]+)/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function formatJson(value) {
  if (!value || (typeof value === 'object' && Object.keys(value).length === 0)) {
    return '-'
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch (e) {
    return String(value)
  }
}

function tryParseJson(value) {
  if (typeof value !== 'string') {
    return value
  }
  const text = value.trim()
  if (!text || (!text.startsWith('{') && !text.startsWith('['))) {
    return value
  }
  try {
    return JSON.parse(text)
  } catch (e) {
    return value
  }
}

function parseJsonDeep(value) {
  const parsed = tryParseJson(value)
  if (Array.isArray(parsed)) {
    return parsed.map(parseJsonDeep)
  }
  if (parsed && typeof parsed === 'object') {
    return Object.keys(parsed).reduce((acc, key) => {
      acc[key] = parseJsonDeep(parsed[key])
      return acc
    }, {})
  }
  return parsed
}

export function formatOutputSummaryJson(rows = []) {
  const finishedRows = rows.filter((row) => row && row.event_type === 'tool_call_finished')
  const sourceRows = finishedRows.length ? finishedRows : rows
  const summaries = sourceRows
    .map((row) => row && row.output_summary)
    .filter((value) => value !== undefined && value !== null && value !== '')
    .map(parseJsonDeep)
  if (!summaries.length) {
    return '-'
  }
  const payload = summaries.length === 1 ? summaries[0] : summaries
  try {
    return JSON.stringify(payload, null, 2)
  } catch (e) {
    return String(payload)
  }
}

export function getToolResultBody(row = {}) {
  const parsed = parseJsonDeep(row.output_summary)
  if (parsed && typeof parsed === 'object') {
    const structured = parsed.structuredContent || parsed.structured_content
    if (structured && typeof structured === 'object') {
      if (structured.output_summary !== undefined && structured.output_summary !== null) {
        return structured.output_summary
      }
      return structured
    }
    if (Array.isArray(parsed.content)) {
      const textItem = parsed.content.find((item) => item && item.text !== undefined)
      if (textItem) {
        return parseJsonDeep(textItem.text)
      }
    }
    if (parsed.output_summary !== undefined && parsed.output_summary !== null) {
      return parsed.output_summary
    }
  }
  return parsed || row.output_summary || row.error_message || '-'
}

export function formatToolResultBody(row = {}) {
  const body = getToolResultBody(row)
  if (body === undefined || body === null || body === '') {
    return '-'
  }
  if (typeof body === 'string') {
    return body
  }
  try {
    return JSON.stringify(body, null, 2)
  } catch (e) {
    return String(body)
  }
}

export function formatTraceData(row = {}) {
  if (row.event_type === 'tool_call_finished' || row.event_type === 'tool_call_failed') {
    return formatToolResultBody(row)
  }
  if (row.input_json !== undefined && row.input_json !== null) {
    return formatJson(row.input_json)
  }
  return row.output_summary || '-'
}

export function renderTraceEventLabel(value) {
  if (value === 'tool_call_started') {
    return '开始'
  }
  if (value === 'tool_call_finished') {
    return '结束'
  }
  if (value === 'tool_call_failed') {
    return '失败'
  }
  return value || '-'
}

function readString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value)
    }
  }
  return ''
}

function readOperationDescriptor(context = {}) {
  const descriptor = context.operation_descriptor || context.operationDescriptor
  if (
    !descriptor ||
    descriptor.schema !== 'rainskills.audit-operation.v1' ||
    !Array.isArray(descriptor.targets)
  ) {
    return null
  }
  return descriptor
}

function readSingleDescriptorTarget(context = {}) {
  const descriptor = readOperationDescriptor(context)
  if (!descriptor || descriptor.target_mode !== 'single' || descriptor.targets.length !== 1) {
    return null
  }
  const target = descriptor.targets[0]
  return target && target.type === 'component' ? target : null
}

function readComponentNavigationAlias(context = {}) {
  const descriptorTarget = readSingleDescriptorTarget(context)
  const descriptorAlias = descriptorTarget
    ? readString(descriptorTarget.navigation_id, descriptorTarget.navigationId)
    : ''
  if (descriptorAlias) {
    return descriptorAlias
  }
  const explicitAlias = readString(
    context.service_alias,
    context.serviceAlias,
    context.component_alias,
    context.componentAlias
  )
  if (explicitAlias) {
    return explicitAlias
  }
  const legacyID = readString(
    context.component_id,
    context.componentId,
    context.service_id,
    context.serviceId
  )
  return legacyID.startsWith('gr') ? legacyID : ''
}

function getAction(content) {
  return actionMeta.find((item) => content.startsWith(item.keyword))
}

function isKubernetesOperationRecord(record = {}) {
  const context = record.targetContext || {}
  return (
    context.resource_scope === 'kubernetes' ||
    context.resourceScope === 'kubernetes' ||
    Boolean(
      readString(context.namespace) &&
        readString(context.kind) &&
        readString(context.name)
    ) ||
    /^在 .+ 集群的 .+ 命名空间中，/.test(record.operationContent || '') ||
    String(record.operationContent || '').indexOf('Kubernetes') >= 0
  )
}

function isAiEngineOperationRecord(record = {}) {
  const context = record.targetContext || {}
  const descriptor = readOperationDescriptor(context)
  const resourceType = readString(
    descriptor && descriptor.resource_type,
    descriptor && descriptor.resourceType
  )
  return (
    resourceType.startsWith('ai_engine_') ||
    resourceType === 'platform_plugin' ||
    Boolean(
      readString(
        context.plugin_id,
        context.pluginId,
        context.model_key,
        context.modelKey,
        context.instance_id,
        context.instanceId,
        context.instance_name,
        context.instanceName,
        context.job_name,
        context.jobName
      )
    )
  )
}

function renderPlainOperationContent(content, actionNode, action) {
  return (
    <Tooltip title={content}>
      <span className={styles.operationContentText}>
        {actionNode}
        <span>{action ? content.slice(action.keyword.length) : content}</span>
      </span>
    </Tooltip>
  )
}

function getTargetName(record) {
  const context = record.targetContext || {}
  const content = record.operationContent || ''
  const descriptorTarget = readSingleDescriptorTarget(context)
  const fromContext = readString(
    descriptorTarget && descriptorTarget.name,
    descriptorTarget && descriptorTarget.navigation_id,
    context.service_cname,
    context.serviceCname,
    context.component_name,
    context.componentName,
    context.app_name,
    context.appName,
    context.group_name,
    context.groupName,
    context.group_alias,
    context.groupAlias
  )
  if (fromContext) {
    return fromContext
  }
  const action = getAction(content)
  const body = action ? content.slice(action.keyword.length).trim() : content
  const match = body.match(/^(.+?)(?:\s+的|组件|应用|集群|端口|存储|环境变量|$)/)
  return match && match[1] ? match[1].trim() : ''
}

function getTargetContext(record) {
  const context = record.targetContext || {}
  const descriptorTarget = readSingleDescriptorTarget(context)
  const teamName = readString(context.team_name, context.teamName)
  return {
    teamName,
    teamDisplayName: readString(
      context.team_display_name,
      context.teamDisplayName,
      context.team_alias,
      context.teamAlias,
      context.tenant_alias,
      context.tenantAlias,
      context.tenant_display_name,
      context.tenantDisplayName,
      context.tenant_name,
      context.tenantName
    ),
    regionName: readString(context.region_name, context.regionName, context.cluster),
    appID: readString(context.app_id, context.appId, context.group_id, context.groupId),
    appName: readString(
      context.app_name,
      context.appName,
      context.group_name,
      context.groupName,
      context.group_alias,
      context.groupAlias
    ),
    componentID: readComponentNavigationAlias(context),
    componentName: readString(
      descriptorTarget && descriptorTarget.name,
      context.service_cname,
      context.serviceCname,
      context.component_name,
      context.componentName,
      context.component_alias,
      context.componentAlias,
      context.service_alias,
      context.serviceAlias
    ),
  }
}

function buildTeamLink(target) {
  if (!target.teamName || !target.regionName) {
    return ''
  }
  return `/team/${encodeURIComponent(target.teamName)}/region/${encodeURIComponent(
    target.regionName
  )}/index`
}

function buildAppTargetLink(target) {
  if (!target.teamName || !target.regionName || !target.appID) {
    return ''
  }
  return `/team/${encodeURIComponent(target.teamName)}/region/${encodeURIComponent(
    target.regionName
  )}/apps/${encodeURIComponent(target.appID)}/overview`
}

function buildComponentTargetLink(target) {
  const appLink = buildAppTargetLink(target)
  if (!appLink || !target.componentID) {
    return ''
  }
  return `${appLink}?type=components&componentID=${encodeURIComponent(
    target.componentID
  )}&tab=overview`
}

function stripTargetUnit(suffix, unit) {
  const trimmed = suffix.trimStart()
  return trimmed.startsWith(unit) ? trimmed.slice(unit.length).trimStart() : trimmed
}

function getTargetSuffix(content, targetName, unit) {
  if (!targetName) {
    return ''
  }
  const targetIndex = content.indexOf(targetName)
  if (targetIndex < 0) {
    return ''
  }
  return stripTargetUnit(content.slice(targetIndex + targetName.length), unit)
}

function createNavigateButton(label, link, onNavigate, className = styles.operationTargetLink) {
  if (!label) {
    return null
  }
  if (!link) {
    return <span>{label}</span>
  }
  return (
    <button
      className={className}
      type="button"
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (typeof onNavigate === 'function') {
          onNavigate(link)
        }
      }}
    >
      {label}
    </button>
  )
}

function renderScopedOperationContent(record, actionNode, onNavigate) {
  const content = record.operationContent || ''
  const target = getTargetContext(record)
  const parsedTargetName = getTargetName(record)
  const componentName = target.componentName || parsedTargetName
  const appName = target.appName
  const teamDisplayName = target.teamDisplayName || (target.teamName ? '目标团队' : '')
  const teamNode = createNavigateButton(teamDisplayName, buildTeamLink(target), onNavigate)
  const appNode = createNavigateButton(appName, buildAppTargetLink(target), onNavigate)
  const componentNode = createNavigateButton(
    componentName,
    buildComponentTargetLink(target),
    onNavigate
  )

  if (record.operationType === '组件级操作' && componentName) {
    const suffix = getTargetSuffix(content, componentName, '组件')
    return (
      <>
        {appName ? (
          <>
            <span>在 </span>
            {appNode}
            <span> 应用中，</span>
          </>
        ) : null}
        {actionNode}
        {actionNode ? <span> </span> : null}
        {componentNode}
        <span> 组件{suffix}</span>
      </>
    )
  }

  if (
    appName &&
    (record.operationType === '应用级操作' || content.indexOf(`${appName} 应用`) >= 0)
  ) {
    const suffix = getTargetSuffix(content, appName, '应用')
    return (
      <>
        {teamDisplayName ? (
          <>
            <span>在 </span>
            {teamNode}
            <span> 团队中，</span>
          </>
        ) : null}
        {actionNode}
        {actionNode ? <span> </span> : null}
        {appNode}
        <span> 应用{suffix}</span>
      </>
    )
  }

  // Scope describes authorization, not the resource being changed. Older
  // records may lack a descriptor: preserve their content instead of inventing a team action.
  if (record.operationType === '团队级操作' && teamDisplayName &&
      content.indexOf(`${teamDisplayName} 团队`) >= 0) {
    const suffix = getTargetSuffix(content, teamDisplayName, '团队')
    return (
      <>
        {actionNode}
        {actionNode ? <span> </span> : null}
        {teamNode}
        <span> 团队{suffix}</span>
      </>
    )
  }

  return null
}

function buildLegacyTargetLink(record) {
  const context = record.targetContext || {}
  const team = readString(context.team_name, context.teamName)
  const region = readString(context.region_name, context.regionName, context.cluster)
  const appID = readString(context.app_id, context.appId, context.group_id, context.groupId)
  if (!team || !region || !appID) {
    return ''
  }
  const appLink = `/team/${encodeURIComponent(team)}/region/${encodeURIComponent(
    region
  )}/apps/${encodeURIComponent(appID)}/overview`
  const componentID = readComponentNavigationAlias(context)
  const isComponent = record.operationType === '组件级操作' || Boolean(componentID)
  if (isComponent && componentID) {
    return `${appLink}?type=components&componentID=${encodeURIComponent(componentID)}&tab=overview`
  }
  return appLink
}

export function getCurrentUser(props = {}) {
  return props.currentUser || (props.user && props.user.currentUser) || (props.baseInfo && props.baseInfo.currentUser) || {}
}

export function isEnterpriseAdmin(props = {}) {
  const currentUser = getCurrentUser(props)
  const roles = [
    ...(Array.isArray(currentUser.roles) ? currentUser.roles : []),
    ...(Array.isArray(props.roles) ? props.roles : []),
  ].map((item) => String(item).trim().toLowerCase())
  return Boolean(
    currentUser.is_enterprise_admin ||
      currentUser.isEnterpriseAdmin ||
      roles.includes('enterprise_admin') ||
      roles.includes('enterprise-admin') ||
      roles.includes('admin') ||
      roles.includes('owner') ||
      roles.includes('管理员')
  )
}

function resolveTeamDisplayName(teamName, props = {}) {
  if (!teamName) {
    return ''
  }
  const currentUser = getCurrentUser(props)
  const teams = Array.isArray(currentUser.teams) ? currentUser.teams : []
  const candidates = [
    props.baseInfo && props.baseInfo.currentTeam,
    props.currentTeam,
    ...teams,
  ].filter(Boolean)
  const currentTeam = candidates.find((item) => item.team_name === teamName)
  if (!currentTeam || currentTeam.team_name !== teamName) {
    return ''
  }
  return readString(
    currentTeam.team_alias,
    currentTeam.teamAlias,
    currentTeam.tenant_alias,
    currentTeam.tenantAlias,
    currentTeam.team_display_name,
    currentTeam.teamDisplayName
  )
}

export function renderOperationContent(record = {}, onNavigate) {
  const content = record.operationContent || '-'
  const action = getAction(content)
  const actionNode = action ? (
    <span className={`${styles.actionKeyword} ${action.className}`}>{action.keyword}</span>
  ) : null
  if (isKubernetesOperationRecord(record)) {
    return renderPlainOperationContent(content, actionNode, action)
  }
  if (isAiEngineOperationRecord(record)) {
    return renderPlainOperationContent(content, actionNode, action)
  }
  const scopedContent = renderScopedOperationContent(record, actionNode, onNavigate)
  if (scopedContent) {
    return (
      <Tooltip title={content}>
        <span className={styles.operationContentText}>{scopedContent}</span>
      </Tooltip>
    )
  }

  const targetName = getTargetName(record)
  const link = buildLegacyTargetLink(record)
  if (!action && !targetName) {
    return renderLongText(content)
  }
  const targetIndex = targetName ? content.indexOf(targetName) : -1
  if (!targetName || targetIndex < 0) {
    return renderPlainOperationContent(content, actionNode, action)
  }
  const prefix = content.slice(action ? action.keyword.length : 0, targetIndex)
  const suffix = content.slice(targetIndex + targetName.length)
  const targetNode = createNavigateButton(targetName, link, onNavigate)

  return (
    <Tooltip title={content}>
      <span className={styles.operationContentText}>
        {actionNode}
        <span>{prefix}</span>
        {targetNode}
        <span>{suffix}</span>
      </span>
    </Tooltip>
  )
}

export function normalizeOperationRecord(item, props = {}) {
  const targetContext = item.target_context || {}
  const teamName = readString(targetContext.team_name, targetContext.teamName)
  const teamDisplayName =
    readString(
      targetContext.team_display_name,
      targetContext.teamDisplayName,
      targetContext.team_alias,
      targetContext.teamAlias,
      targetContext.tenant_alias,
      targetContext.tenantAlias,
      targetContext.tenant_display_name,
      targetContext.tenantDisplayName
    ) || resolveTeamDisplayName(teamName, props)

  return {
    id: item.operation_id,
    operationId: item.operation_id,
    sessionId: item.session_id,
    runId: item.run_id,
    user: item.user || item.username || item.user_id || '-',
    operationType: normalizeOperationType(item.operation_type),
    operationTime: formatBeijingTime(item.operation_time || item.created_at),
    operationContent: item.operation_content || '-',
    targetContext: teamDisplayName
      ? {
          ...targetContext,
          team_display_name: teamDisplayName,
        }
      : targetContext,
    status: item.status || 'pending',
    source: item.source || 'chat',
    risk: item.risk || 'none',
    toolCount: item.tool_count || 0,
    approvalCount: item.approval_count || 0,
    approvalSummary: item.approval_summary || {
      total: item.approval_count || 0,
      manual: item.approval_count || 0,
      auto: 0,
    },
  }
}

export function normalizeOperationDetail(body) {
  const detail = body && body.data ? body.data : body || null
  if (!detail) {
    return null
  }
  return {
    ...detail,
    skills: Array.isArray(detail.skills) ? detail.skills : [],
    tool_calls: Array.isArray(detail.tool_calls) ? detail.tool_calls : [],
    approvals: Array.isArray(detail.approvals) ? detail.approvals : [],
    confirmation: detail.confirmation || null,
  }
}

export function normalizeOperationStats(meta = {}) {
  const stats = meta.stats || {}
  const approvals = stats.approvals || {}
  const sources = stats.sources || {}
  return {
    approvals: {
      total: approvals.total || 0,
      manual: approvals.manual || 0,
      auto: approvals.auto || 0,
    },
    sources: {
      chat: sources.chat || 0,
      scheduled_task_test: sources.scheduled_task_test || 0,
      scheduled_task: sources.scheduled_task || 0,
      feishu: sources.feishu || 0,
      rainskills_cli: sources.rainskills_cli || 0,
    },
  }
}

export function normalizeExecutionTree(detail = {}) {
  const tree = detail.execution_tree || {}
  if (Array.isArray(tree.nodes) && tree.nodes.length) {
    return tree.nodes
  }
  const traces = Array.isArray(detail.traces) ? detail.traces : []
  const groups = {}
  traces.forEach((trace) => {
    const key = trace.tool_call_id || trace.approval_id || trace.trace_id
    if (!groups[key]) {
      groups[key] = []
    }
    groups[key].push(trace)
  })
  return Object.keys(groups)
    .map((key) => {
      const children = groups[key].sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
      const primary = children.find((trace) => trace.tool_name) || children[0]
      const result = children[children.length - 1]
      return {
        id: key,
        type: primary.tool_name ? 'mcp_call' : primary.event_type,
        title: primary.output_summary || primary.tool_name || primary.skill_id || primary.event_type,
        sequence: primary.sequence || 0,
        skill_id: primary.skill_id,
        tool_name: primary.tool_name,
        tool_call_id: primary.tool_call_id,
        approval: null,
        result: result
          ? {
              event_type: result.event_type,
              summary: result.output_summary,
              error_message: result.error_message,
              output_truncated: result.output_truncated,
              created_at: result.created_at,
            }
          : null,
        children: children.map((trace) => ({
          id: trace.trace_id,
          sequence: trace.sequence,
          type: trace.event_type,
          title: trace.output_summary || trace.tool_name || trace.skill_id || trace.event_type,
          trace,
        })),
      }
    })
    .sort((a, b) => (a.sequence || 0) - (b.sequence || 0))
}

export function getTaskTarget(task) {
  return [task.cluster, task.team, task.app, task.component].filter(Boolean).join(' / ') || '-'
}

export function buildAppLink(task) {
  if (!task.cluster || !task.team || !task.app) {
    return ''
  }
  return `/team/${encodeURIComponent(task.team)}/region/${encodeURIComponent(task.cluster)}/apps/${encodeURIComponent(task.app)}/overview`
}

export function buildComponentLink(task) {
  const appLink = buildAppLink(task)
  if (!appLink || !task.component) {
    return ''
  }
  return `${appLink}?type=components&componentID=${encodeURIComponent(task.component)}&tab=overview`
}

export function getLatestRecord(task) {
  return task.records && task.records.length ? task.records[0] : null
}

export function renderTaskTarget(task) {
  const appLink = buildAppLink(task)
  const componentLink = buildComponentLink(task)
  const targetItems = [
    task.cluster,
    task.team,
    task.app && appLink ? (
      <a href={appLink} target="_blank" rel="noreferrer">
        {task.app}
      </a>
    ) : (
      task.app
    ),
    task.component && componentLink ? (
      <a href={componentLink} target="_blank" rel="noreferrer">
        {task.component}
      </a>
    ) : (
      task.component
    ),
  ].filter(Boolean)

  if (!targetItems.length) {
    return '-'
  }

  return (
    <span className={styles.targetPath}>
      {targetItems.map((item, index) => (
        <React.Fragment key={index}>
          {index > 0 ? <span className={styles.targetSeparator}>/</span> : null}
          <span>{item}</span>
        </React.Fragment>
      ))}
    </span>
  )
}
