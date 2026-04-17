import pluginData from '../pluginData.json'

const getRegionFromHash = () => {
  const hash = window.location.hash || ''
  const searchParams = new URLSearchParams(hash.split('?')[1] || '')
  return searchParams.get('regionName') || ''
}

export const getRegionName = (baseInfo = {}) => {
  return (
    baseInfo?.region_name ||
    baseInfo?.globalUtile?.getCurrRegionName?.() ||
    getRegionFromHash() ||
    'rainbond'
  )
}

export const getBasePath = (baseInfo = {}) => {
  return `/console/regions/${getRegionName(baseInfo)}/backend/plugins/${pluginData.id}`
}
