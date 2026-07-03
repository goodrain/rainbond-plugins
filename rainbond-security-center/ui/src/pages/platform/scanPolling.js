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

const createScanBaseline = report => ({
  finishedAt: getScanFinishedAt(report),
  signature: getReportSignature(report)
})

const hasFreshScanReport = (baseline, report) => {
  if (!report || !report.scan_trust) {
    return false
  }
  const finishedAt = getScanFinishedAt(report)
  if (!finishedAt) {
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

module.exports = {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport
}
