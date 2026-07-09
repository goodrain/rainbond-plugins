import request from '../utils/request'
import pluginData from '../pluginData.json'
import { unwrapConsolePayload } from './consoleResponse'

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

export async function fetchPlatformReport(baseInfo) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/platform`, {
    method: 'get'
  }).then(unwrap)
}

export async function fetchTeamSummaries(baseInfo) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/teams`, {
    method: 'get'
  }).then(unwrap)
}

export async function fetchSecurityIssues(baseInfo, params = {}) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-issues`, {
    method: 'get',
    params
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

export async function exportSecurityReport(baseInfo) {
  return request(`${getBasePath(baseInfo)}/api/v1/security-reports/export`, {
    method: 'get',
    responseType: 'blob'
  })
}

export async function startGlobalScan(baseInfo) {
  return request(`${getBasePath(baseInfo)}/api/v1/scans`, {
    method: 'post',
    data: { scope: 'global' }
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
  return request(`${getBasePath(baseInfo)}/api/v1/config`, {
    method: 'get'
  }).then(unwrap)
}

export async function updateSecurityConfig(baseInfo, data) {
  return request(`${getBasePath(baseInfo)}/api/v1/config`, {
    method: 'put',
    data
  }).then(unwrap)
}
