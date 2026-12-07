import React, { Component } from 'react'
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  Form,
  InputNumber,
  Modal,
  Select,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  message
} from 'antd'
import {
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined
} from '@ant-design/icons'
import {
  createComponentK8sAttribute,
  deleteComponentK8sAttribute,
  fetchAvailableDependencySources,
  fetchAvailableDependencyTargets,
  fetchComponentDependencies,
  fetchComponentK8sAttributes,
  fetchComponentNetworkPolicy,
  fetchComponentPorts,
  fetchComponentReport,
  fetchComponentReverseDependencies,
  startComponentScan,
  updateComponentK8sAttribute,
  updateComponentNetworkPolicy
} from '../../api'
import scanPolling from '../platform/scanPolling'
import styles from './index.less'
import {
  cloneRuntimeSecurityConfig,
  parseRuntimeSecurityAttributes,
  buildRuntimeSecurityAttributes,
  isRecordAlreadyExistsError
} from './runtimeSecurityConfig'
import {
  buildAddRuleOptions as buildNetworkPolicyAddRuleOptions,
  buildAutomaticRules as buildAutomaticDependencyRules,
  buildComponentLabelMap as buildDependencyComponentLabelMap,
  buildComponentRouteMap as buildDependencyComponentRouteMap,
  buildNetworkDependencySnapshot,
  getBeanPorts as getDependencyBeanPorts,
  getComponentDisplayName as getDependencyComponentDisplayName,
  getComponentPeer as getDependencyComponentPeer,
  normalizePortList as normalizeNetworkPolicyPortList
} from './networkPolicyDependencies'
import { buildReportPagination } from './reportPagination'
import {
  formatRiskCount,
  getInactiveTabRiskCount
} from './reportTabBadges'
import {
  buildComponentViewRoute,
  getRuntimeIssueFixTarget
} from './runtimeIssueActions'
import {
  buildComponentQuery,
  getComponentReportQueryKey,
  isComponentReportQueryReady
} from './componentQuery'
import {
  collectImageMismatches,
  countIssueHits,
  describeIssueCounts
} from './imageVerification'

const {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport
} = scanPolling

const severityMeta = {
  critical: { label: '严重', color: 'red', weight: 4 },
  high: { label: '高危', color: 'volcano', weight: 3 },
  medium: { label: '中危', color: 'orange', weight: 2 },
  low: { label: '低危', color: 'blue', weight: 1 },
  safe: { label: '安全', color: 'green', weight: 0 }
}

const automaticRuleOrigin = '依赖自动生成'
const manualRuleOrigin = '手动新增'
const defaultNetworkPolicyPort = ''
const capabilityOptions = [
  'ALL',
  'NET_BIND_SERVICE',
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'SETGID',
  'SETUID',
  'SYS_ADMIN',
  'SYS_TIME'
]
const addCapabilityOptions = capabilityOptions.filter(item => item !== 'ALL')

const getRouteSearchParams = () => {
  if (typeof window === 'undefined' || !window.location) {
    return new URLSearchParams('')
  }
  const hash = window.location.hash || ''
  const hashQuery = hash.indexOf('?') >= 0 ? hash.split('?').slice(1).join('?') : ''
  const locationQuery = window.location.search ? window.location.search.replace(/^\?/, '') : ''
  return new URLSearchParams([locationQuery, hashQuery].filter(Boolean).join('&'))
}

const getPathValue = key => {
  if (typeof window === 'undefined' || !window.location) {
    return ''
  }
  const parts = (window.location.pathname || '').split('/').filter(Boolean)
  const index = parts.indexOf(key)
  return index >= 0 ? parts[index + 1] || '' : ''
}

const firstQueryValue = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = source[index]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim()
    }
  }
  return ''
}

const topSeverity = (summary = {}) => {
  if (summary.critical > 0) return 'critical'
  if (summary.high > 0) return 'high'
  if (summary.medium > 0) return 'medium'
  if (summary.low > 0) return 'low'
  return 'safe'
}

const summarizeIssues = (items = []) => {
  return items.reduce(
    (summary, item) => {
      const count = item.count || 1
      if (summary[item.severity] !== undefined) {
        summary[item.severity] += count
      }
      summary.total += count
      return summary
    },
    { total: 0, critical: 0, high: 0, medium: 0, low: 0 }
  )
}

export default class ComponentSecurityReport extends Component {
  configSectionRef = React.createRef()

  reportQueryKey = ''

  reportRequestID = 0

  state = {
    loading: true,
    networkPolicyLoading: false,
    networkPolicySaving: false,
    report: null,
    activeKeys: ['network'],
    reportTab: 'image',
    networkMode: 'open',
    inboundRules: [],
    outboundRules: [],
    dependencyInboundRules: [],
    dependencyOutboundRules: [],
    currentPortOptions: [],
    componentLabels: {},
    componentRoutes: {},
    addRuleDirection: '',
    addRulePeer: '',
    addRulePeerInfo: null,
    addRulePort: defaultNetworkPolicyPort,
    addRulePortOptions: [],
    addRuleOptions: [],
    addRuleOptionsLoading: false,
    runtimeSecurityLoading: false,
    runtimeSecuritySaving: false,
    runtimeSecurityConfig: cloneRuntimeSecurityConfig(),
    runtimeSecurityContextExists: false,
    runtimePodSecurityContextExists: false,
    runtimeLegacyPrivilegedExists: false,
    scanLoading: false,
    scanPolling: false,
    scanBaseline: null,
    selectedIssue: null
  }

  componentDidMount() {
    this.loadReportWhenReady()
  }

  componentDidUpdate() {
    this.loadReportWhenReady()
  }

  componentWillUnmount() {
    this.reportRequestID += 1
    this.clearScanPollTimer()
  }

  getQuery = () => {
    const { baseInfo = {} } = this.props
    const searchParams = getRouteSearchParams()
    return buildComponentQuery({
      baseInfo,
      route: {
        team_name: firstQueryValue([
          searchParams.get('team_name'),
          searchParams.get('tenant_name'),
          getPathValue('team')
        ]),
        region_name: firstQueryValue([
          searchParams.get('region_name'),
          searchParams.get('regionName'),
          getPathValue('region')
        ]),
        component_id: firstQueryValue([
          searchParams.get('componentID'),
          searchParams.get('component_id'),
          searchParams.get('service_alias'),
          searchParams.get('app_alias'),
          searchParams.get('serviceAlias')
        ])
      }
    })
  }

  loadReportWhenReady = () => {
    const query = this.getQuery()
    if (!isComponentReportQueryReady(query)) {
      return Promise.resolve(null)
    }
    const queryKey = getComponentReportQueryKey(query)
    if (queryKey === this.reportQueryKey) {
      return Promise.resolve(this.state.report)
    }
    this.reportQueryKey = queryKey
    return this.loadReport(query)
  }

  loadReport = (query = this.getQuery()) => {
    const requestID = this.reportRequestID + 1
    this.reportRequestID = requestID
    this.setState({ loading: true, report: null })
    return Promise.all([
      fetchComponentReport(this.props.baseInfo, query),
      this.loadNetworkPolicy(false, query).catch(() => null),
      this.loadRuntimeSecurityConfig(false, query).catch(() => null)
    ])
      .then(([report]) => {
        if (requestID !== this.reportRequestID) {
          return report
        }
        this.setState({ report, loading: false })
        return report
      })
      .catch(() => {
        if (requestID !== this.reportRequestID) {
          return null
        }
        message.error('组件安全报告加载失败')
        this.setState({ loading: false })
        return null
      })
  }

