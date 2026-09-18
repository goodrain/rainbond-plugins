import request from '../utils/request'

/**
 * GPU API 服务
 * Base URL: /api/v1/gpu
 */

/**
 * 获取 GPU 概览信息
 * 获取集群级别的 GPU 资源概览，包括 GPU 节点数、卡数、总显存、平均使用率等统计信息
 *
 * @param {string} regionName - 区域名称
 * @returns {Promise} GPU 概览数据
 * @example
 * {
 *   total_nodes: 3,
 *   total_gpus: 12,
 *   allocated_gpus: 8,
 *   free_gpus: 4,
 *   total_memory: 98304,
 *   allocated_memory: 65536,
 *   free_memory: 32768,
 *   average_utilization: 66.67,
 *   memory_utilization: 66.67,
 *   nodes: [...]
 * }
 */
export async function getGpuOverview(regionName) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/gpu/overview`, {
    method: 'get',
    headers: {
      'X-Region-Name': regionName
    }
  });
}


const getConsoleResponseList = (response) => {
  const data = response?.data || {}
  return (
    data.list ||
    data.bean?.list ||
    data.data?.list ||
    data.data?.bean?.list ||
    []
  )
}

/**
 * 获取 GPU 页面所需的 Rainbond 中文组件元数据。
 * 应用和组件关系只存在于 Console，因此按企业下的应用逐批读取组件，
 * 最终由 service_id 与 GPU API 返回的 Pod 身份关联。
 */
export async function getRainbondGpuMetadata(
  enterpriseId,
  serviceIds = []
) {
  if (!enterpriseId || serviceIds.length === 0) return []

  const appsResponse = await request(
    `/console/enterprise/${enterpriseId}/apps`,
    {
      method: 'get',
      params: { page: 1, page_size: 1000 }
    }
  )
  // service_id 在企业内可唯一定位组件。这里不按区域名称提前过滤，避免
  // 插件宿主传入区域别名时把真实组件排除掉。
  const apps = getConsoleResponseList(appsResponse)
  const components = []
  const pendingServiceIds = new Set(serviceIds)
  const batchSize = 8

  for (let index = 0; index < apps.length; index += batchSize) {
    const batch = apps.slice(index, index + batchSize)
    const batchComponents = await Promise.all(
      batch.map(async (app) => {
        try {
          const response = await request(
            `/console/enterprise/${enterpriseId}/app/${app.ID}/components`,
            {
              method: 'get',
              params: { page: 1, page_size: 1000 }
            }
          )
          return getConsoleResponseList(response)
            .filter((component) =>
              pendingServiceIds.has(component.service_id)
            )
            .map((component) => ({
              ...component,
              application_id: app.ID,
              application_name: app.group_name
            }))
        } catch (error) {
          return []
        }
      })
    )
    batchComponents.forEach((items) => {
      components.push(...items)
      items.forEach((component) =>
        pendingServiceIds.delete(component.service_id)
      )
    })
    if (pendingServiceIds.size === 0) break
  }

  return components
}

/**
 * 获取指定节点的 GPU 详细信息
 *
 * @param {string} regionName - 区域名称
 * @param {string} nodeName - 节点名称
 * @returns {Promise} 节点详细信息
 * @example
 * {
 *   node_name: "gpu-node-1",
 *   node_status: "Ready",
 *   total_gpus: 4,
 *   allocatable_gpus: 4,
 *   allocated_gpus: 3,
 *   gpu_model: "Tesla V100",
 *   total_memory: 32768,
 *   allocated_memory: 24576,
 *   free_memory: 8192,
 *   average_util: 75.0,
 *   gpu_cards: [...]
 * }
 */
export async function getNodeDetail(regionName, nodeName) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/gpu/node/${nodeName}`, {
    method: 'get'
  });
}

/**
 * 获取 GPU 节点列表
 * 从 GPU 概览接口返回的数据中提取节点列表
 * 注意: 这个方法是对 getGpuOverview 的封装，只返回 nodes 字段
 *
 * @param {string} regionName - 区域名称
 * @returns {Promise} GPU 节点列表
 */
