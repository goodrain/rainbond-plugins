const SCAN_POLL_INTERVAL_MS = 5000
const SCAN_POLL_TIMEOUT_MS = 10 * 60 * 1000

const getScanFinishedAt = report => {
  return report && report.scan_trust ? report.scan_trust.last_finished_at || '' : ''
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
  imageIssueCount: countIssuesByType(report, 'image')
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
  if (!baseline || !baseline.finishedAt) {
    return true
  }
  if (finishedAt !== baseline.finishedAt) {
    return true
  }
  return getReportSignature(report) !== baseline.signature
}

const scanPolling = {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport
}

export {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport
}

export default scanPolling