  loadNetworkPolicy = (showLoading = true, query = this.getQuery()) => {
    if (showLoading) {
      this.setState({ networkPolicyLoading: true })
    }
    return Promise.all([
      fetchComponentNetworkPolicy(this.props.baseInfo, query),
      this.loadNetworkDependencies(false, query)
    ])
      .then(([policy, dependencySnapshot]) => {
        this.applyNetworkPolicy(policy, dependencySnapshot)
        const finishLoad = nextPolicy => {
          if (showLoading) {
            this.setState({ networkPolicyLoading: false })
          }
          return nextPolicy
        }
        if (
          dependencySnapshot.loaded &&
          policy &&
          policy.enabled &&
          this.hasDependencyPolicyDrift(policy, dependencySnapshot)
        ) {
          return this.syncDependencyNetworkPolicy(policy, dependencySnapshot)
            .then(finishLoad)
            .catch(() => {
              message.warning('依赖网络策略自动同步失败，可稍后重试')
              return finishLoad(policy)
            })
        }
        return finishLoad(policy)
      })
      .catch(error => {
        if (showLoading) {
          message.error('网络策略加载失败')
          this.setState({ networkPolicyLoading: false })
        }
        throw error
      })
  }

  emptyDependencySnapshot = () => ({
    loaded: false,
    inboundRules: [],
    outboundRules: [],
    currentPortOptions: [],
    componentLabels: {},
    componentRoutes: {}
  })

  loadNetworkDependencies = (required = false, query = this.getQuery()) => {
    return Promise.all([
      fetchComponentDependencies(this.props.baseInfo, query),
      fetchComponentReverseDependencies(this.props.baseInfo, query),
      fetchComponentPorts(this.props.baseInfo, query).catch(() => null)
    ])
      .then(([dependencies, reverseDependencies, portsResponse]) => {
        const snapshot = this.buildDependencySnapshot(dependencies, reverseDependencies, portsResponse)
        this.setState(prev => ({
          dependencyInboundRules: snapshot.inboundRules,
          dependencyOutboundRules: snapshot.outboundRules,
          currentPortOptions: snapshot.currentPortOptions,
          componentLabels: {
            ...prev.componentLabels,
            ...snapshot.componentLabels
          },
          componentRoutes: {
            ...prev.componentRoutes,
            ...snapshot.componentRoutes
          }
        }))
        return snapshot
      })
      .catch(error => {
        if (required) {
          throw error
        }
        return this.emptyDependencySnapshot()
      })
  }

  buildDependencySnapshot = (dependencies = {}, reverseDependencies = {}, portsResponse = {}) =>
    buildNetworkDependencySnapshot(dependencies, reverseDependencies, portsResponse)

  getBeanPorts = response => getDependencyBeanPorts(response)

  normalizePortList = ports => normalizeNetworkPolicyPortList(ports)

  getComponentPeer = item => getDependencyComponentPeer(item)

  getComponentDisplayName = item => getDependencyComponentDisplayName(item)

  buildComponentLabelMap = items => buildDependencyComponentLabelMap(items)

  buildComponentRouteMap = items => buildDependencyComponentRouteMap(items)

  buildAutomaticRules = (items, direction, fixedPorts) =>
    buildAutomaticDependencyRules(items, direction, fixedPorts)

  applyNetworkPolicy = (policy, dependencySnapshot) => {
    const enabled = policy && policy.enabled
    const componentLabels = dependencySnapshot
      ? {
        ...this.state.componentLabels,
        ...dependencySnapshot.componentLabels
      }
      : this.state.componentLabels
    const componentRoutes = dependencySnapshot
      ? {
        ...this.state.componentRoutes,
        ...dependencySnapshot.componentRoutes
      }
      : this.state.componentRoutes
    const dependencyInboundRules = dependencySnapshot
      ? dependencySnapshot.inboundRules
      : this.state.dependencyInboundRules
    const dependencyOutboundRules = dependencySnapshot
      ? dependencySnapshot.outboundRules
      : this.state.dependencyOutboundRules
    const inboundRules = this.normalizeNetworkRules(policy && policy.inbound_rules, 'in', componentLabels, componentRoutes)
    const outboundRules = this.normalizeNetworkRules(policy && policy.outbound_rules, 'out', componentLabels, componentRoutes)
    this.setState({
      componentLabels,
      componentRoutes,
      networkMode: enabled ? 'strict' : 'open',
      inboundRules: enabled ? this.mergeDependencyRules(inboundRules, dependencyInboundRules, 'in') : [],
      outboundRules: enabled ? this.mergeDependencyRules(outboundRules, dependencyOutboundRules, 'out') : []
    })
  }

  normalizeNetworkRules = (
    rules = [],
    direction,
    componentLabels = this.state.componentLabels,
    componentRoutes = this.state.componentRoutes
  ) => {
    return (Array.isArray(rules) ? rules : []).map((rule, index) => ({
      key: rule.id || this.getRuleIdentity(direction, rule.peer, rule.port) || `${direction}-${index}`,
      peer: rule.peer,
      port: String(rule.port || ''),
      origin: rule.origin || manualRuleOrigin,
      removable: rule.removable !== false,
      displayName: rule.display_name || rule.displayName || componentLabels[rule.peer] || '',
      routeInfo: rule.route_info || rule.routeInfo || componentRoutes[rule.peer] || null
    }))
  }

  getRuleIdentity = (direction, peer, port) => {
    if (!peer || !port) {
      return ''
    }
    return `${direction}-${peer}-${Number(port)}`
  }

  mergeDependencyRules = (rules, dependencyRules, direction) => {
    const nextRules = []
    const seen = new Set()
    const automaticRules = Array.isArray(dependencyRules) ? dependencyRules : []
    const sourceRules = Array.isArray(rules) ? rules : []
    automaticRules.forEach(rule => {
      const identity = this.getRuleIdentity(direction, rule.peer, rule.port)
      if (!identity || seen.has(identity)) {
        return
      }
      nextRules.push({
        ...rule,
        origin: automaticRuleOrigin,
        removable: false
      })
      seen.add(identity)
    })
    sourceRules.forEach(rule => {
      const identity = this.getRuleIdentity(direction, rule.peer, rule.port)
      if (!identity || seen.has(identity)) {
        return
      }
      if (rule.origin === automaticRuleOrigin && rule.removable === false) {
        return
      }
      nextRules.push({
        ...rule,
        origin: rule.origin || manualRuleOrigin,
        removable: true
      })
      seen.add(identity)
    })
    return nextRules
  }

  getEffectiveRules = (direction, dependencySnapshot, rulesOverride) => {
    const rules = rulesOverride || (direction === 'in' ? this.state.inboundRules : this.state.outboundRules)
    const dependencyRules = dependencySnapshot
      ? (direction === 'in' ? dependencySnapshot.inboundRules : dependencySnapshot.outboundRules)
      : (direction === 'in' ? this.state.dependencyInboundRules : this.state.dependencyOutboundRules)
    return this.mergeDependencyRules(rules, dependencyRules, direction)
  }

  toNetworkPolicyPayloadRules = rules => (Array.isArray(rules) ? rules : []).map(item => ({
    id: item.key,
    peer: item.peer,
    port: Number(item.port),
    origin: item.origin || manualRuleOrigin,
    removable: item.removable !== false
  }))

  buildNetworkPolicyPayload = (overrides = {}, options = {}) => ({
    enabled: this.state.networkMode === 'strict',
    inbound_rules: this.toNetworkPolicyPayloadRules(
      this.getEffectiveRules('in', options.dependencySnapshot, options.inboundRules)
    ),
    outbound_rules: this.toNetworkPolicyPayloadRules(
      this.getEffectiveRules('out', options.dependencySnapshot, options.outboundRules)
    ),
    ...overrides
  })

