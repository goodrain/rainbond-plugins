import request from '../utils/request'
import pluginData from '../pluginData.json'

const LOGS_PLUGIN_ID = 'rainbond-enterprise-logs'
const LOGS_DATASOURCE_UID = 'P8E80F9AEF21F6940'

// 从地址栏获取 regionName 参数
const getRegionID = () => {
  // 先检查普通查询字符串（?regionName=local）
  let params = new URLSearchParams(window.location.search)
  let regionName = params.get('regionName')

  // 如果普通查询字符串中没有，再检查 hash 中的查询字符串（#?regionName=local）
  if (!regionName) {
    const hash = window.location.hash
    params = new URLSearchParams(hash.split('?')[1] || '')
    regionName = params.get('regionName')
  }

  return regionName || 'rainbond'
}

// 基础路径配置
const getBasePath = () => {
  const pluginName = pluginData.id
  const regionID = getRegionID()
  return `/console/regions/${regionID}/backend/plugins/${pluginName}`
}

const getLogsLabelBasePath = () => {
  const regionID = getRegionID()
  return `/console/regions/${regionID}/proxy/plugins/${LOGS_PLUGIN_ID}/api/datasources/uid/${LOGS_DATASOURCE_UID}/resources/label`
}

const getLogsQueryPath = () => {
  const regionID = getRegionID()
  return `/console/regions/${regionID}/proxy/plugins/${LOGS_PLUGIN_ID}/api/ds/query`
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

export async function queryLabelValues(label, { start, end, query }) {
  return request(`${getLogsLabelBasePath()}/${encodeURIComponent(label)}/values`, {
    method: 'get',
    params: {
      start,
      end,
      ...(query ? { query } : {}),
    },
  })
}

export async function queryLogsVolume(data, { dsType = 'loki', requestId = 'explore_0sv_1' } = {}) {
  return request(getLogsQueryPath(), {
    method: 'post',
    params: {
      ds_type: dsType,
      requestId,
    },
    data,
  })
}
