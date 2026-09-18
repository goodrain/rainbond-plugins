import request, { getRequestContextRegionName } from '../utils/request'
import pluginData from '../pluginData.json'

// 从地址栏获取 regionName 参数
const getRegionID = () => {
  const hash = window.location.hash
  const searchParams = new URLSearchParams(hash.split('?')[1] || '')
  return searchParams.get('regionName') || getRequestContextRegionName() || 'rainbond'
}

// 基础路径配置
const getBasePath = () => {
  const pluginName = pluginData.id
  const regionID = getRegionID()
  return `/console/regions/${regionID}/backend/plugins/${pluginName}`
}

const getCopilotBasePath = () => {
  return `${getAgentApiBasePath()}/copilot`
}

const getAgentApiBasePath = () => {
  const regionID = getRegionID()
  if (!regionID) {
    return '/api/v1'
  }
  return `/console/regions/${regionID}/backend/plugins/rainbond-agent/api/v1`
}

const getKubernetesBasePath = () => {
  return `${getAgentApiBasePath()}/kubernetes`
}

const getConsoleRegionBasePath = (enterpriseId, regionName) => {
  const regionID = regionName || getRegionID()
  return `/console/enterprise/${enterpriseId}/regions/${regionID}`
}

export async function queryEnterpriseLicense(enterpriseId) {
  return request(`/console/enterprise/${enterpriseId}/licenses`, {
    method: 'get',
  })
}

// ==================== DEMO API ====================

/**
 * 创建 demo api
 * @param {Object} data - 存储配置
 */
export async function createStorage(data) {
  return request(`${getBasePath()}/demo/demostorages`, {
    method: 'post',
    data,
  })
}

export async function queryOperationRecords(params = {}) {
  return request(`${getCopilotBasePath()}/operation-records`, {
    method: 'get',
    params,
  })
}

export async function getOperationRecordDetail(operationId) {
  return request(`${getCopilotBasePath()}/operation-records/${encodeURIComponent(operationId)}`, {
    method: 'get',
  })
}

export async function queryScheduledTasks(params = {}) {
  return request(`${getCopilotBasePath()}/scheduled-tasks`, {
    method: 'get',
    params,
  })
}

export async function createScheduledTask(data) {
  return request(`${getCopilotBasePath()}/scheduled-tasks`, {
    method: 'post',
    data,
  })
}

export async function updateScheduledTask(taskId, data) {
  return request(`${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}`, {
    method: 'put',
    data,
  })
}

export async function deleteScheduledTask(taskId) {
  return request(`${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}`, {
    method: 'delete',
  })
}

export async function setScheduledTaskEnabled(taskId, enabled) {
  return request(
    `${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}/${enabled ? 'enable' : 'disable'}`,
    {
      method: 'post',
    }
  )
}

export async function testScheduledTask(taskId) {
  return request(`${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}/test`, {
    method: 'post',
  })
}

export async function getScheduledTaskNotificationReadiness(taskId) {
  return request(
    `${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}/notification-readiness`,
    {
      method: 'get',
    }
  )
}

export async function queryScheduledTaskRuns(taskId, params = {}) {
  return request(`${getCopilotBasePath()}/scheduled-tasks/${encodeURIComponent(taskId)}/runs`, {
    method: 'get',
    params,
  })
}

export async function getScheduledTaskRun(taskRunId) {
  return request(`${getCopilotBasePath()}/scheduled-task-runs/${encodeURIComponent(taskRunId)}`, {
    method: 'get',
  })
}

export async function queryScheduledTaskRunEvents(taskRunId, params = {}) {
  return request(`${getCopilotBasePath()}/scheduled-task-runs/${encodeURIComponent(taskRunId)}/events`, {
    method: 'get',
    params,
  })
}

export async function createScheduledTaskRunHandoff(taskRunId) {
  return request(`${getCopilotBasePath()}/scheduled-task-runs/${encodeURIComponent(taskRunId)}/handoff`, {
    method: 'post',
  })
}