  hasDependencyPolicyDrift = (policy, dependencySnapshot) => {
    const componentLabels = {
      ...this.state.componentLabels,
      ...dependencySnapshot.componentLabels
    }
    const componentRoutes = {
      ...this.state.componentRoutes,
      ...dependencySnapshot.componentRoutes
    }
    const inboundRules = this.normalizeNetworkRules(policy && policy.inbound_rules, 'in', componentLabels, componentRoutes)
    const outboundRules = this.normalizeNetworkRules(policy && policy.outbound_rules, 'out', componentLabels, componentRoutes)
    const desiredInboundRules = this.mergeDependencyRules(inboundRules, dependencySnapshot.inboundRules, 'in')
    const desiredOutboundRules = this.mergeDependencyRules(outboundRules, dependencySnapshot.outboundRules, 'out')
    return this.serializeRuleSet(inboundRules) !== this.serializeRuleSet(desiredInboundRules) ||
      this.serializeRuleSet(outboundRules) !== this.serializeRuleSet(desiredOutboundRules)
  }

  serializeRuleSet = rules => this.toNetworkPolicyPayloadRules(rules)
    .map(item => `${item.peer}:${item.port}:${item.origin}:${item.removable}`)
    .sort()
    .join('|')

  syncDependencyNetworkPolicy = (policy, dependencySnapshot) => {
    const componentLabels = {
      ...this.state.componentLabels,
      ...dependencySnapshot.componentLabels
    }
    const componentRoutes = {
      ...this.state.componentRoutes,
      ...dependencySnapshot.componentRoutes
    }
    const inboundRules = this.mergeDependencyRules(
      this.normalizeNetworkRules(policy && policy.inbound_rules, 'in', componentLabels, componentRoutes),
      dependencySnapshot.inboundRules,
      'in'
    )
    const outboundRules = this.mergeDependencyRules(
      this.normalizeNetworkRules(policy && policy.outbound_rules, 'out', componentLabels, componentRoutes),
      dependencySnapshot.outboundRules,
      'out'
    )
    const payload = {
      enabled: true,
      inbound_rules: this.toNetworkPolicyPayloadRules(inboundRules),
      outbound_rules: this.toNetworkPolicyPayloadRules(outboundRules)
    }
    this.setState({ networkPolicySaving: true })
    return updateComponentNetworkPolicy(this.props.baseInfo, this.getQuery(), payload)
      .then(nextPolicy => {
        this.applyNetworkPolicy(nextPolicy, dependencySnapshot)
        this.setState({ networkPolicySaving: false })
        return nextPolicy
      })
      .catch(error => {
        this.setState({ networkPolicySaving: false })
        throw error
      })
  }

  saveNetworkPolicy = (payload, successText, options = {}) => {
    this.setState({ networkPolicySaving: true })
    return updateComponentNetworkPolicy(this.props.baseInfo, this.getQuery(), payload)
      .then(policy => {
        this.applyNetworkPolicy(policy, options.dependencySnapshot)
        if (successText) {
          message.success(successText)
        }
        this.setState({ networkPolicySaving: false })
        return policy
      })
      .catch(() => {
        message.error('网络策略保存失败')
        this.setState({ networkPolicySaving: false })
        throw new Error('network policy save failed')
      })
  }

  handleCollapseChange = activeKeys => {
    this.setState({
      activeKeys: Array.isArray(activeKeys) ? activeKeys : [activeKeys]
    })
  }

  openSection = (key, callback) => {
    this.setState(
      prev => ({
        activeKeys: prev.activeKeys.includes(key) ? prev.activeKeys : prev.activeKeys.concat(key)
      }),
      callback
    )
  }

  scrollToConfig = () => {
    window.setTimeout(() => {
      if (this.configSectionRef.current) {
        this.configSectionRef.current.scrollIntoView({
          behavior: 'smooth',
          block: 'start'
        })
      }
    }, 0)
  }

  openRuntimeConfig = () => {
    this.openSection('securityConfig', this.scrollToConfig)
  }

  buildComponentRoute = target => {
    const { baseInfo = {} } = this.props
    const query = this.getQuery()
    return buildComponentViewRoute({
      teamName: query.team_name,
      regionName: query.region_name,
      appID: firstQueryValue([
        baseInfo.appID,
        baseInfo.app_id,
        baseInfo.groupID,
        baseInfo.group_id,
        getPathValue('apps')
      ]),
      componentID: firstQueryValue([
        query.service_alias,
        baseInfo.service_alias,
        baseInfo.app_alias,
        baseInfo.component_alias,
        baseInfo.componentID,
        query.service_id
      ]),
      tab: target && target.tab,
      subTab: target && target.subTab,
      refresh: Date.now()
    })
  }

  openComponentRoute = target => {
    const route = this.buildComponentRoute(target)
    if (!route) {
      message.warning('无法定位组件配置页面，请从组件视图进入对应配置')
      return
    }
    this.navigateRoute(route)
  }

  getRouteHref = route => {
    if (!route) {
      return undefined
    }
    if (typeof window !== 'undefined' && window.location && (window.location.hash || '').indexOf('#/') === 0) {
      return `#${route}`
    }
    return route
  }

  navigateRoute = route => {
    if (typeof this.props.jumpRouter === 'function') {
      this.props.jumpRouter(route)
      return
    }
    if (typeof window !== 'undefined' && window.location) {
      if ((window.location.hash || '').indexOf('#/') === 0) {
        window.location.hash = route
        return
      }
      window.location.href = route
    }
  }

  buildPolicyRuleRoute = item => {
    const routeInfo = item && item.routeInfo ? item.routeInfo : {}
    const query = this.getQuery()
    const appID = firstQueryValue([
      routeInfo.appID,
      routeInfo.app_id,
      routeInfo.groupID,
      routeInfo.group_id
    ])
    const componentID = firstQueryValue([
      routeInfo.componentID,
      routeInfo.component_id,
      routeInfo.serviceAlias,
      routeInfo.service_alias
    ])
    if (!appID || !componentID) {
      return ''
    }
    return buildComponentViewRoute({
      teamName: query.team_name,
      regionName: query.region_name,
      appID,
      componentID,
      tab: 'overview'
    })
  }

  openPolicyRuleRoute = (event, route) => {
    if (!route) {
      return
    }
    if (event && event.preventDefault) {
      event.preventDefault()
    }
    this.navigateRoute(route)
  }

  handleRuntimeFix = record => {
    if (record && record.severity === 'safe') {
      message.info('该检查项已满足安全要求')
      return
    }
    const target = getRuntimeIssueFixTarget(record)
    if (target.kind === 'route') {
      this.openComponentRoute(target)
      return
    }
    this.openRuntimeConfig()
  }

  loadRuntimeSecurityConfig = (showLoading = true, query = this.getQuery()) => {
    if (showLoading) {
      this.setState({ runtimeSecurityLoading: true })
    }
    return fetchComponentK8sAttributes(this.props.baseInfo, query)
      .then(response => {
        const parsed = parseRuntimeSecurityAttributes(response.list || [])
        this.setState({
          runtimeSecurityConfig: cloneRuntimeSecurityConfig(parsed.config),
          runtimeSecurityContextExists: parsed.securityContextExists,
          runtimePodSecurityContextExists: parsed.podSecurityContextExists,
          runtimeLegacyPrivilegedExists: parsed.legacyPrivilegedExists,
          runtimeSecurityLoading: false
        })
        return parsed
      })
      .catch(error => {
        if (showLoading) {
          message.error('运行安全配置加载失败')
          this.setState({ runtimeSecurityLoading: false })
        }
        throw error
      })
  }

