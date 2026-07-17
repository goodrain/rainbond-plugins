import React, { Component } from 'react'
import {
  Button,
  Drawer,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  message
} from 'antd'
import {
  ApartmentOutlined,
  CloudServerOutlined,
  ControlOutlined,
  DeploymentUnitOutlined,
  DownloadOutlined,
  HistoryOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  SyncOutlined
} from '@ant-design/icons'
import {
  fetchEnterpriseAppComponents,
  fetchEnterpriseTeamContext,
  fetchConsoleComponentInfo,
  fetchPlatformReport,
  fetchTeamSummaries,
  fetchSecurityIssues,
  fetchScanHistory,
  fetchSecurityConfig,
  exportSecurityReport,
  startGlobalScan,
  updateSecurityConfig
} from '../../api'
import { isStrictEmptyTeamContext } from '../../api/teamContext'
import scanPolling from './scanPolling'
import { getRouteAppID } from './routeHelpers'
import {
  getResourceObject,
  getResourceTypeLabel,
  isResourceOnlyRow
} from './resourcePresentation'
import {
  getDomainMetrics,
  getEnvironmentPosture,
  getHighPrioritySummary
} from './securityPosture'
import styles from './index.less'

const {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  createScanSettleState,
  isScanReportInProgress
} = scanPolling

const severityMeta = {
  critical: { label: '严重', className: styles.critical },
  high: { label: '高危', className: styles.high },
  medium: { label: '中危', className: styles.medium },
  low: { label: '低危', className: styles.low }
}

const severityKeys = ['critical', 'high', 'medium', 'low']

const issueTypeMeta = {
  image: {
    label: '镜像问题',
    action: '改镜像 / 升级依赖 / 重建发布',
    className: styles.imageIssueTag
  },
  runtime: {
    label: '运行问题',
    action: '改配置 / 收敛权限 / 调整资源',
    className: styles.runtimeIssueTag
  }
}

const issueTypeKeys = ['image', 'runtime']
const runtimeCategories = ['配置审计', '权限评估', '基础设施评估']

const domainIconMap = {
  image: CloudServerOutlined,
  runtime: DeploymentUnitOutlined,
  network: ApartmentOutlined,
  access: ControlOutlined
}

const firstValue = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = source[index]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim()
    }
  }
  return ''
}

const isRouteRegionName = value => /^[A-Za-z0-9_.-]+$/.test(String(value || '').trim())

const firstRouteRegionName = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = firstValue([source[index]])
    if (value && isRouteRegionName(value)) {
      return value
    }
  }
  return ''
}

const normalizeList = value => {
  if (Array.isArray(value)) {
    return value
  }
  if (value && Array.isArray(value.list)) {
    return value.list
  }
  if (value && value.bean && Array.isArray(value.bean.list)) {
    return value.bean.list
  }
  return []
}

const componentMapKey = (scope, value) => {
  const key = firstValue([value])
  if (!key) {
    return ''
  }
  return `${firstValue([scope])}\u0000${key}`
}

const formatNumber = value => {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return '0'
  }
  return number.toLocaleString('zh-CN')
}

const configGroups = [
  {
    title: '验证码',
    description: '用于登录、注册和找回密码流程的身份校验。',
    items: [
      ['login_captcha_enabled', '登录验证码'],
      ['register_captcha_enabled', '注册验证码'],
      ['reset_captcha_enabled', '找回密码验证码']
    ]
  },
  {
    title: '访问控制',
    description: '控制登录失败限制。',
    items: [
      ['login_limit_enabled', '登录限制']
    ]
  }
]

export default class PlatformSecurityCenter extends Component {
  state = {
    loading: true,
    report: null,
    teamSummary: { items: [] },
    issues: { total: 0, items: [] },
    issuePage: 1,
    issuePageSize: 8,
    teamFilter: undefined,
    severityFilter: undefined,
    activeIssueType: 'image',
    issueSearch: '',
    historyVisible: false,
    historyLoading: false,
    history: { items: [] },
    configVisible: false,
    configLoading: false,
    scanLoading: false,
    scanPolling: false,
    scanBaseline: null,
    scanSettleState: null,
    scanStartedAt: '',
    scanLastCheckedAt: '',
    scanPollError: false,
    config: null,
    exportLoading: false,
    teamContext: null,
    selectedIssueDetail: null
  }

  scanPollTimer = null

  scanPollDeadline = 0

  isExportingReport = false

  teamContextPromise = null

  componentNameMap = {}

  componentRouteAppIDMap = {}

  componentNamePromises = {}

  componentDetailPromises = {}

  componentDidMount() {
    this.loadDashboard()
  }

  componentWillUnmount() {
    this.clearScanPollTimer()
  }

  getIssueParams = (state = this.state) => ({
    page: state.issuePage,
    page_size: state.issuePageSize,
    team: state.teamFilter,
    severity: state.severityFilter,
    type: state.activeIssueType,
    keyword: state.issueSearch
  })

  getTeamContextSource = () => {
    const { baseInfo = {}, reduxInfo = {}, currentUser, enterprise } = this.props
    const reduxUser = reduxInfo && reduxInfo.user ? reduxInfo.user.currentUser : null
    const reduxEnterprise = reduxInfo && reduxInfo.enterprise
      ? reduxInfo.enterprise.currentEnterprise || reduxInfo.enterprise.enterprise
      : null
    return {
      ...baseInfo,
      reduxInfo,
      currentUser: currentUser || reduxUser,
      enterprise: enterprise || reduxEnterprise,
      currentEnterprise: reduxEnterprise || enterprise
    }
  }

  getRoutePathValue = key => {
    if (typeof window === 'undefined' || !window.location) {
      return ''
    }
    const hashPath = (window.location.hash || '').split('?')[0].replace(/^#/, '')
    const paths = [window.location.pathname || '', hashPath]
    for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
      const parts = paths[pathIndex].split('/').filter(Boolean)
      const index = parts.indexOf(key)
      if (index >= 0 && parts[index + 1]) {
        return parts[index + 1]
      }
    }
    return ''
  }

  getTeamContextItem = (teamName, namespace) => {
    const teamContext = this.state.teamContext
    const teams = teamContext && Array.isArray(teamContext.teams) ? teamContext.teams : []
    for (let index = 0; index < teams.length; index += 1) {
      const team = teams[index]
      if (
        (teamName && (team.team_name === teamName || team.namespace === teamName || team.team_alias === teamName || team.route_team_name === teamName)) ||
        (namespace && (team.team_name === namespace || team.namespace === namespace || team.team_alias === namespace || team.route_team_name === namespace))
      ) {
        return team
      }
    }
    return null
  }

