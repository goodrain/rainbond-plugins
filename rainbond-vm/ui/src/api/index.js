import request from '../utils/request'
import { getBasePath } from '../utils/basePath'

const unwrap = (response) => {
  return response?.data?.data || {}
}

export async function fetchInstallStatus(baseInfo) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/install/status`, {
    method: 'get',
  })
  return unwrap(response)
}

export async function fetchKubeVirtConfig(baseInfo) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/kubevirt/config`, {
    method: 'get',
  })
  return unwrap(response)
}

export async function updateKubeVirtConfig(baseInfo, data) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/kubevirt/config`, {
    method: 'put',
    data,
  })
  return unwrap(response)
}

export async function fetchVMMonitorRange(baseInfo, params) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/vm/monitor/query_range`, {
    method: 'get',
    params,
  })
  return unwrap(response)
}
