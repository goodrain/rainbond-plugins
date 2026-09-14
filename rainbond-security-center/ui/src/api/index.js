import request from '../utils/request'
import pluginData from '../pluginData.json'
import { unwrapConsolePayload } from './consoleResponse'
import {
  TEAM_CONTEXT_HEADER,
  encodeTeamContextHeader,
  extractEnterpriseId,
  normalizeTeamContext
} from './teamContext'

const getRegionName = baseInfo => {
  if (baseInfo && baseInfo.regionName) {
    return baseInfo.regionName
  }
  if (baseInfo && baseInfo.region_name) {
    return baseInfo.region_name
  }
  const searchParams = getRouteSearchParams()
  return searchParams.get('regionName') ||
    searchParams.get('region_name') ||
    getPathValue('region') ||
    'rainbond'
}

const getBasePath = baseInfo => {
  return `/console/regions/${getRegionName(baseInfo)}/backend/plugins/${pluginData.id}`
}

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

const getNestedValue = (source, path) => {
  return path.reduce((current, key) => {
    if (!current || typeof current !== 'object') {
      return ''
    }
    return current[key]
  }, source)
}

const getConsoleComponentQuery = (baseInfo = {}, params = {}) => {
  const searchParams = getRouteSearchParams()
  const service = getNestedValue(baseInfo, ['service']) || {}
  const component = getNestedValue(baseInfo, ['component']) || {}
  return {
    team_name: firstValue([
      params.team_name,
      params.tenant_name,
      baseInfo.team_name,
      baseInfo.tenant_name,
      searchParams.get('team_name'),
      searchParams.get('tenant_name'),
      getPathValue('team')
    ]),
    service_alias: firstValue([
      params.service_alias,
      params.app_alias,
      params.component,
      params.component_alias,
      params.componentID,
      params.component_id,
      baseInfo.service_alias,
      baseInfo.app_alias,
      baseInfo.component_alias,
      baseInfo.componentID,
      baseInfo.serviceAlias,
      service.service_alias,
      service.app_alias,
      component.service_alias,
      component.app_alias,
      component.component_alias,
      searchParams.get('service_alias'),
      searchParams.get('app_alias'),
      searchParams.get('componentID'),
      searchParams.get('component_id'),
      searchParams.get('serviceAlias'),
      baseInfo.component_name,
      baseInfo.service_name,
      params.service_id,
      baseInfo.service_id,
      baseInfo.serviceId,
      baseInfo.component_id,
      baseInfo.componentId
    ])
  }
}

const encodePathPart = value => encodeURIComponent(value || '')

const isConsoleNumericID = value => /^\d+$/.test(firstValue([value]))

const getConsoleComponentPath = (baseInfo, params) => {
  const query = getConsoleComponentQuery(baseInfo, params)
  return `/console/teams/${encodePathPart(query.team_name)}/apps/${encodePathPart(query.service_alias)}`
}

const getConsoleComponentAttributesPath = (baseInfo, params) => {
  const query = getConsoleComponentQuery(baseInfo, params)
  return `/console/teams/${encodePathPart(query.team_name)}/components/${encodePathPart(query.service_alias)}/k8s-attributes`
}

const unwrap = response => {
  const payload = response && response.data ? response.data : {}
  return payload.data || payload
}

const unwrapConsole = unwrapConsolePayload

const unwrapConsoleBean = response => {
  const payload = unwrapConsole(response)
  return payload && payload.bean ? payload.bean : payload
}

const withTeamContext = (options = {}) => {
  const encodedContext = encodeTeamContextHeader(options.teamContext)
  const headers = {
    ...(options.headers || {})
  }
  if (encodedContext) {
    headers[TEAM_CONTEXT_HEADER] = encodedContext
  }
  return {
    headers
  }
}

const refreshParams = options => (options && options.refresh ? { refresh: 1 } : undefined)

const normalizeEnterpriseTeamsResponse = response => {
  const data = unwrapConsole(response)
  if (Array.isArray(data)) {
    return { list: data, strict_scope: true }
  }
  return {
    ...(data || {}),
    strict_scope: true
  }
}

const requestEnterpriseTeams = (enterpriseId, endpoint, query = {}, options = {}) => {
  const params = {
    page: 1,
    page_size: 1000,
    ...query
  }
  if (endpoint === 'myteams') {
    params.use_region = true
  }
  return request(`/console/enterprise/${encodePathPart(enterpriseId)}/${endpoint}`, {
    method: 'get',
    params,
    ...(options.timeout ? { timeout: options.timeout } : {})
  }).then(normalizeEnterpriseTeamsResponse)
}

const hasEnterpriseTeamItems = response => normalizeTeamContext(response).teams.length > 0