  normalizeTeamSummary = (teamSummary, teamContext) => {
    const items = teamSummary && Array.isArray(teamSummary.items) ? teamSummary.items : []
    if (!teamContext || !teamContext.strict) {
      return { ...(teamSummary || {}), items }
    }
    const teams = Array.isArray(teamContext.teams) ? teamContext.teams : []
    if (teams.length === 0) {
      return { ...(teamSummary || {}), items: [] }
    }
    const byTeamName = {}
    const byNamespace = {}
    teams.forEach(team => {
      if (team.team_name) {
        byTeamName[team.team_name] = team
      }
      if (team.namespace) {
        byNamespace[team.namespace] = team
      }
    })
    const filteredItems = items.reduce((result, item) => {
      const team = byTeamName[item.team_name] || byNamespace[item.team_name] || byNamespace[item.namespace]
      if (!team) {
        return result
      }
      const routeTeamName = firstValue([
        team.route_team_name,
        team.route_disabled ? '' : team.team_name,
        item.route_team_name
      ])
      const routeDisabled = team.route_disabled === true || item.route_disabled === true || !routeTeamName
      result.push({
        ...item,
        team_name: team.team_name || item.team_name,
        team_alias: team.team_alias || item.team_alias || team.team_name || item.team_name,
        team_display_name: team.team_display_name || item.team_display_name || item.team_name,
        namespace: team.namespace || item.namespace,
        ...(routeTeamName ? { route_team_name: routeTeamName } : {}),
        ...(routeDisabled ? { route_disabled: true } : {}),
        region_name: item.region_name || team.region_name
      })
      return result
    }, [])
    return {
      ...(teamSummary || {}),
      items: filteredItems.map((item, index) => ({
        ...item,
        rank: index + 1
      }))
    }
  }

  getRegionName = () => {
    const { baseInfo = {} } = this.props
    const searchParams = new URLSearchParams(
      typeof window !== 'undefined' && window.location
        ? [
          window.location.search.replace(/^\?/, ''),
          (window.location.hash || '').indexOf('?') >= 0
            ? (window.location.hash || '').split('?').slice(1).join('?')
            : ''
        ].filter(Boolean).join('&')
        : ''
    )
    return firstRouteRegionName([
      searchParams.get('regionName'),
      searchParams.get('region_name'),
      this.getRoutePathValue('region'),
      baseInfo.regionName,
      baseInfo.region_name,
      'rainbond'
    ])
  }

  getTeamRegionName = row => {
    const data = typeof row === 'object' && row ? row : { team_name: row }
    const contextTeam = this.getTeamContextItem(data.team_name, data.namespace)
    return firstRouteRegionName([
      this.getRegionName(),
      data.region_name,
      data.team_region_name,
      contextTeam && contextTeam.region_name,
      'rainbond'
    ])
  }

  getRouteTeamName = row => {
    const data = typeof row === 'object' && row ? row : { team_name: row }
    const contextTeam = this.getTeamContextItem(data.team_name, data.namespace)
    if (data.route_disabled === true || (contextTeam && contextTeam.route_disabled === true)) {
      return ''
    }
    return firstValue([
      data.route_team_name,
      contextTeam && contextTeam.route_team_name,
      data.tenant_name,
      contextTeam && contextTeam.team_name,
      data.team_name
    ])
  }

  getTeamRoute = row => {
    const data = typeof row === 'object' && row ? row : { team_name: row }
    const teamName = this.getRouteTeamName(data)
    const regionName = this.getTeamRegionName(data)
    const route = `/team/${encodeURIComponent(teamName || '')}/region/${encodeURIComponent(regionName)}/index`
    if (typeof window !== 'undefined' && window.location && (window.location.hash || '').indexOf('#/') === 0) {
      return `#${route}`
    }
    return route
  }

  openTeam = (event, row) => {
    const teamName = this.getRouteTeamName(row)
    if (!teamName) {
      return
    }
    event.preventDefault()
    const route = this.getTeamRoute(row)
    if (route.indexOf('#') === 0) {
      window.location.hash = route
      return
    }
    window.location.href = route
  }

  getComponentRoute = row => {
    const teamName = this.getRouteTeamName(row)
    const regionName = this.getTeamRegionName(row)
    const appID = getRouteAppID(row) || this.lookupPlatformComponentRouteAppID(row)
    const component = firstValue([row.component, row.service_alias])
    if (!teamName || !regionName || !appID || !component) {
      return ''
    }
    const route = `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/apps/${encodeURIComponent(appID)}/overview?type=components&componentID=${encodeURIComponent(component)}&tab=overview`
    if (typeof window !== 'undefined' && window.location && (window.location.hash || '').indexOf('#/') === 0) {
      return `#${route}`
    }
    return route
  }

  getComponentDisplayName = row => firstValue([
    row.service_cname,
    row.component_display_name,
    row.service_name,
    row.component_name,
    row.component,
    row.service_alias,
    row.resource_name
  ])

  rememberComponentName = (appID, item = {}) => {
    const displayName = firstValue([
      item.service_cname,
      item.component_display_name,
      item.component_cname,
      item.service_name,
      item.component_name
    ])
    const routeAppID = getRouteAppID(item)
    const scopes = [
      item.route_team_name,
      item.tenant_name,
      item.team_name,
      item.namespace,
      appID ? `app:${appID}` : '',
      ''
    ]
    const values = [
      item.service_id,
      item.service_alias,
      item.component,
      item.component_alias,
      item.app_alias,
      item.service_key,
      item.k8s_component_name
    ]
    scopes.forEach(scope => {
      values.forEach(value => {
        const key = componentMapKey(scope, value)
        if (key && displayName) {
          this.componentNameMap[key] = displayName
        }
        if (key && routeAppID) {
          this.componentRouteAppIDMap[key] = routeAppID
        }
      })
    })
  }

  fetchComponentNamesForApp = appID => {
    const normalizedAppID = firstValue([appID])
    if (!normalizedAppID) {
      return Promise.resolve()
    }
    if (this.componentNamePromises[normalizedAppID]) {
      return this.componentNamePromises[normalizedAppID]
    }
    this.componentNamePromises[normalizedAppID] = fetchEnterpriseAppComponents(this.props.baseInfo, normalizedAppID)
      .then(response => {
        normalizeList(response).forEach(item => this.rememberComponentName(normalizedAppID, item))
      })
      .catch(() => {
        delete this.componentNamePromises[normalizedAppID]
      })
    return this.componentNamePromises[normalizedAppID]
  }