  updateRuntimeSecurityField = (field, value) => {
    const nextValue = field === 'capabilitiesAdd'
      ? (Array.isArray(value) ? value.filter(item => String(item).toUpperCase() !== 'ALL') : value)
      : value
    this.setState(prev => ({
      runtimeSecurityConfig: cloneRuntimeSecurityConfig({
        ...prev.runtimeSecurityConfig,
        [field]: nextValue
      })
    }))
  }

  saveRuntimeSecurityAttribute = (attribute, exists) => {
    const updateAction = () => updateComponentK8sAttribute(
      this.props.baseInfo,
      this.getQuery(),
      attribute.name,
      attribute
    )
    if (exists) {
      return updateAction()
    }
    return createComponentK8sAttribute(this.props.baseInfo, this.getQuery(), attribute)
      .catch(error => {
        if (isRecordAlreadyExistsError(error)) {
          return updateAction()
        }
        throw error
      })
  }

  saveConfig = () => {
    const attributes = buildRuntimeSecurityAttributes(this.state.runtimeSecurityConfig)
    const saveAction = Promise.all(attributes.map(attribute => this.saveRuntimeSecurityAttribute(
      attribute,
      attribute.name === 'podSecurityContext'
        ? this.state.runtimePodSecurityContextExists
        : this.state.runtimeSecurityContextExists
    )))

    this.setState({ runtimeSecuritySaving: true })
    saveAction
      .then(() => {
        if (!this.state.runtimeLegacyPrivilegedExists) {
          return null
        }
        return deleteComponentK8sAttribute(this.props.baseInfo, this.getQuery(), 'privileged')
          .catch(() => {
            throw new Error('legacy privileged cleanup failed')
          })
      })
      .then(() => {
        this.setState({
          runtimeSecuritySaving: false,
          runtimeSecurityContextExists: true,
          runtimePodSecurityContextExists: true,
          runtimeLegacyPrivilegedExists: false
        })
        message.success('运行安全配置已保存，下一次更新或重启组件后生效')
        this.loadRuntimeSecurityConfig(false).catch(() => null)
      })
      .catch(error => {
        if (error && error.message === 'legacy privileged cleanup failed') {
          message.error('运行安全配置已保存，但旧 privileged 配置清理失败，请重试保存')
        } else {
          message.error('运行安全配置保存失败')
        }
        this.setState({ runtimeSecuritySaving: false })
      })
  }

