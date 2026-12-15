import React, { Component } from 'react'
import dayjs from 'dayjs'
import { Modal, Segmented, message } from 'antd'
import {
  queryLabelValues,
  queryLogsVolume,
} from '../../api'
import LogOutputPanel from './components/LogOutputPanel'
import LogQLQueryPanel from './components/LogQLQueryPanel'
import LokiFilterRow from './components/LokiFilterRow'
import QueryScopePath from './components/QueryScopePath'
import VolumePanel from './components/VolumePanel'
import styles from './index.less'

const {
  MAX_LOGQL_QUERY_LENGTH,
  buildLogqlExample,
  validateLogqlQuery,
} = require('./logqlQuery.cjs')
const {
  LOG_QUERY_LIMIT,
  buildLogCountExpression,
  collectCompleteLogRange,
  parseLogCountFrames,
} = require('./logDownload.cjs')
const { formatLokiQueryError } = require('./logQueryError.cjs')

const REMOTE_VALUE_LABELS = ['stream', 'namespace', 'service_alias', 'container']
const QUERY_FILTER_LABELS = ['stream', 'namespace', 'service_alias', 'container']
const REQUIRED_QUERY_LABELS = ['service_alias']
const LOKI_DATASOURCE_UID = 'P8E80F9AEF21F6940'
const DEFAULT_MAX_LINES = 500

const QUERY_MODE_OPTIONS = [
  { label: '可视化查询', value: 'visual' },
  { label: 'LogQL 查询', value: 'logql' },
]

const CONDITION_DEFINITIONS = [
  {
    id: 'namespace',
    label: 'namespace',
    stage: 1,
    stageTitle: '团队',
    required: true,
    helperText: '选择后自动加载该团队组件',
  },
  {
    id: 'service_alias',
    label: 'service_alias',
    stage: 2,
    stageTitle: '组件',
    required: true,
    helperText: '显示组件名称，内部按组件别名查询',
  },
  {
    id: 'container',
    label: 'container',
    stage: 3,
    stageTitle: '容器',
    required: false,
    helperText: '不选则查询组件全部容器',
  },
  {
    id: 'stream',
    label: 'stream',
    stage: 3,
    stageTitle: '日志级别',
    required: false,
    helperText: '选择组件后即可筛选日志级别',
  },
]

const VALUE_PLACEHOLDERS = {
  stream: '请选择日志级别',
  namespace: '请选择团队',
  service_alias: '请选择组件',
  container: '请选择容器',
}

const LOKI_FILTER_OPTIONS = [
  { label: '行包含', value: 'line_contains' },
  { label: '行不包含', value: 'line_not_contains' },
  { label: '行包含（忽略大小写）', value: 'line_contains_ci' },
  { label: '行不包含（忽略大小写）', value: 'line_not_contains_ci' },
  { label: '行正则匹配', value: 'line_regex_match' },
  { label: '行不匹配正则', value: 'line_not_regex_match' },
  { label: 'IP 行过滤表达式', value: 'ip_line_filter_expression' },
]

const IP_FILTER_OPERATOR_OPTIONS = [
  { label: '=', value: '=' },
  { label: '!=', value: '!=' },
]

const LOKI_INPUT_PLACEHOLDERS = {
  line_contains: '请输入需要包含的文本',
  line_not_contains: '请输入需要排除的文本',
  line_contains_ci: '请输入需要匹配的文本（忽略大小写）',
  line_not_contains_ci: '请输入需要排除的文本（忽略大小写）',
  line_regex_match: '请输入正则表达式',
  line_not_regex_match: '请输入需要排除的正则表达式',
  ip_line_filter_expression: '请输入 IP 行过滤表达式',
}

const LINE_COUNT_OPTIONS = [
  { label: '展示50 行', value: 50 },
  { label: '展示100 行', value: 100 },
  { label: '展示200 行', value: 200 },
  { label: '展示500 行', value: 500 },
  { label: '展示1000 行', value: 1000 },
  { label: '展示2000 行', value: 2000 },
  { label: '展示5000 行', value: 5000 },
]

const TIME_RANGE_PRESET_OPTIONS = [
  { label: '查询最近5分钟', value: '5m' },
  { label: '查询最近15分钟', value: '15m' },
  { label: '查询最近30分钟', value: '30m' },
  { label: '查询最近1小时', value: '1h' },
  { label: '查询最近3小时', value: '3h' },
  { label: '查询最近6小时', value: '6h' },
  { label: '查询最近12小时', value: '12h' },
  { label: '查询最近24小时', value: '24h' },
  { label: '查询最近两天', value: '2d' },
  { label: '查询最近7天', value: '7d' },
  { label: '自定义', value: 'custom' },
]

const AUTO_REFRESH_OPTIONS = [
  { label: '关闭自动刷新', value: 'off', interval: 0 },
  { label: '每5秒自动刷新', value: '5s', interval: 5000 },
  { label: '每10秒自动刷新', value: '10s', interval: 10000 },
  { label: '每30秒自动刷新', value: '30s', interval: 30000 },
  { label: '每1分钟自动刷新', value: '1m', interval: 60000 },
]

const createConditions = () =>
  CONDITION_DEFINITIONS.map(item => ({
    ...item,
    operator: '=',
    value: undefined,
  }))

const normalizeOption = item => {
  if (typeof item === 'string') {
    return {
      label: item,
      value: item,
    }
  }

  return {
    label:
      item?.label ||
      item?.name ||
      item?.alias ||
      item?.team_name ||
      item?.team_alias ||
      item?.tenant_name ||
      item?.service_alias ||
      item?.value ||
      '',
    value:
      item?.value ||
      item?.name ||
      item?.alias ||
      item?.team_name ||
      item?.team_alias ||
      item?.tenant_name ||
      item?.service_alias ||
      item?.label ||
      '',
  }
}

const normalizeOptions = payload => {
  if (!payload) {
    return []
  }

  if (Array.isArray(payload)) {
    return payload.map(normalizeOption)
  }

  if (Array.isArray(payload?.data?.data)) {
    return payload.data.data.map(normalizeOption)
  }

  if (Array.isArray(payload?.data)) {
    return payload.data.map(normalizeOption)
  }

  if (Array.isArray(payload?.data?.values)) {
    return payload.data.values.map(normalizeOption)
  }

  if (Array.isArray(payload?.data?.list)) {
    return payload.data.list.map(normalizeOption)
  }

  if (Array.isArray(payload?.values)) {
    return payload.values.map(normalizeOption)
  }

  if (Array.isArray(payload?.list)) {
    return payload.list.map(normalizeOption)
  }

  return []
}

