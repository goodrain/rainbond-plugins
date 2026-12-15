function extractLokiErrorDetail(error) {
  const responseData = error?.response?.data
  if (!responseData || typeof responseData !== 'object') {
    return ''
  }

  const candidates = [
    responseData?.results?.A?.error,
    responseData?.results?.['log-volume-A']?.error,
    responseData?.msg_show,
    responseData?.message,
    responseData?.error,
  ]

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().slice(0, 160)
    }
  }

  return ''
}

function formatLokiQueryError(error, { isLogql = false } = {}) {
  const messageText = String(error?.message || '')
  const isTimeout =
    error?.code === 'ECONNABORTED' ||
    /timeout/i.test(messageText) ||
    error?.response?.status === 504

  if (isTimeout) {
    return '日志查询超时，请缩小时间范围或增加过滤条件后重试'
  }

  const detail = extractLokiErrorDetail(error)
  if (detail) {
    return isLogql ? `查询执行失败：${detail}` : `日志查询失败：${detail}`
  }

  return isLogql
    ? '查询执行失败，请检查 LogQL 语句后重试'
    : '日志查询失败，请稍后重试'
}

module.exports = {
  extractLokiErrorDetail,
  formatLokiQueryError,
}