const mergeEnterpriseTeamResponses = (responses, options = {}) => {
  const teams = []
  const indexes = {}
  const primaryKeys = {}
  ;(Array.isArray(responses) ? responses : []).forEach((response, responseIndex) => {
    const isPrimaryResponse = responseIndex === 0
    normalizeTeamContext(response).teams.forEach(team => {
      const key = `${team.namespace || ''}\u0000${team.team_name || ''}`
      if (!key || key === '\u0000') {
        return
      }
      if (isPrimaryResponse) {
        primaryKeys[key] = true
      } else if (options.primaryOnly && !primaryKeys[key]) {
        return
      }
      if (indexes[key] === undefined) {
        indexes[key] = teams.length
        teams.push(team)
        return
      }
      const currentIndex = indexes[key]
      const current = teams[currentIndex]
      const routeTeamName = firstValue([current.route_team_name, team.route_team_name])
      const merged = {
        ...team,
        ...current,
        team_alias: firstValue([current.team_alias, team.team_alias]),
        team_display_name: firstValue([current.team_display_name, team.team_display_name]),
        namespace: firstValue([current.namespace, team.namespace]),
        team_name: firstValue([current.team_name, team.team_name]),
        region_name: firstValue([current.region_name, team.region_name])
      }
      if (routeTeamName) {
        merged.route_team_name = routeTeamName
        delete merged.route_disabled
      } else if (current.route_disabled === true || team.route_disabled === true) {
        merged.route_disabled = true
      }
      teams[currentIndex] = merged
    })
  })
  return {
    list: teams,
    strict_scope: true
  }
}

export async function fetchEnterpriseTeams(baseInfo, query = {}) {
  const enterpriseId = extractEnterpriseId(baseInfo)
  if (!enterpriseId) {
    return { list: [], strict_scope: true, missing_enterprise: true }
  }
  const teams = await requestEnterpriseTeams(enterpriseId, 'teams', query, { timeout: 60000 })
  if (!hasEnterpriseTeamItems(teams)) {
    return teams
  }
  const responses = [teams]
  try {
    const myTeams = await requestEnterpriseTeams(enterpriseId, 'myteams', query)
    if (hasEnterpriseTeamItems(myTeams)) {
      responses.push(myTeams)
    }
  } catch (error) {
    // Keep the enterprise-wide team list as the strict scan scope.
  }
  return mergeEnterpriseTeamResponses(responses, { primaryOnly: true })
}

export async function fetchEnterpriseTeamContext(baseInfo) {
  return fetchEnterpriseTeams(baseInfo).then(normalizeTeamContext)
}

const normalizeEnterpriseAppComponentsResponse = response => {
  const data = unwrapConsole(response)
  const list = Array.isArray(data)
    ? data
    : data && Array.isArray(data.list)
      ? data.list
      : data && data.bean && Array.isArray(data.bean.list)
        ? data.bean.list
        : []
  return {
    list,
    total: data && (data.total_count || data.total || data.count) ? data.total_count || data.total || data.count : list.length
  }
}

export async function fetchEnterpriseAppComponents(baseInfo, appID, query = {}) {
  const enterpriseId = extractEnterpriseId(baseInfo)
  const normalizedAppID = firstValue([appID])
  if (!enterpriseId || !normalizedAppID) {
    return { list: [], total: 0 }
  }
  if (!isConsoleNumericID(normalizedAppID)) {
    return { list: [], total: 0, skipped_invalid_app_id: true }
  }
  return request(`/console/enterprise/${encodePathPart(enterpriseId)}/app/${encodePathPart(normalizedAppID)}/components`, {
    method: 'get',
    params: {
      page: 1,
      page_size: 1000,
      ...query
    }
  }).then(normalizeEnterpriseAppComponentsResponse)
}

const normalizeConsoleComponentInfoResponse = response => {
  const data = unwrapConsole(response)
  const bean = data && data.bean ? data.bean : data
  return bean && bean.service ? bean.service : bean || {}
}

export async function fetchConsoleComponentInfo(baseInfo, params = {}) {
  const query = getConsoleComponentQuery(baseInfo, params)
  if (!query.team_name || !query.service_alias) {
    return {}
  }
  return request(`${getConsoleComponentPath(baseInfo, params)}/detail`, {
    method: 'get'
  }).then(normalizeConsoleComponentInfoResponse)
}

export async function fetchPlatformReport(baseInfo, options = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/platform`, {
    method: 'get',
    params: refreshParams(options),
    ...withTeamContext(options)
  }).then(unwrap)
}

export async function fetchTeamSummaries(baseInfo, options = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/teams`, {
    method: 'get',
    ...withTeamContext(options)
  }).then(unwrap)
}

export async function fetchSecurityIssues(baseInfo, params = {}, options = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-issues`, {
    method: 'get',
    params,
    ...withTeamContext(options)
  }).then(unwrap)
}

export async function fetchComponentReport(baseInfo, params = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/component`, {
    method: 'get',
    params
  }).then(unwrap)
}