const normalizeLogLevel = labels => {
  const rawLevel = labels?.level || labels?.detected_level || ''
  return String(rawLevel).toUpperCase()
}

const normalizeLogFrames = frames => {
  const lines = []

  frames.forEach(frame => {
    const fieldNames = (frame?.schema?.fields || []).map(field => field.name)
    const values = frame?.data?.values || []
    const rowCount = Math.max(...values.map(item => (Array.isArray(item) ? item.length : 0)), 0)

    if (!rowCount) {
      return
    }

    const labelsIndex = fieldNames.indexOf('labels')
    const timeIndex = fieldNames.indexOf('Time')
    const lineIndex = fieldNames.indexOf('Line')
    const tsNsIndex = fieldNames.indexOf('tsNs')
    const idIndex = fieldNames.indexOf('id')

    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
      const labels = labelsIndex > -1 ? values[labelsIndex]?.[rowIndex] || {} : {}
      const timestamp = timeIndex > -1 ? Number(values[timeIndex]?.[rowIndex] || 0) : 0
      const tsNs = tsNsIndex > -1 ? values[tsNsIndex]?.[rowIndex] || '' : ''
      const id = idIndex > -1 ? values[idIndex]?.[rowIndex] || `${timestamp}-${rowIndex}` : `${timestamp}-${rowIndex}`
      const time = timestamp ? dayjs(timestamp).format('YYYY-MM-DD HH:mm:ss.SSS') : '-'
      const logMessage = lineIndex > -1 ? values[lineIndex]?.[rowIndex] || '' : ''

      lines.push({
        id,
        tsNs,
        timestamp,
        time,
        level: normalizeLogLevel(labels),
        message: logMessage,
        labels,
        tooltipText: [
          logMessage,
          time,
          ...Object.entries(labels).map(([key, value]) => `${key}: ${value}`),
        ].join('\n'),
      })
    }
  })

  return lines.sort((left, right) => {
    const leftTs = Number(left.tsNs || 0) || left.timestamp || 0
    const rightTs = Number(right.tsNs || 0) || right.timestamp || 0
    return rightTs - leftTs
  })
}

const getDefaultRange = () => {
  const end = dayjs()
  return [end.subtract(1, 'hour'), end]
}

const getRangeByPreset = preset => {
  const end = dayjs()

  switch (preset) {
    case '5m':
      return [end.subtract(5, 'minute'), end]
    case '15m':
      return [end.subtract(15, 'minute'), end]
    case '30m':
      return [end.subtract(30, 'minute'), end]
    case '3h':
      return [end.subtract(3, 'hour'), end]
    case '6h':
      return [end.subtract(6, 'hour'), end]
    case '12h':
      return [end.subtract(12, 'hour'), end]
    case '24h':
      return [end.subtract(24, 'hour'), end]
    case '2d':
      return [end.subtract(2, 'day'), end]
    case '7d':
      return [end.subtract(7, 'day'), end]
    case 'custom':
      return null
    case '1h':
    default:
      return [end.subtract(1, 'hour'), end]
  }
}

const toNanoTimestamp = value => value.valueOf() * 1000000
const toMilliTimestampString = value => String(value.valueOf())

export default class Index extends Component {
  constructor(props) {
    super(props)
    this.remoteValueRequestKeys = {}
    this.teamComponentRequestKeys = {}
    this.autoRefreshTimer = null
    this.queryInFlight = false
    this.lastQuerySnapshot = null
    this.lastExecutedQuery = null
    this.lastOverflowPromptKey = null
    this.overflowModal = null
    this.downloadInFlight = false
    this.unmounted = false
    this.state = {
      conditions: createConditions(),
      teamAliasByNamespace: {},
      teamMetaByNamespace: {},
      teamLoading: false,
      componentDisplayByTeamKey: {},
      componentLoadingByTeamKey: {},
      remoteValueOptions: {},
      remoteValueLoading: {},
      remoteValueLoadedKeys: {},
      logVolumeFrames: [],
      logVolumeLoading: false,
      logFrames: [],
      logLines: [],
      logLoading: false,
      logTotal: null,
      logCountFailed: false,
      downloadLoading: false,
      downloadLoaded: 0,
      lineCountPreset: DEFAULT_MAX_LINES,
      logKeyword: '',
      volumeCollapsedManually: false,
      volumeCollapsed: true,
      timeRangePreset: '1h',
      timeRange: undefined,
      lokiFilterType: undefined,
      lokiFilterValue: '',
      ipFilterOperator: '=',
      autoRefreshValue: 'off',
      queryMode: 'visual',
      logqlQuery: '',
      logqlInitialized: false,
      logqlError: '',
    }
  }

  componentDidMount() {
    this.loadTeamOptions()
    this.bootstrapConditionOptions()
  }

  componentWillUnmount() {
    this.unmounted = true
    if (this.overflowModal?.destroy) {
      this.overflowModal.destroy()
    }
    this.clearAutoRefreshTimer()
  }