  rescanSecurityReport = () => {
    if (this.state.scanLoading || this.state.scanPolling) {
      return
    }
    const scanBaseline = createScanBaseline(this.state.report)
    this.clearScanPollTimer()
    this.setState({ scanLoading: true, scanPolling: false, scanBaseline })
    startComponentScan(this.props.baseInfo, this.getQuery())
      .then(() => {
        this.scanPollDeadline = Date.now() + SCAN_POLL_TIMEOUT_MS
        this.setState(
          {
            scanLoading: false,
            scanPolling: true,
            scanBaseline
          },
          () => {
            this.scheduleScanPoll()
          }
        )
        message.success('已触发组件重新检测，正在生成最新报告')
      })
      .catch(() => {
        message.error('组件重新检测提交失败')
        this.setState({ scanLoading: false, scanPolling: false, scanBaseline: null })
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
    fetchComponentReport(this.props.baseInfo, this.getQuery())
      .then(report => {
        if (!this.state.scanPolling) {
          return
        }
        if (hasFreshScanReport(this.state.scanBaseline, report)) {
          this.setState({ report }, () => {
            this.finishScanPolling()
            message.success('组件扫描完成，已加载最新报告')
          })
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('组件扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.scheduleScanPoll()
      })
      .catch(() => {
        if (!this.state.scanPolling) {
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('组件扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.scheduleScanPoll()
      })
  }

  finishScanPolling = () => {
    this.clearScanPollTimer()
    this.setState({
      scanPolling: false,
      scanBaseline: null
    })
  }

  switchReportTab = reportTab => {
    this.setState({ reportTab })
  }

  showIssueDetail = issue => {
    this.setState({ selectedIssue: issue })
  }

  closeIssueDetail = () => {
    this.setState({ selectedIssue: null })
  }

  toggleNetworkPolicy = checked => {
    const nextMode = checked ? 'strict' : 'open'
    this.openSection('network')
    if (nextMode === 'open') {
      this.saveNetworkPolicy({
        enabled: false,
        inbound_rules: [],
        outbound_rules: []
      }, '当前组件网络策略已放开')
      return
    }
    this.setState({ networkPolicySaving: true })
    this.loadNetworkDependencies(true)
      .then(dependencySnapshot => {
        const payload = this.buildNetworkPolicyPayload(
          { enabled: true },
          { dependencySnapshot }
        )
        return this.saveNetworkPolicy(payload, '白名单网络策略已生效', { dependencySnapshot })
      })
      .catch(error => {
        if (error && error.message === 'network policy save failed') {
          return
        }
        message.error('依赖关系加载失败，未开启网络策略')
        this.setState({ networkPolicySaving: false })
      })
  }

  openAddRule = direction => {
    this.setState({
      addRuleDirection: direction,
      addRulePeer: '',
      addRulePeerInfo: null,
      addRulePort: defaultNetworkPolicyPort,
      addRulePortOptions: [],
      addRuleOptions: []
    }, () => {
      this.openSection('network')
      this.loadAddRuleOptions(direction)
    })
  }

  closeAddRule = () => {
    this.setState({
      addRuleDirection: '',
      addRulePeer: '',
      addRulePeerInfo: null,
      addRulePort: defaultNetworkPolicyPort,
      addRulePortOptions: [],
      addRuleOptions: [],
      addRuleOptionsLoading: false
    })
  }

  loadAddRuleOptions = direction => {
    const query = this.getQuery()
    const fetcher = direction === 'in' ? fetchAvailableDependencySources : fetchAvailableDependencyTargets
    this.setState({ addRuleOptionsLoading: true })
    return Promise.all([
      fetcher(this.props.baseInfo, query),
      this.loadNetworkDependencies(false)
    ])
      .then(([response, dependencySnapshot]) => {
        const currentPortOptions = dependencySnapshot.currentPortOptions.length > 0
          ? dependencySnapshot.currentPortOptions
          : this.state.currentPortOptions
        const addRuleOptions = this.buildAddRuleOptions(response, direction, currentPortOptions)
        const componentLabels = this.buildComponentLabelMap(response)
        const componentRoutes = this.buildComponentRouteMap(response)
        this.setState(prev => ({
          addRuleOptions,
          addRuleOptionsLoading: false,
          currentPortOptions,
          componentLabels: {
            ...prev.componentLabels,
            ...componentLabels
          },
          componentRoutes: {
            ...prev.componentRoutes,
            ...componentRoutes
          }
        }))
      })
      .catch(() => {
        message.error('组件候选列表加载失败')
        this.setState({ addRuleOptionsLoading: false })
      })
  }

  buildAddRuleOptions = (items, direction, currentPortOptions) => {
    return buildNetworkPolicyAddRuleOptions(items, direction, currentPortOptions)
  }

  getAddRulePortOptions = (direction, option) => {
    if (direction === 'in') {
      return this.state.currentPortOptions
    }
    return option && Array.isArray(option.ports) ? option.ports : []
  }

  addPolicyRule = () => {
    const { addRuleDirection, inboundRules, outboundRules, addRulePeer, addRulePeerInfo, addRulePort } = this.state
    if (this.state.networkMode !== 'strict') {
      message.warning('请先开启收紧策略')
      return
    }
    const peer = String(addRulePeer || '').trim()
    const port = Number(addRulePort)
    if (addRuleDirection !== 'in' && addRuleDirection !== 'out') {
      return
    }
    if (!peer) {
      message.warning('请选择组件')
      return
    }
    if (addRulePeerInfo && Array.isArray(addRulePeerInfo.ports) && addRulePeerInfo.ports.length === 0) {
      message.warning(addRuleDirection === 'in'
        ? '当前组件暂无可选端口，请先为当前组件配置端口'
        : '所选组件暂无可选端口，请先为该组件配置端口')
      return
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      message.warning('请选择 1-65535 的端口')
      return
    }
    const exists = this.getEffectiveRules(addRuleDirection).some(
      item => this.getRuleIdentity(addRuleDirection, item.peer, item.port) === this.getRuleIdentity(addRuleDirection, peer, port)
    )
    if (exists) {
      message.warning('该访问策略已存在')
      return
    }
    const nextKey = `manual-${this.getRuleIdentity(addRuleDirection, peer, port)}-${Date.now()}`
    const nextRule = {
      key: nextKey,
      peer,
      port: String(port),
      origin: manualRuleOrigin,
      removable: true,
      displayName: addRulePeerInfo ? addRulePeerInfo.label : this.state.componentLabels[peer],
      routeInfo: addRulePeerInfo && addRulePeerInfo.routeInfo
        ? addRulePeerInfo.routeInfo
        : this.state.componentRoutes[peer]
    }
    let nextInboundRules = inboundRules
    let nextOutboundRules = outboundRules
    if (addRuleDirection === 'in') {
      nextInboundRules = inboundRules.concat(nextRule)
    } else {
      nextOutboundRules = outboundRules.concat(nextRule)
    }
    const payload = this.buildNetworkPolicyPayload(
      { enabled: this.state.networkMode === 'strict' },
      { inboundRules: nextInboundRules, outboundRules: nextOutboundRules }
    )
    this.saveNetworkPolicy(payload, '访问策略已新增').then(() => this.closeAddRule())
  }

  deletePolicyRule = (direction, key) => {
    if (this.state.networkMode !== 'strict') {
      message.warning('请先开启收紧策略')
      return
    }
    const sourceRules = direction === 'in' ? this.state.inboundRules : this.state.outboundRules
    const targetRule = sourceRules.find(item => item.key === key)
    if (!targetRule || !targetRule.removable) {
      message.info('依赖自动生成的访问策略不可删除')
      return
    }
    const nextInboundRules = direction === 'in'
      ? this.state.inboundRules.filter(item => item.key !== key)
      : this.state.inboundRules
    const nextOutboundRules = direction === 'out'
      ? this.state.outboundRules.filter(item => item.key !== key)
      : this.state.outboundRules
    const payload = this.buildNetworkPolicyPayload(
      { enabled: this.state.networkMode === 'strict' },
      { inboundRules: nextInboundRules, outboundRules: nextOutboundRules }
    )
    this.saveNetworkPolicy(payload, '手动新增的访问策略已删除')
  }

  handleAddRulePeerChange = value => {
    const option = this.state.addRuleOptions.find(item => item.value === value) || null
    const portOptions = this.getAddRulePortOptions(this.state.addRuleDirection, option)
    this.setState({
      addRulePeer: value,
      addRulePeerInfo: option,
      addRulePortOptions: portOptions,
      addRulePort: portOptions.length > 0 ? String(portOptions[0]) : ''
    })
  }

  handleAddRulePortChange = event => {
    const value = event && event.target ? event.target.value : event
    this.setState({ addRulePort: String(value || '') })
  }

  renderEmptyRules = () => (
    <div className={styles.emptyPolicyRule}>暂无访问白名单</div>
  )

  getIssues = issueType => {
    const { report } = this.state
    const issues = report && Array.isArray(report.issues) ? report.issues : []
    return issues.filter(item => item.issue_type === issueType)
  }

  getImageIssues = () => this.getIssues('image')

  getRuntimeIssues = () => {
    const runtimeIssues = this.getIssues('runtime')
    return runtimeIssues.map(item => ({
      ...item,
      id: item.id,
      name: item.title || item.cve || item.package_name,
      status: '未通过',
      severity: item.severity,
      action: item.suggestion || '查看修复建议',
      package_name: item.package_name,
      count: item.count
    }))
  }

  getSummaryCards = () => {
    const { report } = this.state
    const imageSummary = summarizeIssues(this.getImageIssues())
    const runtimeSummary = summarizeIssues(this.getRuntimeIssues().filter(item => item.severity !== 'safe'))
    const imageScanned = !!(report && report.image_scanned)
    const runtimeScanned = !!(report && report.runtime_scanned)
    const imageLevel = topSeverity(imageSummary)
    const runtimeLevel = topSeverity(runtimeSummary)
    const imageMeta = severityMeta[imageLevel]
    const runtimeMeta = severityMeta[runtimeLevel]
    return [
      {
        title: '镜像安全',
        value: imageScanned ? imageMeta.label : '未检测',
        desc: imageScanned ? `严重 ${imageSummary.critical} / 高危 ${imageSummary.high}` : '尚无镜像安全报告',
        tag: imageScanned ? (imageSummary.total > 0 ? '需处理' : '正常') : '无报告',
        color: imageScanned ? imageMeta.color : 'default'
      },
      {
        title: '运行安全',
        value: runtimeScanned ? runtimeMeta.label : '未检测',
        desc: runtimeScanned ? `严重 ${runtimeSummary.critical} / 高危 ${runtimeSummary.high}` : '尚无运行安全报告',
        tag: runtimeScanned ? (runtimeSummary.total > 0 ? '需整改' : '正常') : '无报告',
        color: runtimeScanned ? runtimeMeta.color : 'default'
      },
      {
        title: '网络隔离',
        value: this.state.networkMode === 'strict' ? '已启用' : '临时放开',
        desc: `${this.state.inboundRules.length + this.state.outboundRules.length} 条访问白名单`,
        tag: this.state.networkMode === 'strict' ? '正常' : '放开中',
        color: this.state.networkMode === 'strict' ? 'green' : 'orange'
      }
    ]
  }

  renderRiskTag = severity => {
    const meta = severityMeta[severity] || { label: severity || '-', color: 'blue' }
    return <Tag color={meta.color}>{meta.label}</Tag>
  }

  renderDetailItem = (label, value) => (
    <div className={styles.detailItem}>
      <span>{label}</span>
      <strong>{value || '-'}</strong>
    </div>
  )

  getIssueImpactRows = issue => {
    if (!issue) {
      return []
    }
    if (Array.isArray(issue.resources) && issue.resources.length > 0) {
      return issue.resources
    }
    return [{
      team_name: issue.team_name,
      region_name: issue.region_name,
      resource_name: issue.component,
      component: issue.component,
      image: issue.image,
      service_id: issue.service_id,
      count: issue.count
    }]
  }

  renderIssueDetailModal = () => {
    const { selectedIssue } = this.state
    if (!selectedIssue) {
      return null
    }
    const evidence = selectedIssue.evidence || []
    const versions = key => [...new Set(evidence.map(item => item[key]).filter(Boolean))].join('；')
    const fixedVersion = versions('fixed_version') || selectedIssue.fixed_version || '暂无明确修复版本'
    const impactRows = this.getIssueImpactRows(selectedIssue)
    const imageVerification = selectedIssue.image_verification || {}
    return (
      <Modal
        title={selectedIssue.cve || selectedIssue.title || '问题详情'}
        open
        footer={null}
        width={760}
        onCancel={this.closeIssueDetail}
      >
        <div className={styles.issueDetailBody}>
          <div className={styles.issueDetailHeader}>
            <div>
              <strong>{selectedIssue.title || selectedIssue.cve || '-'}</strong>
              <span>{selectedIssue.description || '暂无漏洞描述'}</span>
            </div>
            {this.renderRiskTag(selectedIssue.severity)}
          </div>
          <div className={styles.detailGrid}>
            {this.renderDetailItem('影响包', selectedIssue.package_name)}
            {this.renderDetailItem('安装版本', versions('installed_version') || selectedIssue.installed_version)}
            {this.renderDetailItem('修复版本', fixedVersion)}
            {this.renderDetailItem('影响数量', selectedIssue.count)}
            {this.renderDetailItem('影响镜像', selectedIssue.image)}
            {imageVerification.runtime_image && this.renderDetailItem('实际运行镜像', imageVerification.runtime_image)}
            {this.renderDetailItem('组件', selectedIssue.component)}
          </div>
          {imageVerification.status === 'mismatch' && (
            <Alert
              className={styles.imageMismatchAlert}
              type="warning"
              showIcon
              message="运行镜像与扫描镜像不一致"
              description="当前漏洞报告扫描的是工作负载规格镜像，实际运行镜像不同，请按镜像摘要重新核验后再处置。"
            />
          )}
          <div className={styles.detailSection}>
            <strong>扫描证据</strong>
            <p>含历史和已完成任务；未核验 digest 时不能确认当前运行镜像。不同安装版本请逐条核对。</p>
            {evidence.map((item, index) => <p key={index} style={{ overflowWrap: 'anywhere' }}>{item.namespace}/{item.report_name} · {item.resource_status} · {item.updated_at} · digest {item.image_digest || '未知'} · 安装 {item.installed_version || '-'} / 修复 {item.fixed_version || '-'}</p>)}
            {!evidence.length && <p>尚无可追溯的报告来源。</p>}
          </div>
          <div className={styles.detailSection}>
            <strong>修复建议</strong>
            <div className={styles.suggestionText}>
              {selectedIssue.suggestion || `升级 ${selectedIssue.package_name || '相关依赖'} 到可用修复版本`}
            </div>
          </div>
          <div className={styles.detailSection}>
            <strong>影响范围</strong>
            <div className={styles.impactList}>
              {impactRows.map((item, index) => (
                <div className={styles.impactItem} key={`${item.resource_name || item.component || ''}-${index}`}>
                  <div>
                    <span>{item.team_name || selectedIssue.team_name || '-'}</span>
                    <strong>{item.resource_name || item.component || selectedIssue.component || '-'}</strong>
                  </div>
                  <div>
                    <span>{item.image || selectedIssue.image || '-'}</span>
                    <em>影响 {item.count || 1}</em>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {selectedIssue.primary_url && (
            <div className={styles.detailSection}>
              <strong>参考链接</strong>
              <a href={selectedIssue.primary_url} target="_blank" rel="noreferrer">
                {selectedIssue.primary_url}
              </a>
            </div>
          )}
        </div>
      </Modal>
    )
  }

  renderSummaryCard = item => (
    <div className={styles.summaryCard} key={item.title}>
      <div className={styles.summaryTop}>
        <span>{item.title}</span>
        <Tag color={item.color}>{item.tag}</Tag>
      </div>
      <div className={styles.summaryValue}>{item.value}</div>
      <div className={styles.summaryDesc}>{item.desc}</div>
    </div>
  )

  renderReportTab = (key, label, issues) => {
    const highPriorityCount = getInactiveTabRiskCount(key, this.state.reportTab, issues)
    return (
      <span className={styles.reportTabLabel}>
        <span className={styles.reportTabTitleWrap}>
          <span className={styles.reportTabTitle}>{label}</span>
          {highPriorityCount > 0 && (
            <span
              className={styles.reportTabRiskBadge}
              title={`${label}：${formatRiskCount(highPriorityCount)} 个严重+高危问题`}
            >
              <strong>{formatRiskCount(highPriorityCount)}</strong>
            </span>
          )}
        </span>
      </span>
    )
  }

  renderPolicyRule = (item, direction) => {
    const displayName = item.displayName || item.peer
    const route = this.buildPolicyRuleRoute(item)
    return (
      <div className={styles.policyRule} key={item.key}>
        <div>
          <strong>
            {route ? (
              <a
                className={styles.policyRuleLink}
                href={this.getRouteHref(route)}
                title={`进入组件 ${displayName}`}
                onClick={event => this.openPolicyRuleRoute(event, route)}
              >
                {displayName}
              </a>
            ) : displayName}
          </strong>
          <span>
            {direction === 'in' ? '访问当前组件' : '当前组件访问'}
            {item.displayName && item.displayName !== item.peer ? ` · ${item.peer}` : ''}
            {' · '}端口 {item.port}
          </span>
        </div>
        <Tag color={item.removable ? 'blue' : 'green'}>{item.origin}</Tag>
        <Button
          size="small"
          disabled={!item.removable || this.state.networkPolicySaving}
          loading={item.removable && this.state.networkPolicySaving}
          onClick={item.removable ? () => this.deletePolicyRule(direction, item.key) : undefined}
        >
          {item.removable ? '删除' : '不可删除'}
        </Button>
      </div>
    )
  }

  renderRuntimeConfig = () => {
    const {
      runtimeSecurityConfig,
      runtimeSecurityLoading,
      runtimeSecuritySaving
    } = this.state
    const addCapabilitySelectOptions = addCapabilityOptions.map(item => (
      <Select.Option key={item} value={item}>{item}</Select.Option>
    ))
    const dropCapabilitySelectOptions = capabilityOptions.map(item => (
      <Select.Option key={item} value={item}>{item}</Select.Option>
    ))
    return (
      <Spin spinning={runtimeSecurityLoading}>
        <div className={styles.runtimeConfigBody}>
          <div className={styles.runtimeConfigHeader}>
            <strong>运行安全配置</strong>
            <span>配置会写入 Rainbond 组件运行属性，并在下一次更新或重启组件后生效。</span>
          </div>
          <div className={styles.inlineEditorGrid}>
            <div className={styles.editorRow}>
              <div>
                <strong>非 root 用户运行</strong>
                <span>建议开启，避免组件以 root 身份运行。</span>
              </div>
              <Switch
                checked={runtimeSecurityConfig.runAsNonRoot}
                disabled={runtimeSecuritySaving}
                onChange={checked => this.updateRuntimeSecurityField('runAsNonRoot', checked)}
              />
            </div>
            <div className={styles.editorRow}>
              <div>
                <strong>禁止 privileged</strong>
                <span>禁止容器获取宿主机高级权限。</span>
              </div>
              <Switch
                checked={!runtimeSecurityConfig.privileged}
                disabled={runtimeSecuritySaving}
                onChange={checked => this.updateRuntimeSecurityField('privileged', !checked)}
              />
            </div>
            <div className={styles.editorRow}>
              <div>
                <strong>只读根文件系统</strong>
                <span>降低运行时文件被篡改风险。</span>
              </div>
              <Switch
                checked={runtimeSecurityConfig.readOnlyRootFilesystem}
                disabled={runtimeSecuritySaving}
                onChange={checked => this.updateRuntimeSecurityField('readOnlyRootFilesystem', checked)}
              />
            </div>
            <div className={styles.editorRow}>
              <div>
                <strong>禁止权限提升</strong>
                <span>禁止进程获得超过父进程的权限。</span>
              </div>
              <Switch
                checked={!runtimeSecurityConfig.allowPrivilegeEscalation}
                disabled={runtimeSecuritySaving}
                onChange={checked => this.updateRuntimeSecurityField('allowPrivilegeEscalation', !checked)}
              />
            </div>
            <div className={styles.editorRow}>
              <div>
                <strong>Seccomp RuntimeDefault</strong>
                <span>启用默认系统调用过滤策略。</span>
              </div>
              <Switch
                checked={runtimeSecurityConfig.seccompRuntimeDefault}
                disabled={runtimeSecuritySaving}
                onChange={checked => this.updateRuntimeSecurityField('seccompRuntimeDefault', checked)}
              />
            </div>
          </div>
          <Form layout="vertical" className={styles.inlineForm}>
            <Form.Item label="运行 UID">
              <InputNumber
                min={10001}
                precision={0}
                value={runtimeSecurityConfig.runAsUser ? Number(runtimeSecurityConfig.runAsUser) : undefined}
                placeholder="10001"
                disabled={runtimeSecuritySaving}
                onChange={value => this.updateRuntimeSecurityField('runAsUser', value)}
                style={{ width: '100%' }}
              />
            </Form.Item>
            <Form.Item label="运行 GID">
              <InputNumber
                min={10001}
                precision={0}
                value={runtimeSecurityConfig.runAsGroup ? Number(runtimeSecurityConfig.runAsGroup) : undefined}
                placeholder="10001"
                disabled={runtimeSecuritySaving}
                onChange={value => this.updateRuntimeSecurityField('runAsGroup', value)}
                style={{ width: '100%' }}
              />
            </Form.Item>
            <Form.Item label="允许的 capabilities">
              <Select
                mode="tags"
                value={runtimeSecurityConfig.capabilitiesAdd}
                disabled={runtimeSecuritySaving}
                onChange={value => this.updateRuntimeSecurityField('capabilitiesAdd', value)}
                style={{ width: '100%' }}
              >
                {addCapabilitySelectOptions}
              </Select>
            </Form.Item>
            <Form.Item label="丢弃的 capabilities">
              <Select
                mode="tags"
                value={runtimeSecurityConfig.capabilitiesDrop}
                disabled={runtimeSecuritySaving}
                onChange={value => this.updateRuntimeSecurityField('capabilitiesDrop', value)}
                style={{ width: '100%' }}
              >
                {dropCapabilitySelectOptions}
              </Select>
            </Form.Item>
          </Form>
          <div className={styles.runtimeConfigNote}>
            保存后只更新 Rainbond 组件配置，不会立即触发重启或重新部署。
          </div>
          <div className={styles.configActions}>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={runtimeSecuritySaving}
              disabled={runtimeSecurityLoading}
              onClick={this.saveConfig}
            >
              保存配置
            </Button>
          </div>
        </div>
      </Spin>
    )
  }

  renderAddRuleForm = direction => {
    const {
      addRulePeer,
      addRulePort,
      addRulePortOptions,
      addRuleOptions,
      addRuleOptionsLoading,
      networkPolicySaving
    } = this.state
    const portPlaceholder = addRulePeer
      ? (addRulePortOptions.length > 0 ? '选择端口' : '暂无可选端口')
      : '先选择组件'
    return (
      <div className={styles.inlineAddRule}>
        <Form layout="vertical" className={styles.addRuleForm}>
          <Form.Item className={styles.addRuleComponentItem} label={direction === 'in' ? '来源组件' : '目标组件'}>
            <Select
              showSearch
              value={addRulePeer || undefined}
              placeholder="选择组件"
              loading={addRuleOptionsLoading}
              disabled={networkPolicySaving}
              onChange={this.handleAddRulePeerChange}
              optionLabelProp="labelText"
              filterOption={(input, option) =>
                String(option && option.searchText ? option.searchText : '')
                  .toLowerCase()
                  .includes(input.toLowerCase())
              }
              notFoundContent={addRuleOptionsLoading ? '加载中' : '暂无可选组件'}
              style={{ width: '100%' }}
            >
              {addRuleOptions.map(option => (
                <Select.Option
                  key={option.value}
                  value={option.value}
                  labelText={option.displayLabel || option.label || option.value}
                  searchText={option.searchText}
                >
                  <div className={styles.componentOption}>
                    <strong title={option.displayLabel || option.label || option.value}>
                      {option.label || option.value}
                    </strong>
                    <span title={option.secondaryLabel || option.value}>
                      {option.secondaryLabel || option.value}
                    </span>
                  </div>
                </Select.Option>
              ))}
            </Select>
          </Form.Item>
          <Form.Item className={styles.addRulePortItem} label="端口">
            <Select
              value={addRulePort || undefined}
              placeholder={portPlaceholder}
              disabled={networkPolicySaving || !addRulePeer || addRulePortOptions.length === 0}
              onChange={this.handleAddRulePortChange}
              notFoundContent="暂无可选端口"
              style={{ width: '100%' }}
            >
              {addRulePortOptions.map(port => (
                <Select.Option key={port} value={String(port)}>{port}</Select.Option>
              ))}
            </Select>
          </Form.Item>
          <div className={styles.addRuleActions}>
            <Button size="small" disabled={networkPolicySaving} onClick={this.closeAddRule}>取消</Button>
            <Button
              size="small"
              type="primary"
              loading={networkPolicySaving}
              disabled={addRuleOptionsLoading || !addRulePeer || !addRulePort || addRulePortOptions.length === 0}
              onClick={this.addPolicyRule}
            >
              新增
            </Button>
          </div>
        </Form>
      </div>
    )
  }

  renderSecurityReport = (cveColumns, runtimeColumns) => {
    const { report } = this.state
    const imageIssues = this.getImageIssues()
    const runtimeChecks = this.getRuntimeIssues()
    const runtimeCriticalCount = runtimeChecks.filter(item => item.severity === 'critical').length
    const firstImage = imageIssues.find(item => item.image)
    const imageSummary = summarizeIssues(imageIssues)
    const imageMismatches = collectImageMismatches(imageIssues)
    const activeIssues = this.state.reportTab === 'runtime' ? runtimeChecks : imageIssues
    const activeIssueCounts = describeIssueCounts(activeIssues.length, countIssueHits(activeIssues))
    return (
      <Card
        className={styles.reportCard}
        bordered={false}
        title="安全检测报告"
        extra={
          <Button
            size="small"
            type="primary"
            icon={<ReloadOutlined />}
            loading={this.state.scanLoading || this.state.scanPolling}
            disabled={this.state.scanLoading || this.state.scanPolling}
            onClick={this.rescanSecurityReport}
          >
            {this.state.scanPolling ? '检测中' : '重新检测'}
          </Button>
        }
      >
        {report && report.scan_trust && report.scan_trust.status === '扫描中' && <Alert type="info" message="检测中，当前显示上次已读取报告；不能视为本轮检测结果" />}
        <div className={styles.reportSummary}>
          {this.getSummaryCards().map(this.renderSummaryCard)}
        </div>
        <div className={styles.reportDetailTitle}>
          <strong>详细检测报告</strong>
          <span>最近检测：{report && report.scan_trust ? report.scan_trust.last_finished_at : '-'}</span>
        </div>
        {runtimeCriticalCount > 0 && (
          <Alert
            className={styles.runtimeRiskAlert}
            type="error"
            showIcon
            message={`运行安全存在 ${runtimeCriticalCount} 个严重问题`}
            description="请优先查看运行安全页签并处理严重配置、权限或暴露面问题。"
          />
        )}
        {imageMismatches.length > 0 && (
          <Alert
            className={styles.imageMismatchAlert}
            type="warning"
            showIcon
            message="运行镜像与扫描镜像不一致"
            description={`发现 ${imageMismatches.length} 组镜像不一致，报告暂按扫描镜像展示，请进入问题详情核对实际运行镜像。`}
          />
        )}
        {report && !report.runtime_scanned && (
          <Alert
            className={styles.runtimeRiskAlert}
            type="info"
            showIcon
            message="尚无运行安全报告"
            description="当前组件没有匹配到 Trivy 运行安全报告，不能据此判定运行配置安全。"
          />
        )}
        {report && !report.image_scanned && (
          <Alert
            className={styles.runtimeRiskAlert}
            type="info"
            showIcon
            message="尚无镜像安全报告"
            description="当前组件没有匹配到 Trivy 镜像报告，不能据此判定镜像安全。"
          />
        )}
        <div className={styles.reportCountHint}>
          问题按去重记录展示；当前页签：{activeIssueCounts}。摘要和页签数字按受影响资源命中次数统计。
        </div>
        <Tabs
          activeKey={this.state.reportTab}
          onChange={this.switchReportTab}
          className={styles.reportTabs}
          items={[
            {
              key: 'image',
              label: this.renderReportTab('image', '镜像安全', imageIssues),
              children: (
                <React.Fragment>
                  <div className={styles.imageMeta}>
                    <div><span>当前镜像</span><strong>{firstImage ? firstImage.image : '-'}</strong></div>
                    <div><span>扫描来源</span><strong>{report && report.scan_trust ? report.scan_trust.source || '-' : '-'}</strong></div>
                    <div><span>镜像风险</span><strong>严重 {imageSummary.critical} / 高危 {imageSummary.high}</strong></div>
                  </div>
                  <Table
                    rowKey="id"
                    columns={cveColumns}
                    dataSource={imageIssues}
                    pagination={buildReportPagination(imageIssues.length)}
                    size="middle"
                    scroll={{ x: 720 }}
                  />
                </React.Fragment>
              )
            },
            {
              key: 'runtime',
              label: this.renderReportTab('runtime', '运行安全', runtimeChecks),
              children: (
                <Table
                  rowKey="id"
                  columns={runtimeColumns}
                  dataSource={runtimeChecks}
                  pagination={buildReportPagination(runtimeChecks.length)}
                  size="middle"
                  scroll={{ x: 760 }}
                />
              )
            }
          ]}
        />
      </Card>
    )
  }

  render() {
    const {
      activeKeys,
      networkMode,
      inboundRules,
      outboundRules,
      addRuleDirection,
      networkPolicyLoading,
      networkPolicySaving
    } = this.state

    const cveColumns = [
      { title: 'CVE', dataIndex: 'cve', width: 170 },
      { title: '等级', dataIndex: 'severity', width: 100, render: this.renderRiskTag },
      { title: '影响包', dataIndex: 'package_name', width: 120 },
      { title: '影响镜像', dataIndex: 'image', width: 220 },
      { title: '影响数量', dataIndex: 'count', width: 100 },
      { title: '操作', width: 90, render: (_, record) => <Button size="small" onClick={() => this.showIssueDetail(record)}>详情</Button> }
    ]

    const runtimeColumns = [
      { title: '检查项', dataIndex: 'name' },
      {
        title: '状态',
        dataIndex: 'status',
        width: 110,
        render: text => <Badge status={text === '通过' ? 'success' : 'warning'} text={text} />
      },
      { title: '风险', dataIndex: 'severity', width: 100, render: this.renderRiskTag },
      { title: '影响资源', dataIndex: 'count', width: 100 },
      { title: '建议操作', dataIndex: 'action' },
      {
        title: '处理',
        width: 90,
        render: (_, record) => (
          <Button
            size="small"
            type={record.severity === 'safe' ? 'default' : 'primary'}
            onClick={() => this.handleRuntimeFix(record)}
          >
            {record.severity === 'safe' ? '查看' : '修复'}
          </Button>
        )
      }
    ]

    if (this.state.loading && !this.state.report) {
      return (
        <div className={styles.componentSecurityPage}>
          <div className={styles.initialLoading}>
            <Spin size="large" />
            <span>正在加载组件安全报告</span>
          </div>
        </div>
      )
    }

    return (
      <div className={styles.componentSecurityPage}>
        <Spin spinning={this.state.loading}>
          {this.renderSecurityReport(cveColumns, runtimeColumns)}
          {this.renderIssueDetailModal()}

          <div ref={this.configSectionRef}>
            <Card
              className={styles.configCard}
              bordered={false}
              title="配置"
            >
              <Collapse
                bordered={false}
                activeKey={activeKeys}
                onChange={this.handleCollapseChange}
                className={styles.detailCollapse}
                items={[
                  {
                    key: 'network',
                    label: '网络策略配置',
                    children: (
                      <React.Fragment>
                        <div className={styles.networkModeBar}>
                          <div className={styles.networkModeInfo}>
                            <div className={styles.blockTitle}>组件间访问控制</div>
                            <div className={styles.networkModeStatus}>
                              当前状态：{networkMode === 'open' ? '临时放开，所有组件可按现有网络连通性访问' : '白名单策略，仅允许下方规则内的组件互访'}
                            </div>
                          </div>
                          <div className={styles.networkModeSwitch}>
                            <span>收紧策略</span>
                            <Switch
                              checked={networkMode === 'strict'}
                              checkedChildren="开启"
                              unCheckedChildren="放开"
                              loading={networkPolicySaving}
                              disabled={networkPolicyLoading || networkPolicySaving}
                              onChange={this.toggleNetworkPolicy}
                            />
                          </div>
                        </div>
                        <div className={styles.networkConfigHint}>
                          开启后会写入 Kubernetes NetworkPolicy，仅允许下方白名单中的组件按端口互访；未配置白名单的方向会拒绝未声明访问，放开状态不保留白名单配置。
                        </div>
                        <div className={styles.policyColumns}>
                          <div>
                            <div className={styles.blockTitle}>谁可以访问我</div>
                            <div className={styles.policyList}>
                              {inboundRules.length > 0
                                ? inboundRules.map(item => this.renderPolicyRule(item, 'in'))
                                : this.renderEmptyRules()}
                            </div>
                            {addRuleDirection === 'in' && this.renderAddRuleForm('in')}
                            <Button
                              size="small"
                              icon={<PlusOutlined />}
                              disabled={networkMode !== 'strict' || networkPolicyLoading || networkPolicySaving}
                              onClick={() => this.openAddRule('in')}
                            >
                              新增访问来源
                            </Button>
                          </div>
                          <div>
                            <div className={styles.blockTitle}>我可以访问谁</div>
                            <div className={styles.policyList}>
                              {outboundRules.length > 0
                                ? outboundRules.map(item => this.renderPolicyRule(item, 'out'))
                                : this.renderEmptyRules()}
                            </div>
                            {addRuleDirection === 'out' && this.renderAddRuleForm('out')}
                            <Button
                              size="small"
                              icon={<PlusOutlined />}
                              disabled={networkMode !== 'strict' || networkPolicyLoading || networkPolicySaving}
                              onClick={() => this.openAddRule('out')}
                            >
                              新增访问目标
                            </Button>
                          </div>
                        </div>
                      </React.Fragment>
                    )
                  },
                  {
                    key: 'securityConfig',
                    label: '运行安全配置',
                    children: this.renderRuntimeConfig()
                  }
                ]}
              />
            </Card>
          </div>
        </Spin>
      </div>
    )
  }
}
