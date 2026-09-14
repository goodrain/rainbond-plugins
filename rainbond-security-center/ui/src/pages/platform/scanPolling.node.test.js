const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadScanPolling = () => {
  const filename = path.join(__dirname, 'scanPolling.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*/g, '')
    .replace(/export\s+default\s+\w+\s*/g, '')
  const sandbox = {
    module: { exports: {} },
    exports: {}
  }
  const script = new vm.Script(
    `${source}
module.exports = { createScanBaseline, hasFreshScanReport, isScanReportInProgress, createScanSettleState, getScanProgressStartText }`,
    { filename }
  )
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  createScanBaseline,
  hasFreshScanReport,
  isScanReportInProgress,
  createScanSettleState,
  getScanProgressStartText
} = loadScanPolling()

const report = overrides => ({
  score: 80,
  summary: {
    total: 3,
    critical: 1,
    high: 1,
    medium: 1,
    low: 0
  },
  covered_images: 2,
  covered_services: 2,
  affected_teams: 1,
  scan_trust: {
    last_finished_at: '2026-07-03 10:00:00'
  },
  issues: [
    {
      id: 'CVE-2026-0001',
      issue_type: 'image'
    },
    {
      id: 'KSV-001',
      issue_type: 'runtime'
    }
  ],
  ...overrides
})

const baseline = createScanBaseline(report())

assert.strictEqual(isScanReportInProgress(report({ scan_trust: { status: '扫描中' } })), true)
assert.strictEqual(isScanReportInProgress(report({ scan_trust: { status: 'running' } })), true)
assert.strictEqual(isScanReportInProgress(report({ scan_trust: { status: '已完成' } })), false)
assert.strictEqual(isScanReportInProgress(report({ scan_trust: { status: '' } })), false)
assert.strictEqual(isScanReportInProgress(null), false)

assert.strictEqual(hasFreshScanReport(baseline, report()), false)
assert.strictEqual(
  hasFreshScanReport(baseline, report({ scan_trust: { last_finished_at: '2026-07-03 10:05:00' } })),
  true
)
assert.strictEqual(hasFreshScanReport(baseline, report({ score: 75 })), true)
assert.strictEqual(hasFreshScanReport(baseline, report({ scan_trust: { last_finished_at: '' } })), false)
assert.strictEqual(hasFreshScanReport(baseline, null), false)
assert.strictEqual(
  hasFreshScanReport(
    baseline,
    report({
      scan_trust: { last_finished_at: '2026-07-03 10:05:00' },
      issues: [
        {
          id: 'KSV-001',
          issue_type: 'runtime'
        }
      ]
    })
  ),
  false
)

const partialReport = report({
  score: 92,
  summary: {
    total: 10,
    critical: 0,
    high: 1,
    medium: 9,
    low: 0
  },
  scan_trust: { last_finished_at: '2026-07-03 10:05:00' }
})
const finalReport = report({
  score: 83,
  summary: {
    total: 30,
    critical: 1,
    high: 5,
    medium: 24,
    low: 0
  },
  scan_trust: { last_finished_at: '2026-07-03 10:06:00' }
})

let settleState = createScanSettleState(null, baseline, partialReport)
assert.strictEqual(settleState.complete, false)
assert.strictEqual(settleState.stableCount, 1)

settleState = createScanSettleState(settleState, baseline, finalReport)
assert.strictEqual(settleState.complete, false)
assert.strictEqual(settleState.stableCount, 1)

settleState = createScanSettleState(settleState, baseline, finalReport)
assert.strictEqual(settleState.complete, false)
assert.strictEqual(settleState.stableCount, 2)

settleState = createScanSettleState(settleState, baseline, finalReport)
assert.strictEqual(settleState.complete, true)

const backendCompletedReport = report({
  scan_trust: {
    status: '已完成',
    last_finished_at: '2026-07-03 10:07:00'
  }
})
const backendCompletedState = createScanSettleState(null, baseline, backendCompletedReport)
assert.strictEqual(
  backendCompletedState.complete,
  true,
  'a fresh report already settled by the backend should finish frontend polling immediately'
)

const backendScanningReport = report({
  scan_trust: {
    status: '扫描中',
    last_finished_at: '2026-07-03 10:07:00'
  }
})
let backendScanningState = createScanSettleState(null, baseline, backendScanningReport)
backendScanningState = createScanSettleState(backendScanningState, baseline, backendScanningReport)
backendScanningState = createScanSettleState(backendScanningState, baseline, backendScanningReport)
assert.strictEqual(
  backendScanningState.complete,
  false,
  'stable report data must not override an explicit backend scanning status'
)

const resumedScanningReport = report({
  scan_trust: {
    status: '扫描中',
    last_finished_at: '2026-07-03 10:08:00'
  }
})
const resumedBaseline = createScanBaseline(resumedScanningReport)
const resumedCompletedReport = report({
  scan_trust: {
    status: '已完成',
    last_finished_at: '2026-07-03 10:08:00'
  }
})
assert.strictEqual(
  hasFreshScanReport(resumedBaseline, resumedCompletedReport),
  true,
  'a resumed scan should treat scanning-to-completed as fresh even when report data is unchanged'
)
assert.strictEqual(
  createScanSettleState(null, resumedBaseline, resumedCompletedReport).complete,
  true,
  'a resumed page should stop polling as soon as the backend clears the scan status'
)

assert.strictEqual(getScanProgressStartText('17:26:52'), '开始时间：17:26:52')
assert.strictEqual(
  getScanProgressStartText(''),
  '正在跟踪已有扫描',
  'refreshing a scanning page must not present the refresh time as a new scan start time'
)