  loadTeamOptions = () => {
    const { dispatch } = this.props
    const eid = this.props?.globalUtile?.getCurrEnterpriseId?.()
    const page = 1
    const page_size = 9999
    const name = ''
    const currentRegionName =
      this.props?.globalUtile?.getCurrRegionName?.() ||
      this.props?.globalUtil?.getCurrRegionName?.()

    if (typeof dispatch !== 'function' || !eid) {
      this.setState({
        teamAliasByNamespace: {},
        teamMetaByNamespace: {},
        teamLoading: false,
      })
      return
    }

    this.setState({
      teamLoading: true,
    })

    dispatch({
      type: 'global/fetchEnterpriseTeams',
      payload: {
        page,
        page_size,
        enterprise_id: eid,
        name,
      },
      callback: res => {
        const statusCode = res?.status_code || res?.code
        const teamList =
          (res?.bean && res.bean.list) ||
          (res?.data?.bean && res.data.bean.list) ||
          []

        if (statusCode === 200) {
          const teamAliasByNamespace = teamList.reduce((acc, item) => {
            const namespace = item.namespace || item.team_name || item.tenant_name
            if (namespace) {
              acc[namespace] = item.team_alias || item.tenant_alias || namespace
            }
            return acc
          }, {})
          const teamMetaByNamespace = teamList.reduce((acc, item) => {
            const namespace = item.namespace || item.team_name || item.tenant_name
            const teamName = item.team_name || item.tenant_name
            const regionName = currentRegionName || item.region

            if (namespace && teamName && regionName) {
              acc[namespace] = {
                teamName,
                regionName,
              }
            }
            return acc
          }, {})

          this.setState({
            teamAliasByNamespace,
            teamMetaByNamespace,
            teamLoading: false,
          }, () => this.loadSelectedTeamComponents())
          return
        }

        this.setState({
          teamAliasByNamespace: {},
          teamMetaByNamespace: {},
          teamLoading: false,
        })
      },
    })
  }

  getSelectedTeamContext = (conditions = this.state.conditions) => {
    const teamCondition = conditions.find(
      item => item.label === 'namespace' && item.value
    )
    const namespace = teamCondition?.value
    const teamMeta = namespace
      ? this.state.teamMetaByNamespace[namespace]
      : undefined

    if (!namespace || !teamMeta?.teamName || !teamMeta?.regionName) {
      return null
    }

    return {
      namespace,
      ...teamMeta,
      cacheKey: `${teamMeta.regionName}/${teamMeta.teamName}`,
    }
  }

  loadSelectedTeamComponents = (conditions = this.state.conditions) => {
    const { dispatch } = this.props
    const teamContext = this.getSelectedTeamContext(conditions)

    if (typeof dispatch !== 'function' || !teamContext) {
      return
    }

    const { cacheKey, regionName, teamName } = teamContext
    const hasCachedComponents = Object.prototype.hasOwnProperty.call(
      this.state.componentDisplayByTeamKey,
      cacheKey
    )

    if (hasCachedComponents || this.teamComponentRequestKeys[cacheKey]) {
      return
    }

    this.teamComponentRequestKeys[cacheKey] = true
    this.setState(prevState => ({
      componentLoadingByTeamKey: {
        ...prevState.componentLoadingByTeamKey,
        [cacheKey]: true,
      },
    }))

    const finishLoading = componentList => {
      const componentDisplayMap = componentList.reduce((acc, item) => {
        const serviceAlias = item?.service_alias
        if (!serviceAlias) {
          return acc
        }

        const serviceName = item?.service_cname || serviceAlias
        const groupName = item?.group_name
        acc[serviceAlias] = groupName
          ? `${serviceName}（${groupName}）`
          : serviceName
        return acc
      }, {})

      delete this.teamComponentRequestKeys[cacheKey]
      this.setState(prevState => ({
        componentDisplayByTeamKey: {
          ...prevState.componentDisplayByTeamKey,
          [cacheKey]: componentDisplayMap,
        },
        componentLoadingByTeamKey: {
          ...prevState.componentLoadingByTeamKey,
          [cacheKey]: false,
        },
      }))
    }

    dispatch({
      type: 'index/fetchTeamComponents',
      payload: {
        team_name: teamName,
        region_name: regionName,
      },
      callback: res => {
        finishLoading((res && res.list) || [])
      },
      handleError: () => {
        finishLoading([])
      },
    })
  }

  isRemoteValueLabel = label => REMOTE_VALUE_LABELS.includes(label)
  isQueryFilterLabel = label => QUERY_FILTER_LABELS.includes(label)
  hasRequiredQueryCondition = (conditions = this.state.conditions) =>
    conditions.some(item => REQUIRED_QUERY_LABELS.includes(item.label) && item.value)

  getConditionIndex = id =>
    this.state.conditions.findIndex(item => item.id === id)

  cloneTimeRange = timeRange =>
    Array.isArray(timeRange)
      ? timeRange.map(item => (dayjs.isDayjs(item) ? item.clone() : item))
      : timeRange

  createQuerySnapshot = () => ({
    conditions: this.state.conditions.map(item => ({
      id: item.id,
      label: item.label,
      operator: item.operator,
      value: item.value,
    })),
    lineCountPreset: this.state.lineCountPreset,
    timeRangePreset: this.state.timeRangePreset,
    timeRange: this.cloneTimeRange(this.state.timeRange),
    lokiFilterType: this.state.lokiFilterType,
    lokiFilterValue: this.state.lokiFilterValue,
    ipFilterOperator: this.state.ipFilterOperator,
    queryMode: this.state.queryMode,
    logqlQuery: this.state.logqlQuery,
  })

  getQueryRange = ({
    timeRange = this.state.timeRange,
    timeRangePreset = this.state.timeRangePreset,
  } = {}) => {
    const resolvedRange =
      timeRangePreset === 'custom'
        ? timeRange
        : getRangeByPreset(timeRangePreset)
    const [startValue, endValue] = Array.isArray(resolvedRange) && resolvedRange[0] && resolvedRange[1]
      ? resolvedRange
      : getDefaultRange()

    return {
      start: toNanoTimestamp(startValue),
      end: toNanoTimestamp(endValue),
      cacheKey: `${toNanoTimestamp(startValue)}-${toNanoTimestamp(endValue)}`,
    }
  }

  getQueryRangeMillis = ({
    timeRange = this.state.timeRange,
    timeRangePreset = this.state.timeRangePreset,
  } = {}) => {
    const resolvedRange =
      timeRangePreset === 'custom'
        ? timeRange
        : getRangeByPreset(timeRangePreset)
    const [startValue, endValue] = Array.isArray(resolvedRange) && resolvedRange[0] && resolvedRange[1]
      ? resolvedRange
      : getDefaultRange()

    return {
      from: toMilliTimestampString(startValue),
      to: toMilliTimestampString(endValue),
    }
  }

  escapeQueryValue = value =>
    String(value)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')