export async function getGpuNodeList(regionName) {
  return getGpuOverview(regionName).then(res => {
    if (res && res.data && res.data.nodes) {
      return {
        ...res,
        data: res.data.nodes
      };
    }
    return res;
  });
}

/**
 * 获取集群中可用的 GPU 类型
 * 获取集群中所有可用的 GPU 类型及其容量信息
 *
 * @param {string} regionName - 区域名称
 * @returns {Promise} GPU 类型列表
 * @example
 * {
 *   gpu_types: [
 *     {
 *       resource_name: "nvidia.com/gpu",
 *       vendor_name: "NVIDIA",
 *       total_capacity: 8,
 *       description: "NVIDIA GPU"
 *     }
 *   ],
 *   count: 1
 * }
 */
export async function getGpuTypes(regionName) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/gpu/types`, {
    method: 'get'
  });
}

/**
 * 获取组件的 GPU 资源配置
 * 获取指定组件（Service）的 GPU 配置信息
 *
 * @param {string} regionName - 区域名称
 * @param {string} serviceId - 组件 ID
 * @returns {Promise} GPU 配置信息
 * @example
 * {
 *   id: 1,
 *   service_id: "my-service-id",
 *   gpu_enabled: true,
 *   gpu_count: 2,
 *   gpu_memory: 16384,
 *   gpu_type: "nvidia.com/gpu",
 *   description: "GPU config for my service",
 *   created_by: "admin",
 *   updated_by: "admin",
 *   created_at: "2024-01-01T00:00:00Z",
 *   updated_at: "2024-01-01T00:00:00Z"
 * }
 */
export async function getComponentGpuConfig(regionName, serviceId) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/components/gpu/${serviceId}`, {
    method: 'get'
  });
}

/**
 * 创建组件 GPU 配置
 * 为组件创建 GPU 配置。创建后，当组件的 Deployment/StatefulSet 部署时，系统会自动应用 GPU 资源配置
 *
 * @param {string} regionName - 区域名称
 * @param {Object} data - GPU 配置数据
 * @param {string} data.service_id - 组件 ID（唯一）
 * @param {boolean} [data.gpu_enabled] - 是否启用 GPU，默认 false
 * @param {number} [data.gpu_count] - GPU 卡数量，默认 0
 * @param {number} [data.gpu_memory] - GPU 显存大小（MiB），默认 0
 * @param {string} [data.gpu_type] - GPU 类型（如 nvidia.com/gpu）
 * @param {string} [data.description] - 配置描述
 * @param {string} [data.created_by] - 创建者
 * @returns {Promise} 创建的 GPU 配置信息
 */
export async function createComponentGpuConfig(regionName, data) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/components/gpu`, {
    method: 'post',
    data: data
  });
}

/**
 * 更新组件 GPU 配置
 * 更新指定组件的 GPU 配置。所有字段都是可选的，只更新提供的字段
 *
 * @param {string} regionName - 区域名称
 * @param {string} serviceId - 组件 ID
 * @param {Object} data - GPU 配置数据
 * @param {boolean} [data.gpu_enabled] - 是否启用 GPU
 * @param {number} [data.gpu_count] - GPU 卡数量
 * @param {number} [data.gpu_memory] - GPU 显存大小（MiB）
 * @param {string} [data.gpu_type] - GPU 类型
 * @param {string} [data.description] - 配置描述
 * @param {string} [data.updated_by] - 更新者
 * @returns {Promise} 更新后的 GPU 配置信息
 */
export async function updateComponentGpuConfig(regionName, serviceId, data) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/components/gpu/${serviceId}`, {
    method: 'put',
    data: data
  });
}

/**
 * 删除组件 GPU 配置
 * 删除指定组件的 GPU 配置
 *
 * @param {string} regionName - 区域名称
 * @param {string} serviceId - 组件 ID
 * @returns {Promise} 删除结果
 */
export async function deleteComponentGpuConfig(regionName, serviceId) {
  return request(`/console/regions/${regionName}/backend/plugins/rainbond-gpu/api/v1/components/gpu/${serviceId}`, {
    method: 'delete'
  });
}