  collectIssueComponentQueries = issues => {
    const queries = {}
    normalizeList(issues).forEach(issue => {
      const issueAppID = firstValue([issue.app_id, issue.group_id, issue.appID])
      const rows = normalizeList(issue.resources)
      const sources = rows.length ? rows : [issue]
      sources.forEach(resource => {
        const merged = {
          ...issue,
          ...resource,
          app_id: firstValue([resource.app_id, issue.app_id]),
          group_id: firstValue([resource.group_id, issue.group_id]),
          team_name: firstValue([resource.team_name, issue.team_name]),
          tenant_name: firstValue([resource.tenant_name, issue.tenant_name]),
          namespace: firstValue([resource.namespace, issue.namespace])
                }
                const teamName = this.getRouteTeamName(merged)
                const serviceAlias = firstValue([merged.service_alias, merged.component, merged.component_alias])
                if (!teamName || !serviceAlias || isResourceOnlyRow(merged)) {
                  return
                }
        const key = `${teamName}\u0000${serviceAlias}`
        queries[key] = {
          team_name: teamName,
          route_team_name: teamName,
          namespace: merged.namespace,
          service_alias: serviceAlias,
          component: serviceAlias,
          app_id: firstValue([merged.app_id, merged.group_id, merged.appID, issueAppID])
        }
      })
    })
    return Object.keys(queries).map(key => queries[key])
  }

  fetchComponentNameForQuery = query => {
    const teamName = firstValue([query.team_name, query.route_team_name])
    const serviceAlias = firstValue([query.service_alias, query.component])
    if (!teamName || !serviceAlias) {
      return Promise.resolve()
    }
    const key = `${teamName}\u0000${serviceAlias}`
    if (this.componentDetailPromises[key]) {
      return this.componentDetailPromises[key]
    }
    this.componentDetailPromises[key] = fetchConsoleComponentInfo(this.props.baseInfo, {
      team_name: teamName,
      service_alias: serviceAlias
    })
      .then(component => {
        this.rememberComponentName(firstValue([query.app_id]), {
          ...component,
          team_name: firstValue([component.team_name, component.tenant_name, query.team_name]),
          tenant_name: firstValue([component.tenant_name, component.team_name, query.team_name]),
          namespace: firstValue([component.namespace, query.namespace]),
          route_team_name: teamName,
          service_alias: firstValue([component.service_alias, serviceAlias]),
          component: serviceAlias
        })
      })
      .catch(() => {
        delete this.componentDetailPromises[key]
      })
    return this.componentDetailPromises[key]
  }

  collectIssueAppIDs = issues => {
    const appIDs = {}
    normalizeList(issues).forEach(issue => {
      const issueAppID = firstValue([issue.app_id, issue.group_id, issue.appID])
      if (issueAppID) {
        appIDs[issueAppID] = true
      }
      normalizeList(issue.resources).forEach(resource => {
        const resourceAppID = firstValue([resource.app_id, resource.group_id, resource.appID, issueAppID])
        if (resourceAppID) {
          appIDs[resourceAppID] = true
        }
      })
    })
    return Object.keys(appIDs)
  }

  lookupPlatformComponentDisplayName = row => {
    const routeTeamName = this.getRouteTeamName(row)
    const appID = firstValue([row.app_id, row.group_id, row.appID])
    const values = [
      row.service_id,
      row.component,
      row.service_alias,
      row.component_alias,
      row.resource_name
    ]
    const scopes = [
      routeTeamName,
      row.team_name,
      row.tenant_name,
      row.namespace,
      appID ? `app:${appID}` : '',
      ''
    ]
    for (let scopeIndex = 0; scopeIndex < scopes.length; scopeIndex += 1) {
      for (let valueIndex = 0; valueIndex < values.length; valueIndex += 1) {
        const key = componentMapKey(scopes[scopeIndex], values[valueIndex])
        if (key && this.componentNameMap[key]) {
          return this.componentNameMap[key]
        }
      }
    }
    return ''
  }

  lookupPlatformComponentRouteAppID = row => {
    const routeAppID = getRouteAppID(row)
    if (routeAppID) {
      return routeAppID
    }
    const routeTeamName = this.getRouteTeamName(row)
    const appID = firstValue([row.app_id, row.group_id, row.appID])
    const values = [
      row.service_id,
      row.component,
      row.service_alias,
      row.component_alias,
      row.resource_name
    ]
    const scopes = [
      routeTeamName,
      row.team_name,
      row.tenant_name,
      row.namespace,
      appID ? `app:${appID}` : '',
      ''
    ]
    for (let scopeIndex = 0; scopeIndex < scopes.length; scopeIndex += 1) {
      for (let valueIndex = 0; valueIndex < values.length; valueIndex += 1) {
        const key = componentMapKey(scopes[scopeIndex], values[valueIndex])
        if (key && this.componentRouteAppIDMap[key]) {
          return this.componentRouteAppIDMap[key]
        }
      }
    }
    return ''
  }

  applyPlatformComponentDisplayNames = issues => {
    const sourceItems = normalizeList(issues && issues.items)
    const items = sourceItems.map(issue => {
      const resources = normalizeList(issue.resources).map(resource => {
        const lookupRow = {
          ...issue,
          ...resource,
          app_id: firstValue([resource.app_id, issue.app_id]),
          group_id: firstValue([resource.group_id, issue.group_id]),
          team_name: firstValue([resource.team_name, issue.team_name])
        }
        const displayName = this.lookupPlatformComponentDisplayName(lookupRow)
        const routeAppID = this.lookupPlatformComponentRouteAppID(lookupRow)
        if (!displayName && !routeAppID) {
          return resource
        }
        return {
          ...resource,
          ...(displayName ? { component_display_name: displayName, service_cname: displayName } : {}),
          ...(routeAppID ? { group_id: routeAppID } : {})
        }
      })
      const issueRouteAppID = this.lookupPlatformComponentRouteAppID(issue)
      const issueDisplayName = resources.length === 1
        ? firstValue([resources[0].component_display_name, this.lookupPlatformComponentDisplayName(issue)])
        : this.lookupPlatformComponentDisplayName(issue)
      return {
        ...issue,
        ...(resources.length ? { resources } : {}),
        ...(issueDisplayName ? { component_display_name: issueDisplayName, service_cname: issueDisplayName } : {}),
        ...(issueRouteAppID ? { group_id: issueRouteAppID } : {})
      }
    })
    return {
      ...(issues || {}),
      items
    }
  }

