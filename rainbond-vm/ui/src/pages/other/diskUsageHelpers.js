function getLatestPointValue(series) {
  const points = [...(series && series.points ? series.points : [])].sort((left, right) => left[0] - right[0])
  const latestPoint = points[points.length - 1]
  return latestPoint ? Number(latestPoint[1] || 0) : null
}

function buildSeriesName(series, fallbackName = '') {
  const rawName = typeof (series && series.name) === 'string' ? series.name.trim() : ''
  return rawName || fallbackName
}

function buildLatestValueMap(series = [], fallbackName = '') {
  return (series || []).reduce((map, item) => {
    map[buildSeriesName(item, fallbackName)] = getLatestPointValue(item)
    return map
  }, {})
}

function clampDiskPercent(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return null
  }
  return Math.max(0, Math.min(100, number))
}

function deriveTotalBytes(used, percent) {
  const safeUsed = Number(used)
  const safePercent = clampDiskPercent(percent)
  if (!Number.isFinite(safeUsed) || safeUsed < 0 || safePercent === null || safePercent <= 0) {
    return null
  }
  return safeUsed / (safePercent / 100)
}

function buildDiskUsageRows({ percentSeries = [], usedSeries = [], fallbackName = '' } = {}) {
  const percentMap = buildLatestValueMap(percentSeries, fallbackName)
  const usedMap = buildLatestValueMap(usedSeries, fallbackName)
  const diskNames = Array.from(
    new Set([
      ...percentSeries.map(item => buildSeriesName(item, fallbackName)),
      ...usedSeries.map(item => buildSeriesName(item, fallbackName)),
    ])
  )

  return diskNames
    .map(name => {
      const percent = percentMap[name]
      const used = usedMap[name]
      const displayPercent = clampDiskPercent(percent)
      return {
        name,
        percent,
        used,
        displayPercent,
        total: deriveTotalBytes(used, displayPercent),
      }
    })
    .filter(item => item.percent !== null || item.used !== null)
}

module.exports = {
  buildDiskUsageRows,
  clampDiskPercent,
  deriveTotalBytes,
  getLatestPointValue,
}
