import request from '../utils/request'
import pluginData from '../pluginData.json'

// 获取 API 基础路径
// /console/regions/{region}/backend/plugins/{plugin_name}/api/v1
const getApiBasePath = (region) => {
  const pluginName = pluginData.id || 'rainbod-demo'
  return `/console/regions/${region}/backend/plugins/${pluginName}/api/v1`
}

// ==================== 源码扫描 API ====================

// 开启代码扫描
// | 参数名         | 类型   | 必填 | 说明     |
// | -------------- | ------ | ---- | -------- |
// | region         | string | 是   | 区域     |
// | component_id   | string | 是   | 组件ID   |
// | component_name | string | 是   | 组件名称 |
export async function enableSourceScan(region, data) {
  return request(`${getApiBasePath(region)}/components`, {
    method: 'post',
    data: data
  });
}

// 关闭代码扫描
// | 参数名       | 类型   | 必填 | 说明   |
// | ------------ | ------ | ---- | ------ |
// | region       | string | 是   | 区域   |
// | component_id | string | 是   | 组件ID |
export async function disableSourceScan(region, componentId) {
  return request(`${getApiBasePath(region)}/components/${componentId}`, {
    method: 'delete'
  });
}

// 获取扫描状态
// | 参数名       | 类型   | 必填 | 说明   |
// | ------------ | ------ | ---- | ------ |
// | region       | string | 是   | 区域   |
// | component_id | string | 是   | 组件ID |
// 返回: enabled, status, status_desc, quality_conditions
export async function getSourceScanStatus(region, componentId) {
  return request(`${getApiBasePath(region)}/components/${componentId}/status`, {
    method: 'get'
  });
}

// 获取检测报告
// | 参数名       | 类型   | 必填 | 默认值 | 说明     |
// | ------------ | ------ | ---- | ------ | -------- |
// | region       | string | 是   | -      | 区域     |
// | component_id | string | 是   | -      | 组件ID   |
// | page         | int    | 否   | 1      | 页码     |
// | page_size    | int    | 否   | 20     | 每页数量 |
// 返回: quality_overview, issue_details, last_scan_time
export async function getSourceScanReport(region, componentId, params = {}) {
  return request(`${getApiBasePath(region)}/components/${componentId}/report`, {
    method: 'get',
    params: {
      page: params.page || 1,
      page_size: params.pageSize || 20
    }
  });
}