  decorateIssuesWithPlatformComponents = issues => {
    const sourceItems = issues && issues.items ? issues.items : []
    const appIDs = this.collectIssueAppIDs(sourceItems)
    const componentQueries = this.collectIssueComponentQueries(sourceItems)
    const loaders = [
      ...appIDs.map(appID => this.fetchComponentNamesForApp(appID)),
      ...componentQueries.map(query => this.fetchComponentNameForQuery(query))
    ]
    if (!loaders.length) {
      return Promise.resolve(this.applyPlatformComponentDisplayNames(issues))
    }
    return Promise.all(loaders)
      .then(() => this.applyPlatformComponentDisplayNames(issues))
  }

  loadDashboard = (options = {}) => {
    const { baseInfo } = this.props
    const { report: knownReport, silent } = options
    if (!silent) {
      this.setState({ loading: true })
    }
    this.getTeamContext()
      .then(teamContext => Promise.all([
        knownReport ? Promise.resolve(knownReport) : fetchPlatformReport(baseInfo, { teamContext }),
        fetchTeamSummaries(baseInfo, { teamContext }),
        fetchSecurityIssues(baseInfo, this.getIssueParams(), { teamContext })
      ]).then(([report, teamSummary, issues]) => ({
        report,
        teamSummary,
        issues,
        teamContext
      })))
      .then(result => this.decorateIssuesWithPlatformComponents(result.issues)
        .then(issues => ({
          ...result,
          issues
        })))
      .then(({ report, teamSummary, issues, teamContext }) => {
        this.setState(
          {
            report,
            teamSummary: this.normalizeTeamSummary(teamSummary, teamContext),
            issues,
            loading: false
          },
          () => this.resumeScanPollingFromReport(report)
        )
      })
      .catch(() => {
        if (!silent) {
          message.error('安全报告加载失败')
          this.setState({ loading: false })
        }
      })
  }

  resumeScanPollingFromReport = report => {
    if (!isScanReportInProgress(report) || this.state.scanLoading || this.state.scanPolling) {
      return
    }
    this.scanPollDeadline = Date.now() + SCAN_POLL_TIMEOUT_MS
    this.setState(
      {
        scanLoading: false,
        scanPolling: true,
        scanBaseline: createScanBaseline(report),
        scanSettleState: null,
        scanStartedAt: this.formatTime(new Date()),
        scanLastCheckedAt: '',
        scanPollError: false
      },
      () => {
        this.scheduleScanPoll(1000)
      }
    )
  }

  getTeamContext = () => {
    if (this.state.teamContext) {
      return Promise.resolve(this.state.teamContext)
    }
    if (this.teamContextPromise) {
      return this.teamContextPromise
    }
    this.teamContextPromise = fetchEnterpriseTeamContext(this.getTeamContextSource())
      .then(teamContext => {
        if (isStrictEmptyTeamContext(teamContext)) {
          message.warning('未获取到平台团队列表，暂时无法展示平台范围安全数据')
        }
        this.setState({ teamContext })
        return teamContext
      })
      .catch(() => {
        const emptyContext = { teams: [], strict: true }
        message.warning('团队信息加载失败，已停止展示未匹配的平台团队')
        this.setState({ teamContext: emptyContext })
        return emptyContext
      })
    return this.teamContextPromise
  }

  loadIssues = (extra = {}) => {
    const { baseInfo } = this.props
    const nextState = {
      issuePage: extra.page || this.state.issuePage,
      issuePageSize: extra.pageSize || this.state.issuePageSize,
      teamFilter: extra.teamFilter !== undefined ? extra.teamFilter : this.state.teamFilter,
      severityFilter:
        extra.severityFilter !== undefined ? extra.severityFilter : this.state.severityFilter,
      activeIssueType:
        extra.activeIssueType !== undefined ? extra.activeIssueType : this.state.activeIssueType,
      issueSearch:
        extra.issueSearch !== undefined ? extra.issueSearch : this.state.issueSearch
    }
    this.setState(nextState)
    this.getTeamContext()
      .then(teamContext => fetchSecurityIssues(baseInfo, {
        page: nextState.issuePage,
        page_size: nextState.issuePageSize,
        team: nextState.teamFilter,
        severity: nextState.severityFilter,
        type: nextState.activeIssueType,
        keyword: nextState.issueSearch
      }, { teamContext }))
      .then(issues => this.decorateIssuesWithPlatformComponents(issues))
      .then(issues => this.setState({ issues }))
      .catch(() => message.error('安全问题清单加载失败'))
  }

  runGlobalScan = () => {
    if (this.state.scanLoading || this.state.scanPolling) {
      return
    }
    const scanBaseline = createScanBaseline(this.state.report)
    this.clearScanPollTimer()
    this.setState({
      scanLoading: true,
      scanPolling: false,
      scanBaseline,
      scanSettleState: null,
      scanStartedAt: '',
      scanLastCheckedAt: '',
      scanPollError: false
    })
    this.getTeamContext()
      .then(teamContext => {
        if (isStrictEmptyTeamContext(teamContext)) {
          this.setState({ scanLoading: false, scanPolling: false, scanBaseline: null })
          message.warning('未获取到平台团队列表，无法开始全局扫描')
          return null
        }
        return startGlobalScan(this.props.baseInfo, { teamContext })
      })
      .then(task => {
        if (!task) {
          return
        }
        const scanStartedAt = this.formatTime(new Date())
        this.scanPollDeadline = Date.now() + SCAN_POLL_TIMEOUT_MS
        this.setState(
          {
            scanLoading: false,
            scanPolling: true,
            scanBaseline,
            scanStartedAt,
            scanLastCheckedAt: '',
            scanPollError: false
          },
          () => {
            this.scheduleScanPoll()
          }
        )
        message.success(
          task.status === 'triggered'
            ? '已触发全局扫描，正在生成最新报告'
            : `已提交全局扫描：${task.scan_id}`
        )
      })
      .catch(() => {
        this.setState({ scanLoading: false, scanPolling: false })
        message.error('全局扫描提交失败')
      })
  }

  scheduleScanPoll = (delay = SCAN_POLL_INTERVAL_MS) => {
    this.clearScanPollTimer()
    this.scanPollTimer = window.setTimeout(this.pollScanReport, delay)
  }

  clearScanPollTimer = () => {
    if (this.scanPollTimer) {
      window.clearTimeout(this.scanPollTimer)
      this.scanPollTimer = null
    }
  }