export async function decideApproval(approvalId, data) {
  return request(`${getCopilotBasePath()}/approvals/${encodeURIComponent(approvalId)}/decisions`, {
    method: 'post',
    data,
  })
}

export async function createFeishuBindingCode(data = {}) {
  return request(`${getAgentApiBasePath()}/integrations/feishu/binding-invitations`, {
    method: 'post',
    data,
  })
}

export async function queryFeishuEligibleUsers(enterpriseId, params = {}) {
  return request(`/console/enterprise/${encodeURIComponent(enterpriseId)}/agent/feishu/eligible-users`, {
    method: 'get',
    params,
  })
}

export async function queryFeishuGroups() {
  return request(`${getAgentApiBasePath()}/integrations/feishu/groups`, {
    method: 'get',
  })
}

export async function updateFeishuGroup(policyId, data) {
  const action = data.status === 'disabled' ? 'disable' : 'enable'
  return request(`${getAgentApiBasePath()}/integrations/feishu/groups/${encodeURIComponent(policyId)}/${action}`, {
    method: 'post',
    data: action === 'disable' ? {} : { user_ids: data.member_user_ids, expires_at: data.expires_at },
  })
}

export async function deleteFeishuGroup(policyId) {
  return request(`${getAgentApiBasePath()}/integrations/feishu/groups/${encodeURIComponent(policyId)}`, {
    method: 'delete',
  })
}

export async function queryFeishuBindings() {
  return request(`${getAgentApiBasePath()}/integrations/feishu/bindings`, {
    method: 'get',
  })
}

export async function deleteFeishuBinding(bindingId) {
  return request(
    `${getAgentApiBasePath()}/integrations/feishu/bindings/${encodeURIComponent(bindingId)}`,
    {
      method: 'delete',
    }
  )
}

export async function queryFeishuStatus() {
  return request(`${getAgentApiBasePath()}/integrations/feishu/status`, {
    method: 'get',
  })
}

export async function queryFeishuConfig() {
  return request(`${getAgentApiBasePath()}/integrations/feishu/config`, {
    method: 'get',
  })
}

export async function updateFeishuConfig(data) {
  return request(`${getAgentApiBasePath()}/integrations/feishu/config`, {
    method: 'put',
    data,
  })
}

export async function testFeishuConfig(data) {
  return request(`${getAgentApiBasePath()}/integrations/feishu/config/test`, {
    method: 'post',
    data,
  })
}

export async function queryKubernetesCredentials(params = {}) {
  return request(`${getKubernetesBasePath()}/credentials`, {
    method: 'get',
    params,
  })
}

export async function queryKubernetesCredentialEncryptionStatus() {
  return request(`${getKubernetesBasePath()}/credentials/encryption/status`, {
    method: 'get',
  })
}

export async function queryAgentCredentialEncryptionKey(enterpriseId, regionName) {
  return request(`${getConsoleRegionBasePath(enterpriseId, regionName)}/agent-kubernetes/encryption-key`, {
    method: 'get',
  })
}

export async function ensureAgentCredentialEncryptionKey(enterpriseId, regionName) {
  return request(`${getConsoleRegionBasePath(enterpriseId, regionName)}/agent-kubernetes/encryption-key`, {
    method: 'post',
    data: { confirm_create: true },
  })
}

export async function importKubernetesCredential(data) {
  return request(`${getKubernetesBasePath()}/credentials/import`, {
    method: 'post',
    data,
  })
}

export async function bootstrapRegionKubernetesCredential(enterpriseId, regionName, data = {}) {
  return request(`${getConsoleRegionBasePath(enterpriseId, regionName)}/agent-kubernetes/bootstrap`, {
    method: 'post',
    data,
  })
}

export async function validateKubernetesCredential(credentialId) {
  return request(`${getKubernetesBasePath()}/credentials/${encodeURIComponent(credentialId)}/validate`, {
    method: 'post',
  })
}

export async function deleteKubernetesCredential(credentialId) {
  return request(`${getKubernetesBasePath()}/credentials/${encodeURIComponent(credentialId)}`, {
    method: 'delete',
  })
}
