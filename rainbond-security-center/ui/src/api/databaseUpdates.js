import request from '../utils/request'
import pluginData from '../pluginData.json'
import Cookies from 'js-cookie'

const getRegion = baseInfo => {
  if (baseInfo && (baseInfo.regionName || baseInfo.region_name)) return baseInfo.regionName || baseInfo.region_name
  const location = typeof window === 'undefined' ? {} : window.location || {}
  const query = [(location.search || '').replace(/^\?/, ''), (location.hash || '').split('?').slice(1).join('?')].filter(Boolean).join('&')
  const params = new URLSearchParams(query)
  return params.get('regionName') || params.get('region_name') || 'rainbond'
}
const basePath = baseInfo => `/console/regions/${encodeURIComponent(getRegion(baseInfo))}/backend/plugins/${pluginData.id}/api/v1/database-updates`

const unwrap = response => {
  const payload = response && response.data ? response.data : {}
  if (Number(payload.code) >= 400) throw new Error(payload.message || '漏洞库操作失败')
  return payload.data || payload
}
const call = (baseInfo, path, options = {}) => request(`${basePath(baseInfo)}${path}`, options).then(unwrap)
export const fetchDatabaseUpdates = baseInfo => call(baseInfo, '', { method: 'get' })
export const fetchOnlineDatabasePackage = baseInfo => call(baseInfo, '/online', { method: 'post' })
export const initializeDatabasePackage = baseInfo => call(baseInfo, '/initialize', { method: 'post' })
export const applyDatabasePackage = baseInfo => call(baseInfo, '/apply', { method: 'post' })
export const cancelDatabaseUpload = baseInfo => call(baseInfo, '/uploads', { method: 'delete' })
export async function uploadDatabasePackage(baseInfo, file, onProgress = () => {}) {
  if (!file || !file.size || !file.name.toLowerCase().endsWith('.tar')) throw new Error('请选择漏洞库 .tar 更新包')
  let state = await call(baseInfo, '/uploads', { method: 'post' })
  try {
    const chunkSize = Math.min(state.max_chunk_bytes || 4 * 1024 * 1024, 4 * 1024 * 1024)
    for (let offset = 0; offset < file.size;) {
      const end = Math.min(offset + chunkSize, file.size)
      state = await call(baseInfo, `/uploads/${encodeURIComponent(state.upload_id)}?offset=${offset}`, {
        method: 'put', data: file.slice(offset, end), headers: { 'Content-Type': 'application/octet-stream' }, timeout: 60000
      })
      offset = state.offset
      if (offset !== end) throw new Error('上传进度异常，请重新上传')
      onProgress(Math.round(offset / file.size * 100))
    }
    return await call(baseInfo, `/uploads/${encodeURIComponent(state.upload_id)}/complete`, { method: 'post' })
  } catch (error) {
    await cancelDatabaseUpload(baseInfo).catch(() => {})
    throw error
  }
}
export async function downloadDatabasePackage(baseInfo) {
  // Stream multi-GB bundles directly to disk where the browser supports it.
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({ suggestedName: 'rainbond-security-database.tar', types: [{ description: '漏洞库更新包', accept: { 'application/x-tar': ['.tar'] } }] })
    const response = await fetch(`${basePath(baseInfo)}/package`, { headers: { Authorization: `GRJWT ${Cookies.get('token')}` }, credentials: 'same-origin' })
    if (!response.ok || !response.body) throw new Error('更新包下载失败，请刷新状态后重试')
    const file = await handle.createWritable()
    await response.body.pipeTo(file)
    return
  }
  const response = await request(`${basePath(baseInfo)}/package`, { method: 'get', responseType: 'blob', timeout: 30 * 60 * 1000 })
  const url = URL.createObjectURL(response.data)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'rainbond-security-database.tar'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
