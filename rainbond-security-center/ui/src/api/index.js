import request from '../utils/request'
import pluginData from '../pluginData.json'

const getRegionName = baseInfo => {
  if (baseInfo && baseInfo.regionName) {
    return baseInfo.regionName
  }
  if (baseInfo && baseInfo.region_name) {
    return baseInfo.region_name
  }
  const hash = window.location.hash || ''
  const searchParams = new URLSearchParams(hash.split('?')[1] || '')
  return searchParams.get('regionName') || 'rainbond'
}

const getBasePath = baseInfo => {
  return `/console/regions/${getRegionName(baseInfo)}/backend/plugins/${pluginData.id}`
}

const unwrap = response => {
  const payload = response && response.data ? response.data : {}
  return payload.data || payload
}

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
