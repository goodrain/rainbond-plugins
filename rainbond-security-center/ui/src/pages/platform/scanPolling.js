const SCAN_POLL_INTERVAL_MS = 5000
const SCAN_POLL_TIMEOUT_MS = 10 * 60 * 1000
const SCAN_SETTLE_STABLE_CHECKS = 3

const getScanFinishedAt = report => {
  return report && report.scan_trust ? report.scan_trust.last_finished_at || '' : ''
}

const isScanReportInProgress = report => {
  const status = report && report.scan_trust ? String(report.scan_trust.status || '').trim() : ''
  return status === '扫描中' || status === 'running' || status === 'scanning'
}

const isScanReportCompleted = report => {
  const status = report && report.scan_trust ? String(report.scan_trust.status || '').trim().toLowerCase() : ''
  return status === '已完成' || status === 'completed' || status === 'complete' || status === 'succeeded'
}

const getScanProgressStartText = startedAt => {
  return startedAt ? `开始时间：${startedAt}` : '正在跟踪已有扫描'
}

const getReportSignature = report => {
  if (!report) {
    return ''
  }
  const summary = report.summary || {}
  return [
    getScanFinishedAt(report),
    report.score,
    summary.total,
    summary.critical,
    summary.high,
    summary.medium,
    summary.low,
    report.covered_images,
    report.covered_services,
    report.affected_teams
  ].join('|')
}

const countIssuesByType = (report, issueType) => {
  const issues = report && Array.isArray(report.issues) ? report.issues : []
  return issues.filter(item => item && item.issue_type === issueType).length
}

const createScanBaseline = report => ({
  finishedAt: getScanFinishedAt(report),
  signature: getReportSignature(report),
  imageIssueCount: countIssuesByType(report, 'image'),
  inProgress: isScanReportInProgress(report)
})

const hasFreshScanReport = (baseline, report) => {
  if (!report || !report.scan_trust) {
    return false
  }
  const finishedAt = getScanFinishedAt(report)
  if (!finishedAt) {
    return false
  }
  if (baseline && baseline.imageIssueCount > 0 && countIssuesByType(report, 'image') === 0) {
    return false
  }
  if (baseline && baseline.inProgress && isScanReportCompleted(report)) {
    return true
  }
  if (!baseline || !baseline.finishedAt) {
    return true
  }
  if (finishedAt !== baseline.finishedAt) {
    return true
  }
  return getReportSignature(report) !== baseline.signature
}

const createScanSettleState = (previousState, baseline, report) => {
  if (!hasFreshScanReport(baseline, report)) {
    return {
      signature: '',
      stableCount: 0,
      report: null,
      complete: false
    }
  }
  const signature = getReportSignature(report)
  const stableCount = previousState && previousState.signature === signature
    ? (previousState.stableCount || 0) + 1
    : 1
  return {
    signature,
    stableCount,
    report,
    complete:
      isScanReportCompleted(report) ||
      (!isScanReportInProgress(report) && stableCount >= SCAN_SETTLE_STABLE_CHECKS)
  }
}

const scanPolling = {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport,
  isScanReportInProgress,
  createScanSettleState,
  getScanProgressStartText
}

export {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport,
  isScanReportInProgress,
  createScanSettleState,
  getScanProgressStartText
}

export default scanPolling
