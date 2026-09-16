import request from '../utils/request'
import pluginData from '../pluginData.json'

// 从地址栏获取 regionName 参数
const getRegionID = () => {
  const hash = window.location.hash
  const searchParams = new URLSearchParams(hash.split('?')[1] || '')
  return searchParams.get('regionName') || 'rainbond'
}

// 基础路径配置
const getBasePath = () => {
  const pluginName = pluginData.id
  const regionID = getRegionID()
  return `/console/regions/${regionID}/backend/plugins/${pluginName}`
}

// ==================== 存储管理 API ====================

/**
 * 创建 S3 存储配置
 * @param {Object} data - 存储配置
 * @param {string} data.storage_name - 存储名称
 * @param {string} data.endpoint - S3 端点地址
 * @param {string} data.bucket - 存储桶名称
 * @param {string} data.access_key - 访问密钥
 * @param {string} data.secret_key - 密钥
 * @param {string} [data.region] - 区域，默认 us-east-1
 * @param {boolean} [data.is_default] - 是否设为默认存储
 */
export async function createStorage(data) {
  return request(`${getBasePath()}/api/storages`, {
    method: 'post',
    data,
  })
}

/**
 * 获取存储配置列表
 * @param {Object} [params] - 查询参数
 * @param {string} [params.is_system] - 存储类型：system(本地存储) / user(S3存储)
 */
export async function getStorageList(params) {
  return request(`${getBasePath()}/api/storages`, {
    method: 'get',
    params,
  })
}

/**
 * 获取单个存储配置
 * @param {number} id - 存储配置 ID
 */
export async function getStorageDetail(id) {
  return request(`${getBasePath()}/api/storages/${id}`, {
    method: 'get',
  })
}

/**
 * 更新存储配置
 * @param {number} id - 存储配置 ID
 * @param {Object} data - 更新数据
 */
export async function updateStorage(id, data) {
  return request(`${getBasePath()}/api/storages/${id}`, {
    method: 'put',
    data,
  })
}

/**
 * 删除存储配置
 * @param {number} id - 存储配置 ID
 */
export async function deleteStorage(id) {
  return request(`${getBasePath()}/api/storages/${id}`, {
    method: 'delete',
  })
}

/**
 * 测试 S3 连接
 * @param {number} id - 存储配置 ID
 */
export async function testStorageConnection(id) {
  return request(`${getBasePath()}/api/storages/${id}/test`, {
    method: 'post',
  })
}

/**
 * 重建 S3 索引文件
 * @param {number} id - 存储配置 ID
 */
export async function rebuildStorageIndex(id) {
  return request(`${getBasePath()}/api/storages/${id}/rebuild-index`, {
    method: 'post',
  })
}

// ==================== 备份管理 API ====================

/**
 * 创建备份任务
 * @param {Object} data - 备份配置
 * @param {string} data.backup_name - 备份名称
 * @param {string} data.storage_id - 存储配置 ID
 */
export async function createBackup(data) {
  return request(`${getBasePath()}/api/backups`, {
    method: 'post',
    data: {
      ...data,
      region_id: getRegionID()
    },
  })
}

/**
 * 获取上传备份文件的地址
 * @returns {string} 上传地址
 */
export function uploadBackup() {
  return `${getBasePath()}/api/backups/upload`
}

/**
 * 获取备份列表
 * @param {Object} [params] - 查询参数
 * @param {string} [params.source_type] - 来源类型：s3/upload
 * @param {number} [params.offset] - 偏移量，默认 0
 * @param {number} [params.limit] - 每页数量，默认 20
 */
export async function getBackupList(params) {
  return request(`${getBasePath()}/api/backups`, {
    method: 'get',
    params,
  })
}

/**
 * 获取备份详情
 * @param {number} id - 备份记录 ID
 */
export async function getBackupDetail(id) {
  return request(`${getBasePath()}/api/backups/${id}`, {
    method: 'get',
  })
}

/**
 * 获取备份日志
 * @param {number} id - 备份记录 ID
 */
export async function getBackupLogs(id) {
  return request(`${getBasePath()}/api/backups/${id}/logs`, {
    method: 'get',
  })
}

/**
 * 下载备份文件
 * @param {number} id - 备份记录 ID
 */
export function getBackupDownloadUrl(id) {
  return `${getBasePath()}/api/backups/${id}/download`
}

/**
 * 删除备份
 * @param {number} id - 备份记录 ID
 */
export async function deleteBackup(id) {
  return request(`${getBasePath()}/api/backups/${id}`, {
    method: 'delete',
  })
}

// ==================== 恢复管理 API ====================

/**
 * 创建恢复任务
 * @param {Object} data - 恢复配置
 * @param {string} data.backup_id - 备份 ID
 * @param {string} data.target_region_id - 目标集群 ID
 * @param {string} [data.target_cluster_info] - 目标集群描述信息
 */
export async function createRestore(data) {
  return request(`${getBasePath()}/api/restores`, {
    method: 'post',
    data:{
      backup_id: data.backup_id,
      target_region_id: getRegionID()
    },
  })
}

/**
 * 获取恢复任务列表
 * @param {Object} [params] - 查询参数
 * @param {number} [params.offset] - 偏移量，默认 0
 * @param {number} [params.limit] - 每页数量，默认 20
 */
export async function getRestoreList(params) {
  return request(`${getBasePath()}/api/restores`, {
    method: 'get',
    params,
  })
}

/**
 * 获取 S3 存储中的备份列表
 * @param {string} storage_id - 存储配置 ID
 */
export async function getRestoreBackups(storage_id) {
  return request(`${getBasePath()}/api/restores/backups`, {
    method: 'get',
    params: { storage_id },
  })
}

/**
 * 获取恢复任务详情
 * @param {number} id - 恢复任务 ID
 */
export async function getRestoreDetail(id) {
  return request(`${getBasePath()}/api/restores/${id}`, {
    method: 'get',
  })
}

/**
 * 获取恢复任务日志
 * @param {number} id - 恢复任务 ID
 */
export async function getRestoreLogs(id) {
  return request(`${getBasePath()}/api/restores/${id}/logs`, {
    method: 'get',
  })
}

// ==================== 定时备份 API ====================

/**
 * 创建定时备份配置
 * @param {Object} data - 定时配置
 * @param {string} data.storage_id - 存储配置 ID
 * @param {string} data.cron_expr - Cron 表达式（6位格式：秒 分 时 日 月 周）
 */
export async function createSchedule(data) {
  return request(`${getBasePath()}/api/schedule`, {
    method: 'post',
    data,
  })
}

/**
 * 获取定时备份配置
 */
export async function getSchedule() {
  return request(`${getBasePath()}/api/schedule`, {
    method: 'get',
  })
}

/**
 * 更新定时备份配置
 * @param {Object} data - 更新数据
 * @param {string} data.storage_id - 存储配置 ID
 * @param {string} data.cron_expr - Cron 表达式
 * @param {boolean} [data.enabled] - 是否启用
 */
export async function updateSchedule(data) {
  return request(`${getBasePath()}/api/schedule`, {
    method: 'put',
    data,
  })
}

/**
 * 删除定时备份配置
 */
export async function deleteSchedule() {
  return request(`${getBasePath()}/api/schedule`, {
    method: 'delete',
  })
}