  escapeRegexValue = value =>
    String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  normalizeIpFilterOperand = value => {
    const normalizedValue = String(value).trim()

    if (!normalizedValue) {
      return '``'
    }

    if (
      (normalizedValue.startsWith('`') && normalizedValue.endsWith('`')) ||
      (normalizedValue.startsWith('"') && normalizedValue.endsWith('"')) ||
      /^[a-zA-Z_][\w-]*\(.+\)$/.test(normalizedValue)
    ) {
      return normalizedValue
    }

    return `\`${normalizedValue.replace(/`/g, '\\`')}\``
  }

  buildLabelQuery = (targetIndex, conditions = this.state.conditions) => {
    const selectors = conditions
      .slice(0, targetIndex)
      .filter(item => this.isQueryFilterLabel(item.label) && item.value)
      .map(item => `${item.label}="${this.escapeQueryValue(item.value)}"`)

    if (!selectors.length) {
      return undefined
    }

    return `{${selectors.join(', ')}}`
  }

  buildSelectorExpression = (conditions = this.state.conditions) => {
    const selectors = conditions
      .filter(item => this.isQueryFilterLabel(item.label) && item.value)
      .map(item => `${item.label}="${this.escapeQueryValue(item.value)}"`)

    if (!selectors.length) {
      return '{}'
    }

    return `{${selectors.join(', ')}}`
  }

  getEffectiveQueryExpression = (querySnapshot = {}) => {
    if (querySnapshot.queryMode === 'logql') {
      return String(querySnapshot.logqlQuery || '').trim()
    }

    return `${this.buildSelectorExpression(querySnapshot.conditions)}${this.buildLokiLineFilterExpression(querySnapshot)}`
  }

  buildLokiLineFilterExpression = ({
    lokiFilterType = this.state.lokiFilterType,
    lokiFilterValue = this.state.lokiFilterValue,
    ipFilterOperator = this.state.ipFilterOperator,
  } = {}) => {

    if (!lokiFilterType || !lokiFilterValue) {
      return ''
    }

    const escapedValue = this.escapeQueryValue(lokiFilterValue)
    const escapedRegexValue = this.escapeRegexValue(lokiFilterValue)
    const ipFilterOperand = this.normalizeIpFilterOperand(lokiFilterValue)

    switch (lokiFilterType) {
      case 'line_contains':
        return ` |= "${escapedValue}"`
      case 'line_not_contains':
        return ` != "${escapedValue}"`
      case 'line_contains_ci':
        return ` |~ "(?i)${escapedRegexValue}"`
      case 'line_not_contains_ci':
        return ` !~ "(?i)${escapedRegexValue}"`
      case 'line_regex_match':
        return ` |~ "${escapedValue}"`
      case 'line_not_regex_match':
        return ` !~ "${escapedValue}"`
      case 'ip_line_filter_expression':
        return ipFilterOperator === '='
          ? ` |= ip(${ipFilterOperand})`
          : ` != ip(${ipFilterOperand})`
      default:
        return ''
    }
  }

  getLogVolumeRangeDuration = ({
    from,
    to,
    intervalMs = 60000,
    maxDataPoints = 1298,
  } = {}) => {
    const fromMs = Number(from)
    const toMs = Number(to)
    const rangeMs =
      Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs
        ? toMs - fromMs
        : intervalMs
    const sampledIntervalMs = Math.ceil(rangeMs / Math.max(1, maxDataPoints))
    const effectiveIntervalMs = Math.max(intervalMs, sampledIntervalMs, 1000)

    return `${Math.ceil(effectiveIntervalMs / 1000)}s`
  }

  buildLogVolumeExpression = (expr, rangeDuration = '60s') =>
    `sum by (level, detected_level) (count_over_time(${expr} [${rangeDuration}]))`

  getMaxLines = (lineCountPreset = this.state.lineCountPreset) => {

    if (typeof lineCountPreset === 'number') {
      return lineCountPreset
    }

    return DEFAULT_MAX_LINES
  }

  getAutoRefreshOption = (value = this.state.autoRefreshValue) =>
    AUTO_REFRESH_OPTIONS.find(item => item.value === value) || AUTO_REFRESH_OPTIONS[0]

  clearAutoRefreshTimer = () => {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer)
      this.autoRefreshTimer = null
    }
  }

  syncAutoRefreshTimer = (value = this.state.autoRefreshValue) => {
    this.clearAutoRefreshTimer()

    const currentOption = this.getAutoRefreshOption(value)
    if (!currentOption.interval) {
      return
    }

    this.autoRefreshTimer = setInterval(() => {
      if (!this.lastQuerySnapshot) {
        return
      }

      this.handleStartQuery({
        showValidationMessage: false,
        silentRefresh: true,
        querySnapshot: this.lastQuerySnapshot,
        persistSnapshot: false,
      })
    }, currentOption.interval)
  }

  resetDependentConditionValues = (conditions, label) => {
    const dependentLabels =
      label === 'namespace'
        ? ['service_alias', 'container', 'stream']
        : label === 'service_alias'
          ? ['container', 'stream']
          : []

    return conditions.map(item =>
      dependentLabels.includes(item.label)
        ? {
          ...item,
          value: undefined,
        }
        : item
    )
  }

  canUseLabelAtIndex = (label, targetIndex, conditions = this.state.conditions) => {
    const hasCompletedLabelBefore = requiredLabel =>
      conditions
        .slice(0, targetIndex)
        .some(item => item.label === requiredLabel && item.value)

    switch (label) {
      case 'namespace':
        return targetIndex === 0
      case 'service_alias':
        return hasCompletedLabelBefore('namespace')
      case 'container':
      case 'stream':
        return hasCompletedLabelBefore('service_alias')
      default:
        return false
    }
  }

  getValueSelectMeta = condition => {
    if (!condition.label) {
      return {
        options: [],
        placeholder: '请先选择规则',
        disabled: true,
        loading: false,
      }
    }

    const targetIndex = this.getConditionIndex(condition.id)
    if (!this.canUseLabelAtIndex(condition.label, targetIndex)) {
      return {
        options: [],
        placeholder:
          condition.label === 'service_alias'
            ? '请先选择团队'
            : '请先选择组件',
        disabled: true,
        loading: false,
      }
    }

    if (this.isRemoteValueLabel(condition.label)) {
      if (condition.label === 'service_alias') {
        const teamContext = this.getSelectedTeamContext()

        if (!teamContext) {
          return {
            options: [],
            placeholder: '请先选择团队',
            disabled: true,
            loading: false,
          }
        }

        const componentDisplayMap =
          this.state.componentDisplayByTeamKey[teamContext.cacheKey] || {}
        const componentMetadataLoaded = Object.prototype.hasOwnProperty.call(
          this.state.componentDisplayByTeamKey,
          teamContext.cacheKey
        )
        const options = componentMetadataLoaded
          ? (this.state.remoteValueOptions.service_alias || []).map(item => {
            const value = item?.value || item?.label || ''
            return {
              ...item,
              value,
              label: componentDisplayMap[value] || item?.label || value,
            }
          })
          : []

        return {
          options,
          placeholder: VALUE_PLACEHOLDERS.service_alias,
          disabled: false,
          loading:
            Boolean(this.state.remoteValueLoading.service_alias) ||
            Boolean(this.state.componentLoadingByTeamKey[teamContext.cacheKey]) ||
            !componentMetadataLoaded,
        }
      }

      const options =
        condition.label === 'namespace'
          ? (this.state.remoteValueOptions.namespace || []).map(item => {
            const value = item?.value || item?.label || ''
            return {
              ...item,
              value,
              label: this.state.teamAliasByNamespace[value] || item?.label || value,
            }
          })
          : this.state.remoteValueOptions[condition.label] || []

      return {
        options,
        placeholder: VALUE_PLACEHOLDERS[condition.label],
        disabled: false,
        loading:
          Boolean(this.state.remoteValueLoading[condition.label]) ||
          (condition.label === 'namespace' && this.state.teamLoading),
      }
    }

    return {
      options: [],
      placeholder: '待后续接口接入',
      disabled: true,
      loading: false,
    }
  }

  bootstrapConditionOptions = () => {
    this.refreshSelectedRemoteOptions()
  }

  loadLabelOptions = async (targetIndex, { force = false, timeRange, conditions } = {}) => {
    const nextConditions = conditions || this.state.conditions
    const targetCondition = nextConditions[targetIndex]
    const label = targetCondition?.label

    if (
      !this.isRemoteValueLabel(label) ||
      !this.canUseLabelAtIndex(label, targetIndex, nextConditions)
    ) {
      return
    }

    const { start, end, cacheKey } = this.getQueryRange(timeRange)
    const query = this.buildLabelQuery(targetIndex, nextConditions)
    const currentLoading = this.state.remoteValueLoading[label]
    const currentLoadedKey = this.state.remoteValueLoadedKeys[label]
    const nextLoadedKey = `${label}:${cacheKey}:${query || 'all'}`

    if (currentLoading || (!force && currentLoadedKey === nextLoadedKey)) {
      return
    }

    this.remoteValueRequestKeys[label] = nextLoadedKey

    this.setState(prevState => ({
      remoteValueLoading: {
        ...prevState.remoteValueLoading,
        [label]: true,
      },
    }))

    try {
      const payload = await queryLabelValues(label, { start, end, query })
      const options = normalizeOptions(payload)

      if (this.remoteValueRequestKeys[label] !== nextLoadedKey) {
        return
      }

      this.setState(prevState => ({
        remoteValueOptions: {
          ...prevState.remoteValueOptions,
          [label]: options,
        },
        remoteValueLoading: {
          ...prevState.remoteValueLoading,
          [label]: false,
        },
        remoteValueLoadedKeys: {
          ...prevState.remoteValueLoadedKeys,
          [label]: nextLoadedKey,
        },
      }))
    } catch (error) {
      if (this.remoteValueRequestKeys[label] !== nextLoadedKey) {
        return
      }

      this.setState(prevState => ({
        remoteValueOptions: {
          ...prevState.remoteValueOptions,
          [label]: [],
        },
        remoteValueLoading: {
          ...prevState.remoteValueLoading,
          [label]: false,
        },
        remoteValueLoadedKeys: {
          ...prevState.remoteValueLoadedKeys,
          [label]: nextLoadedKey,
        },
      }))
    }
  }

  refreshSelectedRemoteOptions = (
    timeRange = this.state.timeRange,
    force = true,
    conditions = this.state.conditions
  ) => {
    conditions.forEach((condition, index) => {
      if (this.isRemoteValueLabel(condition.label)) {
        this.loadLabelOptions(index, { force, timeRange, conditions })
      }
    })
  }

  handleConditionValueChange = label => value => {
    this.setState(prevState => {
      const nextConditions = prevState.conditions.map(item =>
        item.label === label
          ? {
            ...item,
            value,
          }
          : item
      )

      return {
        conditions: this.resetDependentConditionValues(nextConditions, label),
      }
    }, () => {
      const conditions = this.state.conditions

      if (label === 'namespace') {
        if (value) {
          this.loadSelectedTeamComponents(conditions)
          const componentIndex = conditions.findIndex(
            item => item.label === 'service_alias'
          )
          this.loadLabelOptions(componentIndex, {
            force: true,
            conditions,
          })
        }
        return
      }

      if (label === 'service_alias' && value) {
        ['container', 'stream'].forEach(nextLabel => {
          const targetIndex = conditions.findIndex(
            item => item.label === nextLabel
          )
          this.loadLabelOptions(targetIndex, {
            force: true,
            conditions,
          })
        })
      }
    })
  }

  handleQueryModeChange = queryMode => {
    this.setState(prevState => {
      if (queryMode !== 'logql' || prevState.logqlInitialized) {
        return {
          queryMode,
          logqlError: '',
        }
      }

      return {
        queryMode,
        logqlQuery: buildLogqlExample(
          prevState.conditions,
          this.buildLokiLineFilterExpression(prevState)
        ),
        logqlInitialized: true,
        logqlError: '',
      }
    })
  }

  handleLogqlQueryChange = event => {
    this.setState({
      logqlQuery: event.target.value,
      logqlError: '',
    })
  }

  handleUseLogqlExample = () => {
    this.setState(prevState => ({
      logqlQuery: buildLogqlExample(
        prevState.conditions,
        this.buildLokiLineFilterExpression(prevState)
      ),
      logqlInitialized: true,
      logqlError: '',
    }))
  }

  handleEditGeneratedLogql = () => {
    const visualLogqlExpression = buildLogqlExample(
      this.state.conditions,
      this.buildLokiLineFilterExpression()
    )

    if (!visualLogqlExpression) {
      return
    }

    this.setState({
      queryMode: 'logql',
      logqlQuery: visualLogqlExpression,
      logqlInitialized: true,
      logqlError: '',
    })
  }

  handleClearLogqlQuery = () => {
    this.setState({
      logqlQuery: '',
      logqlInitialized: true,
      logqlError: '',
    })
  }

  handleLokiFilterTypeChange = value => {
    this.setState({
      lokiFilterType: value,
      ipFilterOperator: '=',
    })
  }

  handleLokiFilterValueChange = e => {
    this.setState({
      lokiFilterValue: e.target.value,
    })
  }

  handleIpFilterOperatorChange = value => {
    this.setState({
      ipFilterOperator: value,
    })
  }

  handleTimeRangeChange = value => {
    this.setState({
      timeRange: value,
    }, () => {
      this.refreshSelectedRemoteOptions(value, true)
    })
  }

  handleTimeRangePresetChange = value => {
    this.setState({
      timeRangePreset: value,
      ...(value !== 'custom' ? { timeRange: undefined } : {}),
    }, () => {
      this.refreshSelectedRemoteOptions(this.state.timeRange, true)
    })
  }

  handleLogKeywordChange = e => {
    this.setState({
      logKeyword: e.target.value,
    })
  }

  handleLineCountPresetChange = value => {
    this.setState({
      lineCountPreset: value,
    })
  }

  handleAutoRefreshChange = value => {
    this.setState({
      autoRefreshValue: value,
    }, () => {
      this.syncAutoRefreshTimer(value)
    })
  }

  handleStartQuery = async ({
    showValidationMessage = true,
    silentRefresh = false,
    querySnapshot,
    persistSnapshot = true,
  } = {}) => {
    if (this.queryInFlight) {
      return
    }

    let effectiveQuerySnapshot =
      querySnapshot || this.createQuerySnapshot()

    if (!effectiveQuerySnapshot) {
      return
    }

    if (effectiveQuerySnapshot.queryMode === 'logql') {
      const selectedTeam = effectiveQuerySnapshot.conditions.find(
        item => item.label === 'namespace'
      )?.value
      const validation = validateLogqlQuery(
        effectiveQuerySnapshot.logqlQuery,
        selectedTeam
      )

      if (!validation.valid) {
        if (!silentRefresh) {
          this.setState({ logqlError: validation.error })
        }
        return
      }

      effectiveQuerySnapshot = {
        ...effectiveQuerySnapshot,
        logqlQuery: validation.query,
      }
    } else {
      const hasRequiredQueryCondition = this.hasRequiredQueryCondition(
        effectiveQuerySnapshot.conditions
      )

      if (!hasRequiredQueryCondition) {
        if (showValidationMessage) {
          message.warning('请先选择团队和组件后再运行查询')
        }
        return
      }
    }

    if (persistSnapshot) {
      this.lastQuerySnapshot = effectiveQuerySnapshot
    }

    this.queryInFlight = true
    const { from, to } = this.getQueryRangeMillis({
      timeRange: effectiveQuerySnapshot.timeRange,
      timeRangePreset: effectiveQuerySnapshot.timeRangePreset,
    })
    const expr = this.getEffectiveQueryExpression(effectiveQuerySnapshot)
    const maxLines = this.getMaxLines(effectiveQuerySnapshot.lineCountPreset)
    const logVolumeRangeDuration = this.getLogVolumeRangeDuration({
      from,
      to,
      intervalMs: 60000,
      maxDataPoints: 1298,
    })
    const logVolumeExpr = this.buildLogVolumeExpression(expr, logVolumeRangeDuration)

    const baseQuery = {
      datasource: {
        type: 'loki',
        uid: LOKI_DATASOURCE_UID,
      },
      datasourceId: 1,
      direction: 'backward',
      editorMode: effectiveQuerySnapshot.queryMode === 'logql' ? 'code' : 'builder',
      expr,
      intervalMs: 2000,
      legendFormat: '',
      maxDataPoints: 1298,
      maxLines,
      queryType: 'range',
      step: '',
    }

    const logVolumePayload = {
      from,
      to,
      queries: [
        {
          datasource: baseQuery.datasource,
          datasourceId: baseQuery.datasourceId,
          direction: baseQuery.direction,
          editorMode: baseQuery.editorMode,
          refId: 'log-volume-A',
          expr: logVolumeExpr,
          intervalMs: 60000,
          legendFormat: baseQuery.legendFormat,
          maxDataPoints: baseQuery.maxDataPoints,
          queryType: baseQuery.queryType,
          step: logVolumeRangeDuration,
          supportingQueryType: 'logsVolume',
        },
      ],
    }

    const logPayload = {
      from,
      to,
      queries: [
        {
          ...baseQuery,
          refId: 'A',
        },
      ],
    }

    const logCountPayload = {
      from,
      to,
      queries: [
        {
          datasource: baseQuery.datasource,
          datasourceId: baseQuery.datasourceId,
          editorMode: 'code',
          refId: 'log-count-A',
          expr: buildLogCountExpression(expr, from, to),
          intervalMs: Math.max(1, Number(to) - Number(from)),
          legendFormat: '',
          maxDataPoints: 1,
          instant: true,
          range: false,
          queryType: 'instant',
        },
      ],
    }


    if (!silentRefresh) {
      this.setState({
        logVolumeLoading: true,
        logLoading: true,
        logTotal: null,
        logCountFailed: false,
      })
    }

    try {
      const logCountPromise = queryLogsVolume(logCountPayload, {
        dsType: 'loki',
        requestId: 'log-count',
      }).catch(error => {
        console.error('loki count query error', error)
        return null
      })

      const logVolumePromise = queryLogsVolume(logVolumePayload, {
        dsType: 'loki',
        requestId: 'explore_0sv_1',
      }).catch(error => {
        console.error('loki volume query error', error)
        return null
      })

      const logResponse = await queryLogsVolume(logPayload, {
        dsType: 'loki',
        requestId: 'explore_0sv_1',
      })

      const logFrames =
        logResponse?.data?.results?.A?.frames ||
        logResponse?.results?.A?.frames ||
        []
      const logLines = normalizeLogFrames(logFrames)

      this.setState({
        logFrames,
        logLines,
        logLoading: false,
        logqlError: '',
      })

      const [logVolumeResponse, logCountResponse] = await Promise.all([
        logVolumePromise,
        logCountPromise,
      ])

      const logVolumeFrames =
        logVolumeResponse?.data?.results?.['log-volume-A']?.frames ||
        logVolumeResponse?.results?.['log-volume-A']?.frames ||
        []
      const hasLogVolumeData = Array.isArray(logVolumeFrames) && logVolumeFrames.length > 0

      const logCountResult =
        logCountResponse?.data?.results?.['log-count-A'] ||
        logCountResponse?.results?.['log-count-A']
      const logCountFailed = !logCountResult
      const parsedLogTotal = parseLogCountFrames(logCountResult?.frames || [])
      const logTotal = logCountFailed
        ? null
        : Math.max(logLines.length, parsedLogTotal)
      const executedQuery = {
        from: Number(from),
        to: Number(to),
        expr,
        baseQuery,
        total: logTotal,
      }

      this.lastExecutedQuery = executedQuery
      this.setState(prevState => ({
        logVolumeFrames,
        logVolumeLoading: false,
        volumeCollapsed: hasLogVolumeData
          ? prevState.volumeCollapsedManually
          : true,
        volumeCollapsedManually: hasLogVolumeData
          ? prevState.volumeCollapsedManually
          : false,
        logTotal,
        logCountFailed,
      }))

      if (
        !silentRefresh &&
        (logTotal > LOG_QUERY_LIMIT ||
          (logCountFailed && logLines.length >= LOG_QUERY_LIMIT))
      ) {
        this.showLogOverflowPrompt(executedQuery, { countFailed: logCountFailed })
      }
    } catch (error) {
      const errorMessage = formatLokiQueryError(error, {
        isLogql: effectiveQuerySnapshot.queryMode === 'logql',
      })
      this.lastExecutedQuery = null
      this.setState({
        logVolumeFrames: [],
        logVolumeLoading: false,
        logFrames: [],
        logLines: [],
        logLoading: false,
        logTotal: null,
        logCountFailed: false,
        volumeCollapsed: true,
        volumeCollapsedManually: false,
        ...(effectiveQuerySnapshot.queryMode === 'logql' && !silentRefresh
          ? { logqlError: errorMessage }
          : {}),
      })
      if (
        showValidationMessage &&
        effectiveQuerySnapshot.queryMode !== 'logql'
      ) {
        message.error(errorMessage)
      }
      console.error('loki query error', error)
    } finally {
      this.queryInFlight = false
    }
  }

  showLogOverflowPrompt = (queryContext, { countFailed = false } = {}) => {
    const promptKey = `${queryContext.expr}\u0000${queryContext.from}\u0000${queryContext.to}`

    if (this.lastOverflowPromptKey === promptKey) {
      return
    }

    this.lastOverflowPromptKey = promptKey
    if (this.overflowModal?.destroy) {
      this.overflowModal.destroy()
    }
    this.overflowModal = Modal.confirm({
      title: '日志超过页面展示上限',
      content: countFailed
        ? `当前结果已达到 ${LOG_QUERY_LIMIT.toLocaleString()} 条，可能还有更多日志。是否下载当前查询范围的完整日志？`
        : `当前时间范围约有 ${queryContext.total.toLocaleString()} 条日志，页面最多展示 ${LOG_QUERY_LIMIT.toLocaleString()} 条。是否下载当前查询范围的完整日志？`,
      okText: '下载完整日志',
      cancelText: `仅查看最近 ${LOG_QUERY_LIMIT.toLocaleString()} 条`,
      onOk: () => this.handleDownloadLogs(queryContext),
    })
  }

  saveLogFile = logItems => {
    if (!Array.isArray(logItems) || logItems.length === 0) {
      message.warning('当前没有可下载的日志')
      return
    }

    const content = logItems
      .map(item => item.message || '')
      .join('\n')

    const blob = new Blob([content], {
      type: 'text/plain;charset=utf-8',
    })
    const downloadUrl = window.URL.createObjectURL(blob)
    const link = document.createElement('a')

    link.href = downloadUrl
    link.download = `logs-${dayjs().format('YYYYMMDD-HHmmss')}.txt`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(downloadUrl)
  }

  handleDownloadLogs = async (queryContext = this.lastExecutedQuery) => {
    if (!queryContext || this.downloadInFlight) {
      if (!queryContext) {
        message.warning('请先运行日志查询')
      }
      return
    }

    this.downloadInFlight = true
    this.setState({
      downloadLoading: true,
      downloadLoaded: 0,
    })

    try {
      const logItems = await collectCompleteLogRange({
        from: queryContext.from,
        to: queryContext.to,
        limit: LOG_QUERY_LIMIT,
        expectedTotal: queryContext.total,
        fetchRange: async range => {
          const response = await queryLogsVolume({
            from: String(range.from),
            to: String(range.to),
            queries: [
              {
                ...queryContext.baseQuery,
                refId: 'A',
                maxLines: range.limit,
              },
            ],
          }, {
            dsType: 'loki',
            requestId: 'log-download',
          })
          const frames =
            response?.data?.results?.A?.frames ||
            response?.results?.A?.frames ||
            []

          return normalizeLogFrames(frames)
        },
        onProgress: downloadLoaded => {
          if (!this.unmounted) {
            this.setState({ downloadLoaded })
          }
        },
      })

      const sortedLogItems = logItems.sort((left, right) =>
        (right.timestamp || 0) - (left.timestamp || 0)
      )
      if (!this.unmounted) {
        this.saveLogFile(sortedLogItems)
      }
    } catch (error) {
      console.error('download complete logs error', error)
      message.error(error?.message || '完整日志下载失败，请稍后重试')
    } finally {
      this.downloadInFlight = false
      if (!this.unmounted) {
        this.setState({ downloadLoading: false })
      }
    }
  }

  handleToggleVolumeCollapse = () => {
    this.setState(prevState => ({
      volumeCollapsed: !prevState.volumeCollapsed,
      volumeCollapsedManually: prevState.volumeCollapsed
        ? false
        : true,
    }))
  }

  getConditionProgress = (conditions = this.state.conditions) => {
    const teamSelected = conditions.some(
      item => item.label === 'namespace' && item.value
    )
    const componentSelected = conditions.some(
      item => item.label === 'service_alias' && item.value
    )

    if (!teamSelected) {
      return {
        ready: false,
        text: '第 1 步：请选择团队',
      }
    }

    if (!componentSelected) {
      return {
        ready: false,
        text: '第 2 步：请选择组件',
      }
    }

    return {
      ready: true,
      text: '必选条件已完成；可直接运行，或继续选择容器、日志级别',
    }
  }

  render() {
    const {
      conditions,
      lineCountPreset,
      logLines,
      logLoading,
      logVolumeFrames,
      logVolumeLoading,
      logKeyword,
      timeRange,
      timeRangePreset,
      lokiFilterType,
      lokiFilterValue,
      ipFilterOperator,
      autoRefreshValue,
      volumeCollapsed,
      queryMode,
      logqlQuery,
      logqlError,
      logTotal,
      logCountFailed,
      downloadLoading,
      downloadLoaded,
    } = this.state
    const conditionProgress = this.getConditionProgress(conditions)
    const conditionItems = conditions.map(condition => ({
      condition,
      ...this.getValueSelectMeta(condition),
    }))
    const filteredLogLines = logLines.filter(item => {
      if (!logKeyword) {
        return true
      }

      const keyword = logKeyword.toLowerCase()
      const labelsText = Object.entries(item.labels || {})
        .map(([key, value]) => `${key}:${value}`)
        .join(' ')
        .toLowerCase()

      return (
        String(item.message || '').toLowerCase().includes(keyword) ||
        String(item.level || '').toLowerCase().includes(keyword) ||
        String(item.time || '').toLowerCase().includes(keyword) ||
        labelsText.includes(keyword)
      )
    })
    const queryLoading = logVolumeLoading || logLoading
    const selectedNamespace = conditions.find(
      item => item.label === 'namespace'
    )?.value
    const visualLogqlExpression = buildLogqlExample(
      conditions,
      this.buildLokiLineFilterExpression()
    )

    return (
      <div className={styles.container}>
        <section className={styles.section}>
          <div className={styles.queryTitleWrap}>
            <h2 className={styles.queryTitle}>查询条件</h2>
            <div className={styles.queryModeControl}>
              <span>查询方式</span>
              <Segmented
                value={queryMode}
                options={QUERY_MODE_OPTIONS}
                onChange={this.handleQueryModeChange}
              />
            </div>
          </div>
          <div className={styles.queryBody}>
            {queryMode === 'visual' ? (
              <>
                <QueryScopePath
                  conditionItems={conditionItems}
                  onChange={this.handleConditionValueChange}
                  onStartQuery={this.handleStartQuery}
                  queryLoading={queryLoading}
                  queryDisabled={!conditionProgress.ready}
                />
                <LokiFilterRow
                  lokiFilterOptions={LOKI_FILTER_OPTIONS}
                  ipFilterOperatorOptions={IP_FILTER_OPERATOR_OPTIONS}
                  lokiInputPlaceholders={LOKI_INPUT_PLACEHOLDERS}
                  lineCountOptions={LINE_COUNT_OPTIONS}
                  timeRangePresetOptions={TIME_RANGE_PRESET_OPTIONS}
                  autoRefreshOptions={AUTO_REFRESH_OPTIONS}
                  lokiFilterType={lokiFilterType}
                  lokiFilterValue={lokiFilterValue}
                  ipFilterOperator={ipFilterOperator}
                  lineCountPreset={lineCountPreset}
                  timeRangePreset={timeRangePreset}
                  timeRange={timeRange}
                  autoRefreshValue={autoRefreshValue}
                  logqlExpression={visualLogqlExpression}
                  onLokiFilterTypeChange={this.handleLokiFilterTypeChange}
                  onLokiFilterValueChange={this.handleLokiFilterValueChange}
                  onIpFilterOperatorChange={this.handleIpFilterOperatorChange}
                  onLineCountPresetChange={this.handleLineCountPresetChange}
                  onTimeRangePresetChange={this.handleTimeRangePresetChange}
                  onTimeRangeChange={this.handleTimeRangeChange}
                  onAutoRefreshChange={this.handleAutoRefreshChange}
                  onEditLogql={this.handleEditGeneratedLogql}
                />
              </>
            ) : (
              <LogQLQueryPanel
                conditionItems={conditionItems}
                logqlQuery={logqlQuery}
                logqlError={logqlError}
                maxQueryLength={MAX_LOGQL_QUERY_LENGTH}
                lineCountOptions={LINE_COUNT_OPTIONS}
                timeRangePresetOptions={TIME_RANGE_PRESET_OPTIONS}
                autoRefreshOptions={AUTO_REFRESH_OPTIONS}
                lineCountPreset={lineCountPreset}
                timeRangePreset={timeRangePreset}
                timeRange={timeRange}
                autoRefreshValue={autoRefreshValue}
                queryLoading={queryLoading}
                queryDisabled={!selectedNamespace || !logqlQuery.trim()}
                onTeamChange={this.handleConditionValueChange('namespace')}
                onQueryChange={this.handleLogqlQueryChange}
                onUseExample={this.handleUseLogqlExample}
                onClearQuery={this.handleClearLogqlQuery}
                onLineCountPresetChange={this.handleLineCountPresetChange}
                onTimeRangePresetChange={this.handleTimeRangePresetChange}
                onTimeRangeChange={this.handleTimeRangeChange}
                onAutoRefreshChange={this.handleAutoRefreshChange}
                onStartQuery={this.handleStartQuery}
              />
            )}
          </div>
        </section>
        <VolumePanel
          collapsed={volumeCollapsed}
          frames={logVolumeFrames}
          loading={logVolumeLoading}
          onToggleCollapse={this.handleToggleVolumeCollapse}
        />
        <LogOutputPanel
          logKeyword={logKeyword}
          onLogKeywordChange={this.handleLogKeywordChange}
          onDownloadLogs={() => this.handleDownloadLogs()}
          logLines={filteredLogLines}
          previewCount={logLines.length}
          logLoading={logLoading}
          logTotal={logTotal}
          logCountFailed={logCountFailed}
          downloadLoading={downloadLoading}
          downloadLoaded={downloadLoaded}
          downloadDisabled={!this.lastExecutedQuery}
        />
      </div>
    )
  }
}