  pollScanReport = () => {
    if (!this.state.scanPolling) {
      return
    }
    fetchPlatformReport(this.props.baseInfo, {
      teamContext: this.state.teamContext,
      refresh: true
    })
      .then(report => {
        if (!this.state.scanPolling) {
          return
        }
        const scanLastCheckedAt = this.formatTime(new Date())
        const scanSettleState = createScanSettleState(this.state.scanSettleState, this.state.scanBaseline, report)
        if (scanSettleState.complete) {
          this.loadDashboard({ report: scanSettleState.report, silent: true })
          this.finishScanPolling()
          message.success('扫描完成，已加载最新报告')
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.setState({ scanLastCheckedAt, scanPollError: false, scanSettleState }, () => {
          this.scheduleScanPoll()
        })
      })
      .catch(() => {
        if (!this.state.scanPolling) {
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.setState(
          {
            scanLastCheckedAt: this.formatTime(new Date()),
            scanPollError: true
          },
          () => {
            this.scheduleScanPoll()
          }
        )
      })
  }

  finishScanPolling = () => {
    this.clearScanPollTimer()
    this.setState({
      scanPolling: false,
      scanBaseline: null,
      scanSettleState: null,
      scanLastCheckedAt: '',
      scanPollError: false
    })
  }

  formatTime = date => {
    const pad = value => String(value).padStart(2, '0')
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  openHistory = () => {
    this.setState({ historyVisible: true, historyLoading: true })
    fetchScanHistory(this.props.baseInfo)
      .then(history => this.setState({ history, historyLoading: false }))
      .catch(() => {
        message.error('历史扫描加载失败')
        this.setState({ historyLoading: false })
      })
  }

  openConfig = () => {
    this.setState({ configVisible: true, configLoading: true })
    fetchSecurityConfig(this.props.baseInfo)
      .then(config => this.setState({ config, configLoading: false }))
      .catch(() => {
        message.error('基础配置加载失败')
        this.setState({ configLoading: false })
      })
  }

  saveConfig = () => {
    const { config } = this.state
    this.setState({ configLoading: true })
    updateSecurityConfig(this.props.baseInfo, config)
      .then(saved => {
        this.setState({ config: saved, configVisible: false })
        fetchPlatformReport(this.props.baseInfo, { teamContext: this.state.teamContext })
          .then(report => {
            this.setState({ report, configLoading: false })
            message.success('基础配置已保存')
          })
          .catch(() => {
            this.setState({ configLoading: false })
            message.warning('基础配置已保存，安全态势刷新失败，请刷新页面查看最新数据')
          })
      })
      .catch(() => {
        this.setState({ configLoading: false })
        message.error('基础配置保存失败')
      })
  }

  exportReport = () => {
    if (this.isExportingReport || this.state.exportLoading) {
      return
    }
    this.isExportingReport = true
    this.setState({ exportLoading: true })
    const resetExportState = () => {
      this.isExportingReport = false
      this.setState({ exportLoading: false })
    }
    exportSecurityReport(this.props.baseInfo, { teamContext: this.state.teamContext })
      .then(response => {
        const blob = new Blob([response.data], { type: 'text/markdown;charset=utf-8' })
        const url = window.URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `rainbond-security-report-${Date.now()}.md`
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        window.URL.revokeObjectURL(url)
      })
      .catch(() => message.error('导出报告失败'))
      .then(resetExportState, resetExportState)
  }

  renderSeverityInline = summary => {
    const visibleKeys = severityKeys.filter(key => summary && summary[key] > 0)
    if (visibleKeys.length === 0) {
      return <span className={styles.emptySeverity}>无风险</span>
    }
    return (
      <div className={styles.severityInline}>
        {visibleKeys.map(key => (
          <span className={severityMeta[key].className} key={key}>
            {severityMeta[key].label} {summary ? summary[key] : 0}
          </span>
        ))}
      </div>
    )
  }

  renderDomainIcon = key => {
    const Icon = domainIconMap[key] || SafetyCertificateOutlined
    return <Icon />
  }

  renderScanProgress() {
    const { scanPolling, scanStartedAt, scanLastCheckedAt, scanPollError } = this.state
    if (!scanPolling) return null
    return (
      <section className={styles.scanProgress}>
        <div className={styles.scanProgressIcon}>
          <SyncOutlined spin />
        </div>
        <div className={styles.scanProgressBody}>
          <strong>扫描进行中</strong>
          <span>正在生成最新安全报告，完成后页面会自动刷新。</span>
        </div>
        <div className={styles.scanProgressMeta}>
          <span>开始时间：{scanStartedAt || '-'}</span>
          <span>
            {scanPollError
              ? '最近一次检查失败，稍后自动重试'
              : `最近检查：${scanLastCheckedAt || '-'}`}
          </span>
        </div>
      </section>
    )
  }

  renderOverview() {
    const { report } = this.state
    if (!report) return null
    const posture = getEnvironmentPosture(report.summary)
    const highPrioritySummary = getHighPrioritySummary(report.summary)
    return (
      <section className={styles.hero}>
        <div className={styles.heroTop}>
          <div className={styles.shieldPanel}>
            <div className={styles.shieldHalo}>
              <SafetyCertificateOutlined />
            </div>
          </div>
          <div className={`${styles.posturePanel} ${styles[posture.tone] || ''}`}>
            <div className={styles.postureLabel}>
              <span>环境安全状态</span>
              <Tag className={`${styles.postureTag} ${styles[posture.tone] || ''}`}>{posture.tag}</Tag>
            </div>
            <div className={styles.postureStatus}>
              <strong>{posture.label}</strong>
            </div>
            <p>{posture.description}</p>
            <div className={styles.postureSummary}>
              <span>基于镜像、运行、网络与访问配置风险综合判断</span>
            </div>
          </div>
          <div className={styles.heroStats}>
            <div className={`${styles.heroStat} ${styles.criticalStat}`}>
              <strong>{formatNumber(highPrioritySummary.critical)}</strong>
              <span>严重问题</span>
            </div>
            <div className={`${styles.heroStat} ${styles.highStat}`}>
              <strong>{formatNumber(highPrioritySummary.high)}</strong>
              <span>高危问题</span>
            </div>
            <div className={`${styles.heroStat} ${styles.teamStat}`}>
              <strong>{formatNumber(report.affected_teams)}</strong>
              <span>影响团队</span>
            </div>
          </div>
        </div>
        <div className={styles.domainGrid}>
          {report.domains.map(domain => {
            const metrics = getDomainMetrics(domain)
            return (
              <div className={`${styles.domainCard} ${styles[domain.color] || ''}`} key={domain.key}>
                <div className={styles.domainHeader}>
                  <span className={styles.domainIcon}>{this.renderDomainIcon(domain.key)}</span>
                  <div>
                    <h3>{domain.title}</h3>
                    <Tooltip title={domain.description} placement="topLeft">
                      <p>{domain.description}</p>
                    </Tooltip>
                  </div>
                  <Tag className={styles.domainTag}>{domain.status}</Tag>
                </div>
                <div className={styles.domainMetrics}>
                  {metrics.map((metric, index) => (
                    <div className={metric.emphasis ? styles.domainMetricEmphasis : ''} key={`${domain.key}-${index}`}>
                      <strong>{metric.value}</strong>
                      <span>{metric.label}</span>
                    </div>
                  ))}
                </div>
                <Tooltip title={domain.footer} placement="topLeft">
                  <footer>{domain.footer}</footer>
                </Tooltip>
              </div>
            )
          })}
        </div>
        <div className={styles.scanTrust}>
          <Tag color="success">{report.scan_trust.status}</Tag>
          <span>最近扫描：{report.scan_trust.last_finished_at}</span>
          <span>扫描耗时：{report.scan_trust.duration}</span>
          <span>数据来源：{report.scan_trust.source}</span>
          <em>{report.scan_trust.sync_text}</em>
        </div>
      </section>
    )
  }

  renderTeamSummary() {
    const columns = [
      { title: '排名', dataIndex: 'rank', width: 86 },
      {
        title: '团队',
        dataIndex: 'team_display_name',
        width: 180,
        render: (value, row) => {
          const teamName = this.getRouteTeamName(row)
          const displayName = value || row.team_display_name || row.team_name || '-'
          if (!teamName) {
            return displayName
          }
          return (
            <a
              className={styles.teamLink}
              href={this.getTeamRoute(row)}
              title={`进入 ${displayName}`}
              onClick={event => this.openTeam(event, row)}
            >
              {displayName}
            </a>
          )
        }
      },
      {
        title: '问题总数',
        dataIndex: 'total',
        width: 120,
        render: value => <span className={styles.totalCount}>{value}</span>
      },
      {
        title: '影响资源',
        key: 'covered',
        width: 180,
        render: (_, row) => `${row.covered_images} 镜像 / ${row.covered_services} 资源`
      },
      {
        title: '级别分布',
        dataIndex: 'summary',
        width: 520,
        render: summary => this.renderSeverityInline(summary)
      }
    ]
    return (
      <section className={`${styles.section} ${styles.teamSummarySection}`}>
        <h2>团队安全汇总</h2>
        <Table
          className={styles.teamSummaryTable}
          rowKey="team_name"
          columns={columns}
          dataSource={this.state.teamSummary.items}
          pagination={false}
          scroll={{ x: 1086 }}
        />
      </section>
    )
  }

  getIssueResourceCount = issue => {
    if (issue.resource_count) return issue.resource_count
    if (issue.resources && issue.resources.length) return issue.resources.length
    if (issue.resource_name || issue.component) return 1
    return 0
  }

  renderIssueTeam = issue => {
    if (issue.team_count > 1) {
      return <Tag className={styles.multiTeamTag}>{issue.team_display_name || issue.team_name || `多团队（${issue.team_count}）`}</Tag>
    }
    return issue.team_display_name || issue.team_name || '-'
  }

  getIssueType = issue => {
    if (issue.issue_type) return issue.issue_type
    if (runtimeCategories.indexOf(issue.package_name) >= 0) return 'runtime'
    return 'image'
  }

  renderIssueTypeTag = issue => {
    const type = this.getIssueType(issue)
    const meta = issueTypeMeta[type] || issueTypeMeta.image
    return <Tag className={meta.className}>{meta.label}</Tag>
  }

  renderIssueText = value => {
    const text = value || '-'
    return (
      <Tooltip title={text} placement="topLeft">
        <div className={styles.issueTextCell}>{text}</div>
      </Tooltip>
    )
  }

  renderIssueSeverityTag = severity => (
    <Tag className={severityMeta[severity]?.className}>
      {severityMeta[severity]?.label || severity || '-'}
    </Tag>
  )

  renderIssueDetailItem = (label, value) => (
    <div className={styles.issueDetailItem}>
      <span>{label}</span>
      <strong>{value || '-'}</strong>
    </div>
  )

  showIssueDetail = (issue, resource) => {
    this.setState({ selectedIssueDetail: { issue, resource } })
  }

  closeIssueDetail = () => {
    this.setState({ selectedIssueDetail: null })
  }

  renderIssueDetailModal = () => {
    const { selectedIssueDetail } = this.state
    if (!selectedIssueDetail) {
      return null
    }
    const issue = selectedIssueDetail.issue || {}
    const resource = selectedIssueDetail.resource || {}
    const issueType = this.getIssueType(issue)
    const componentRoute = this.getComponentRoute(resource)
    const resourceObject = getResourceObject(resource, issue, { hasComponentRoute: !!componentRoute })
    const resourceType = getResourceTypeLabel(resource, { hasComponentRoute: !!componentRoute })
    const resourceName = resourceObject.name || resource.resource_name || issue.resource_name || issue.component
    const fixedVersion = issue.fixed_version || (issueType === 'image' ? '暂无明确修复版本' : '按建议调整配置')
    const packageLabel = issueType === 'runtime' ? '问题类型' : '影响包'
    const imageLabel = issueType === 'runtime' ? '问题对象' : '影响镜像'
    const suggestion = issue.suggestion || issue.fix_suggestion ||
      (issueType === 'image'
        ? `升级 ${issue.package_name || '相关依赖'} 到可用修复版本，并重新构建镜像`
        : '按检查项建议调整 Kubernetes 配置、权限或资源限制')
    return (
      <Modal
        title={issue.cve || issue.title || '问题详情'}
        open
        footer={null}
        width={760}
        onCancel={this.closeIssueDetail}
      >
        <div className={styles.issueDetailBody}>
          <div className={styles.issueDetailHeader}>
            <div>
              <strong>{issue.title || issue.cve || '-'}</strong>
              <span>{issue.description || '暂无问题描述'}</span>
            </div>
            {this.renderIssueSeverityTag(issue.severity)}
          </div>
          <div className={styles.issueDetailGrid}>
            {this.renderIssueDetailItem('团队', resource.team_display_name || resource.team_name || issue.team_display_name || issue.team_name)}
            {this.renderIssueDetailItem('资源类型', resourceType)}
            {this.renderIssueDetailItem('资源对象', componentRoute && resourceName ? (
              <a className={styles.componentLink} href={componentRoute}>{resourceName}</a>
            ) : resourceName)}
            {this.renderIssueDetailItem(packageLabel, issue.package_name)}
            {this.renderIssueDetailItem('当前版本', issue.installed_version || '暂无版本信息')}
            {this.renderIssueDetailItem('修复版本', fixedVersion)}
          </div>
          <div className={styles.issueDetailSection}>
            <strong>修复建议</strong>
            <div className={styles.issueSuggestionText}>{suggestion}</div>
          </div>
          <div className={styles.issueDetailSection}>
            <strong>影响范围</strong>
            <div className={styles.issueImpactList}>
              <div className={styles.issueImpactItem}>
                <div>
                  <span>{resourceType || '-'}</span>
                  <strong>{resourceName || '-'}</strong>
                  {resourceObject.alias && <em>{resourceObject.alias}</em>}
                </div>
                <div>
                  <span>{imageLabel}</span>
                  <strong>{resource.image || issue.image || issue.package_name || '-'}</strong>
                </div>
              </div>
            </div>
          </div>
          {issue.primary_url && (
            <div className={styles.issueDetailSection}>
              <strong>参考链接</strong>
              <a href={issue.primary_url} target="_blank" rel="noreferrer">
                {issue.primary_url}
              </a>
            </div>
          )}
        </div>
      </Modal>
    )
  }

  renderIssueResources = issue => {
    const issueType = this.getIssueType(issue)
    const resources = issue.resources && issue.resources.length
      ? issue.resources
      : [
          {
            team_name: issue.team_name,
            team_display_name: issue.team_display_name,
            region_name: issue.region_name,
            resource_name: issue.resource_name || issue.component,
            resource_kind: issue.resource_kind,
            component: issue.component,
            component_display_name: issue.component_display_name,
            image: issue.image,
            app_id: issue.app_id,
            group_id: issue.group_id,
            service_id: issue.service_id,
            count: issue.count
          }
        ].filter(item => item.resource_name)
    const issueColumnTitle = issueType === 'runtime' ? '问题类型' : '镜像'
    const columns = [
      {
        title: '团队',
        dataIndex: 'team_display_name',
        width: 160,
        render: (value, row) => value || row.team_name || '-'
      },
      {
        title: '资源类型',
        dataIndex: 'resource_kind',
        width: 140,
        render: (_, row) => {
          const componentRoute = this.getComponentRoute(row)
          const typeLabel = getResourceTypeLabel(row, { hasComponentRoute: !!componentRoute })
          const className = componentRoute
            ? `${styles.resourceTypeTag} ${styles.rainbondResourceTag}`
            : `${styles.resourceTypeTag} ${styles.k8sResourceTag}`
          return <Tag className={className}>{typeLabel || '-'}</Tag>
        }
      },
      {
        title: '资源对象',
        dataIndex: 'resource_name',
        width: 260,
        render: (_, row) => {
          const componentRoute = this.getComponentRoute(row)
          const resourceObject = getResourceObject(row, issue, { hasComponentRoute: !!componentRoute })
          return (
            <div className={styles.resourceNameCell}>
              {resourceObject.linkable && componentRoute ? (
                <a className={styles.componentLink} href={componentRoute}>
                  {resourceObject.name}
                </a>
              ) : resourceObject.name ? (
                <strong>{resourceObject.name}</strong>
              ) : (
                <span className={styles.emptyResourceMeta}>未识别资源</span>
              )}
              {resourceObject.alias && <span>{resourceObject.alias}</span>}
              {!resourceObject.alias && row.service_id && <span>{row.service_id}</span>}
            </div>
          )
        }
      },
      {
        title: issueColumnTitle,
        dataIndex: 'image',
        render: value => (issueType === 'runtime' ? issue.package_name || '-' : value || '-')
      },
      {
        title: '操作',
        width: 90,
        render: (_, row) => (
          <Button size="small" onClick={() => this.showIssueDetail(issue, row)}>
            详情
          </Button>
        )
      }
    ]
    return (
      <div className={styles.resourceDetails}>
        <div className={styles.resourceDetailsTitle}>
          <strong>影响资源明细</strong>
          <span>逐条列出该问题命中的团队、资源类型和资源对象</span>
        </div>
        <Table
          className={styles.resourceDetailsTable}
          size="middle"
          tableLayout="fixed"
          rowKey={(row, index) => `${row.team_name || ''}-${row.resource_name || ''}-${row.service_id || ''}-${index}`}
          columns={columns}
          dataSource={resources}
          pagination={false}
        />
      </div>
    )
  }

  handleIssueTypeChange = activeIssueType => {
    this.loadIssues({ activeIssueType, page: 1 })
  }

  renderIssues() {
    const {
      report,
      teamSummary,
      issues,
      teamFilter,
      severityFilter,
      activeIssueType,
      issueSearch,
      issuePage,
      issuePageSize
    } = this.state
    const activeMeta = issueTypeMeta[activeIssueType] || issueTypeMeta.image
    const issueTypeRiskSummary = {
      image: getHighPrioritySummary(report && report.image_summary),
      runtime: getHighPrioritySummary(report && report.runtime_summary)
    }
    const columns = [
      {
        title: '问题',
        dataIndex: 'cve',
        width: 300,
        render: (value, row) => (
          <div className={styles.issueProblemCell}>
            <strong>{value}</strong>
            <Tooltip title={row.package_name || '-'} placement="topLeft">
              <p>{row.package_name || '-'}</p>
            </Tooltip>
            {this.renderIssueTypeTag(row)}
          </div>
        )
      },
      {
        title: '风险等级',
        dataIndex: 'severity',
        width: 96,
        align: 'center',
        render: value => <Tag className={severityMeta[value]?.className}>{severityMeta[value]?.label || value}</Tag>
      },
      {
        title: (
          <Tooltip title="去重后的受影响资源数量">
            <span>影响资源</span>
          </Tooltip>
        ),
        key: 'resource_count',
        width: 78,
        align: 'center',
        render: (_, row) => this.getIssueResourceCount(row)
      },
      {
        title: '问题原因',
        dataIndex: 'description',
        render: (_, row) => this.renderIssueText(row.title || row.description)
      },
      {
        title: '建议',
        dataIndex: 'suggestion',
        render: (value, row) => this.renderIssueText(value || row.fix_suggestion)
      }
    ]
    const tabItems = issueTypeKeys.map(key => {
      const riskSummary = issueTypeRiskSummary[key] || {}
      const highPriorityCount = riskSummary.total || 0
      return {
        key,
        label: (
          <span className={styles.issueTabLabel}>
            <span className={styles.issueTabTitleWrap}>
              <span className={styles.issueTabTitle}>{issueTypeMeta[key].label}</span>
              {highPriorityCount > 0 && (
                <span
                  className={styles.issueTabRiskBadge}
                  title={`${issueTypeMeta[key].label}：严重 ${formatNumber(riskSummary.critical)} 个，高危 ${formatNumber(riskSummary.high)} 个`}
                >
                  <strong>{formatNumber(highPriorityCount)}</strong>
                </span>
              )}
            </span>
          </span>
        )
      }
    })
    return (
      <section className={`${styles.section} ${styles.issueSection}`}>
        <div className={styles.sectionHeader}>
          <h2>安全问题清单</h2>
          <span>{activeMeta.label}：{issues.total} 条问题</span>
        </div>
        <Tabs
          className={styles.issueTabs}
          activeKey={activeIssueType}
          items={tabItems}
          onChange={this.handleIssueTypeChange}
        />
        <div className={styles.issueActionBar}>
          <strong>{activeMeta.label}</strong>
          <span>{activeMeta.action}</span>
        </div>
        <div className={styles.issueFilters}>
          <Select
            allowClear
            placeholder="团队筛选"
            value={teamFilter}
            style={{ width: 180 }}
            onChange={value => this.loadIssues({ teamFilter: value, page: 1 })}
          >
            {teamSummary.items.map(item => (
              <Select.Option value={item.team_name} key={item.team_name}>
                {item.team_display_name || item.team_name}
              </Select.Option>
            ))}
          </Select>
          <Select
            allowClear
            placeholder="等级筛选"
            value={severityFilter}
            style={{ width: 150 }}
            onChange={value => this.loadIssues({ severityFilter: value, page: 1 })}
          >
            {severityKeys.map(key => (
              <Select.Option value={key} key={key}>
                {severityMeta[key].label}
              </Select.Option>
            ))}
          </Select>
          <Input.Search
            allowClear
            placeholder="搜索问题"
            value={issueSearch}
            onChange={event => this.setState({ issueSearch: event.target.value })}
            onSearch={value => this.loadIssues({ issueSearch: value, page: 1 })}
            style={{ width: 260 }}
          />
        </div>
        <Table
          className={styles.issueTable}
          rowKey="id"
          tableLayout="fixed"
          columns={columns}
          dataSource={issues.items}
          expandable={{
            columnWidth: 48,
            expandedRowRender: row => this.renderIssueResources(row),
            rowExpandable: row => this.getIssueResourceCount(row) > 0
          }}
          pagination={{
            current: issuePage,
            pageSize: issuePageSize,
            total: issues.total,
            onChange: (page, pageSize) => this.loadIssues({ page, pageSize })
          }}
        />
      </section>
    )
  }

  renderHistoryDrawer() {
    const columns = [
      { title: '扫描时间', dataIndex: 'finished_at' },
      {
        title: '环境状态',
        dataIndex: 'summary',
        width: 120,
        render: summary => {
          const posture = getEnvironmentPosture(summary)
          return <Tag className={`${styles.historyPostureTag} ${styles[posture.tone] || ''}`}>{posture.label}</Tag>
        }
      },
      {
        title: '问题分布',
        dataIndex: 'summary',
        render: summary => this.renderSeverityInline(summary)
      },
      { title: '状态', dataIndex: 'status', width: 100 }
    ]
    return (
      <Drawer
        title="历史扫描"
        width={760}
        open={this.state.historyVisible}
        onClose={() => this.setState({ historyVisible: false })}
      >
        <Spin spinning={this.state.historyLoading}>
          <Table
            rowKey="scan_id"
            columns={columns}
            dataSource={this.state.history.items}
            pagination={false}
          />
        </Spin>
      </Drawer>
    )
  }

  renderConfigDrawer() {
    const { config } = this.state
    return (
      <Drawer
        title="基础配置"
        width={480}
        open={this.state.configVisible}
        onClose={() => this.setState({ configVisible: false })}
        extra={
          <Space>
            <Button onClick={() => this.setState({ configVisible: false })}>取消</Button>
            <Button type="primary" loading={this.state.configLoading} onClick={this.saveConfig}>
              保存配置
            </Button>
          </Space>
        }
      >
        <Spin spinning={this.state.configLoading && !config}>
          {config && (
            <div className={styles.configDrawer}>
              {configGroups.map(group => (
                <section className={styles.configGroup} key={group.title}>
                  <div className={styles.configGroupHeader}>
                    <h3>{group.title}</h3>
                    <p>{group.description}</p>
                  </div>
                  {group.items.map(([key, label]) => (
                    <div className={styles.configItem} key={key}>
                      <span>{label}</span>
                      <Switch
                        checked={!!config[key]}
                        onChange={checked =>
                          this.setState({
                            config: { ...config, [key]: checked }
                          })
                        }
                      />
                    </div>
                  ))}
                </section>
              ))}
            </div>
          )}
        </Spin>
      </Drawer>
    )
  }

  render() {
    return (
      <div className={styles.securityCenter}>
        <header className={styles.pageHeader}>
          <div>
            <h1>
              <SafetyCertificateOutlined />
              安全中心
            </h1>
            <p>展示全局安全态势、团队风险统计和安全问题清单。</p>
          </div>
          <Space>
            <Button
              type="primary"
              icon={<ReloadOutlined />}
              loading={this.state.scanLoading || this.state.scanPolling}
              disabled={this.state.scanLoading || this.state.scanPolling}
              onClick={this.runGlobalScan}
            >
              {this.state.scanPolling ? '扫描中' : '全局扫描'}
            </Button>
            <Button icon={<HistoryOutlined />} onClick={this.openHistory}>
              历史扫描
            </Button>
            <Button
              icon={<DownloadOutlined />}
              loading={this.state.exportLoading}
              disabled={this.state.exportLoading}
              onClick={this.exportReport}
            >
              {this.state.exportLoading ? '导出中' : '导出报告'}
            </Button>
            <Button icon={<SettingOutlined />} onClick={this.openConfig}>
              基础配置
            </Button>
          </Space>
        </header>
        {this.renderScanProgress()}
        <Spin spinning={this.state.loading}>
          {this.renderOverview()}
          {this.renderTeamSummary()}
          {this.renderIssues()}
        </Spin>
        {this.renderIssueDetailModal()}
        {this.renderHistoryDrawer()}
        {this.renderConfigDrawer()}
      </div>
    )
  }
}
