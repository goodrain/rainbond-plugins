import request from '../utils/request'

/**
 * GPU Quota API 服务
 * Base URL: /api/v1/quotas
 *
 * 新版API使用 /quotas/namespace/:namespace 路径格式
 */

/**
 * 创建 GPU 配额
 * 为指定的命名空间创建 GPU 资源配额限制
 *
 * @param {string} regionName - 区域名称
 * @param {Object} data - 配额数据
 * @param {string} data.namespace - Kubernetes 命名空间名称
 * @param {Object} data.quotas - GPU 类型配额限制，key 为 GPU 资源名称
 * @param {string} [data.description] - 配额描述信息
 * @param {string} [data.created_by] - 创建者
 * @returns {Promise} 创建的配额信息
 * @example
 * createQuota('region-1', {
 *   namespace: "team-a",
 *   quotas: {
 *     "nvidia.com/gpu": {
 *       gpu_count: 4,
 *       memory_limit: 32768
 *     }
 *   },
 *   description: "Team A GPU quota",
 *   created_by: "admin"
 * })
 */
export async function createQuota(regionName, data) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas`, {
    method: 'post',
    data: data
  });
}

/**
 * 获取配额列表
 * 获取所有命名空间的 GPU 配额列表
 *
 * @param {string} regionName - 区域名称
 * @param {Object} [params] - 查询参数
 * @param {boolean} [params.enabled] - 过滤启用/禁用的配额
 * @returns {Promise} 配额列表
 * @example
 * getQuotaList('region-1') // 获取所有配额
 * getQuotaList('region-1', { enabled: true }) // 只获取启用的配额
 */
export async function getQuotaList(regionName, params) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas`, {
    method: 'get',
    params: params
  });
}

/**
 * 获取配额使用情况列表
 * 获取所有命名空间的 GPU 配额使用情况
 *
 * @param {string} regionName - 区域名称
 * @returns {Promise} 配额使用情况列表
 */
export async function getQuotaUsageList(regionName) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/usage`, {
    method: 'get'
  });
}

/**
 * 获取 Rainbond 命名空间的配额列表
 * 获取所有带有 app.kubernetes.io/managed-by=rainbond label 的命名空间的配额
 *
 * @param {string} regionName - 区域名称
 * @returns {Promise} Rainbond 命名空间配额列表
 * @example
 * getRainbondQuotaList('region-1')
 */
export async function getRainbondQuotaList(regionName) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/rainbond`, {
    method: 'get'
  });
}

/**
 * 获取指定命名空间的配额
 * 获取特定命名空间的 GPU 配额配置
 *
 * @param {string} regionName - 区域名称
 * @param {string} namespace - 命名空间名称
 * @returns {Promise} 配额信息
 * @example
 * getQuotaByNamespace('region-1', "team-a")
 */
export async function getQuotaByNamespace(regionName, namespace) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/namespace/${namespace}`, {
    method: 'get'
  });
}

/**
 * 更新指定命名空间的配额
 * 更新特定命名空间的 GPU 配额配置
 *
 * @param {string} regionName - 区域名称
 * @param {string} namespace - 命名空间名称
 * @param {Object} data - 更新数据
 * @param {Object} [data.quotas] - GPU 类型配额限制 (不传则不修改)
 * @param {boolean} [data.enabled] - 是否启用配额 (不传则不修改)
 * @param {string} [data.description] - 配额描述 (不传则不修改)
 * @param {string} [data.updated_by] - 更新者
 * @returns {Promise} 更新后的配额信息
 * @example
 * updateQuota('region-1', "team-a", {
 *   quotas: {
 *     "nvidia.com/gpu": {
 *       gpu_count: 6,
 *       memory_limit: 49152
 *     }
 *   },
 *   enabled: true,
 *   description: "Updated Team A GPU quota",
 *   updated_by: "admin"
 * })
 */
export async function updateQuota(regionName, namespace, data) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/namespace/${namespace}`, {
    method: 'put',
    data: data
  });
}

/**
 * 删除指定命名空间的配额
 * 删除特定命名空间的 GPU 配额配置
 *
 * @param {string} regionName - 区域名称
 * @param {string} namespace - 命名空间名称
 * @returns {Promise} 删除结果
 * @example
 * deleteQuota('region-1', "team-a")
 */
export async function deleteQuota(regionName, namespace) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/namespace/${namespace}`, {
    method: 'delete'
  });
}

/**
 * 获取指定命名空间的配额使用情况
 * 获取特定命名空间的 GPU 配额使用情况
 *
 * @param {string} regionName - 区域名称
 * @param {string} namespace - 命名空间名称
 * @returns {Promise} 配额使用情况
 * @example
 * getQuotaUsageByNamespace('region-1', "team-a")
 * // Returns:
 * {
 *   namespace: "team-a",
 *   gpu_type_usage: [
 *     {
 *       resource_name: "nvidia.com/gpu",
 *       gpu_used: 3,
 *       memory_used: 24576,
 *       gpu_limit: 4,
 *       memory_limit: 32768,
 *       gpu_utilization: 75.0,
 *       memory_utilization: 75.0,
 *       is_over_quota: false
 *     }
 *   ],
 *   enabled: true
 * }
 */
export async function getQuotaUsageByNamespace(regionName, namespace) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/quotas/namespace/${namespace}/usage`, {
    method: 'get'
  });
}