export async function fetchComponentNetworkPolicy(baseInfo, params = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/component/network-policy`, {
    method: 'get',
    params
  }).then(unwrap)
}

export async function updateComponentNetworkPolicy(baseInfo, params = {}, data = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/component/network-policy`, {
    method: 'put',
    params,
    data
  }).then(unwrap)
}

export async function fetchComponentDependencies(baseInfo, params = {}, query = {}) {
  return request(`${getConsoleComponentPath(baseInfo, params)}/dependency`, {
    method: 'get',
    params: {
      page: 1,
      page_size: 200,
      ...query
    }
  }).then(unwrapConsole)
}

export async function fetchComponentReverseDependencies(baseInfo, params = {}, query = {}) {
  return request(`${getConsoleComponentPath(baseInfo, params)}/dependency-list`, {
    method: 'get',
    params: {
      page: 1,
      page_size: 200,
      ...query
    }
  }).then(unwrapConsole)
}

export async function fetchComponentPorts(baseInfo, params = {}) {
  return request(`${getConsoleComponentPath(baseInfo, params)}/ports`, {
    method: 'get'
  }).then(unwrapConsole)
}

export async function fetchAvailableDependencyTargets(baseInfo, params = {}, query = {}) {
  return request(`${getConsoleComponentPath(baseInfo, params)}/un_dependency`, {
    method: 'get',
    params: {
      page: 1,
      page_size: 200,
      ...query
    }
  }).then(unwrapConsole)
}

export async function fetchAvailableDependencySources(baseInfo, params = {}, query = {}) {
  return request(`${getConsoleComponentPath(baseInfo, params)}/dependency-reverse`, {
    method: 'get',
    params: {
      page: 1,
      page_size: 200,
      ...query
    }
  }).then(unwrapConsole)
}

export async function fetchComponentK8sAttributes(baseInfo, params = {}) {
  return request(getConsoleComponentAttributesPath(baseInfo, params), {
    method: 'get'
  }).then(unwrapConsole)
}

export async function createComponentK8sAttribute(baseInfo, params = {}, attribute = {}) {
  return request(getConsoleComponentAttributesPath(baseInfo, params), {
    method: 'post',
    data: { attribute }
  }).then(unwrapConsole)
}

export async function updateComponentK8sAttribute(baseInfo, params = {}, name, attribute = {}) {
  return request(`${getConsoleComponentAttributesPath(baseInfo, params)}/${encodePathPart(name)}`, {
    method: 'put',
    data: { attribute }
  }).then(unwrapConsole)
}

export async function deleteComponentK8sAttribute(baseInfo, params = {}, name) {
  return request(`${getConsoleComponentAttributesPath(baseInfo, params)}/${encodePathPart(name)}`, {
    method: 'delete'
  }).then(unwrapConsole)
}

export async function exportSecurityReport(baseInfo, options = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/export`, {
    method: 'get',
    responseType: 'blob',
    ...withTeamContext(options)
  })
}

export async function startGlobalScan(baseInfo, options = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/scans`, {
    method: 'post',
    data: { scope: 'global' },
    ...withTeamContext(options)
  }).then(unwrap)
}

export async function startComponentScan(baseInfo, params = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/scans`, {
    method: 'post',
    data: {
      scope: 'component',
      team_name: params.team_name,
      region_name: params.region_name,
      service_alias: params.service_alias,
      service_id: params.service_id
    }
  }).then(unwrap)
}

export async function fetchScanHistory(baseInfo) {
  return request(`${getBasePath(baseInfo)}/api/v1/scans`, {
    method: 'get'
  }).then(unwrap)
}

export async function fetchSecurityConfig(baseInfo) {
  const enterpriseId = extractEnterpriseId(baseInfo)
  if (!enterpriseId) {
    throw new Error('enterprise id is required')
  }
  return request(`/console/enterprise/${encodePathPart(enterpriseId)}/login-security-config`, {
    method: 'get'
  }).then(unwrapConsoleBean)
}

export async function updateSecurityConfig(baseInfo, data) {
  const enterpriseId = extractEnterpriseId(baseInfo)
  if (!enterpriseId) {
    throw new Error('enterprise id is required')
  }
  const payload = {
    login_captcha_enabled: !!data.login_captcha_enabled,
    login_limit_enabled: !!data.login_limit_enabled
  }
  const saved = await request(`/console/enterprise/${encodePathPart(enterpriseId)}/login-security-config`, {
    method: 'put',
    data: payload
  }).then(unwrapConsoleBean)
  try {
    await request(`${getBasePath(baseInfo)}/api/v1/config`, {
      method: 'put',
      data: payload
    }).then(unwrap)
    return saved
  } catch (error) {
    return { ...saved, mirror_sync_failed: true }
  }
}
