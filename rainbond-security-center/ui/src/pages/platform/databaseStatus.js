const formatDatabaseTime = value => {
  if (!value || typeof value !== 'string' || value.startsWith('0001-')) return '未知'
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '未知'
  return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

const getDatabaseStatusPresentation = (status, loading = false) => {
  const data = status || {}
  const updatedAt = formatDatabaseTime(data.updated_at)
  const meta = {
    available: { label: '已读取', color: 'success' },
    update_due: { label: '待更新', color: 'warning' },
    unavailable: { label: '读取失败', color: 'error' },
    unknown: { label: '未知', color: 'default' }
  }
  const state = loading
    ? { label: '读取中', color: 'processing' }
    : meta[updatedAt === '未知' && data.status === 'available' ? 'unknown' : data.status] || meta.unknown
  return {
    ...state,
    updatedAt,
    downloadedAt: formatDatabaseTime(data.downloaded_at),
    message: data.message || '尚未取得漏洞库更新时间'
  }
}

export { formatDatabaseTime, getDatabaseStatusPresentation }
