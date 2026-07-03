const assert = require('assert')
const {
  createScanBaseline,
  hasFreshScanReport
} = require('./scanPolling')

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
  ...overrides
})

const baseline = createScanBaseline(report())

assert.strictEqual(hasFreshScanReport(baseline, report()), false)
assert.strictEqual(
  hasFreshScanReport(baseline, report({ scan_trust: { last_finished_at: '2026-07-03 10:05:00' } })),
  true
)
assert.strictEqual(hasFreshScanReport(baseline, report({ score: 75 })), true)
assert.strictEqual(hasFreshScanReport(baseline, report({ scan_trust: { last_finished_at: '' } })), false)
assert.strictEqual(hasFreshScanReport(baseline, null), false)
