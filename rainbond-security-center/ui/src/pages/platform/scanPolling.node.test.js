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
module.exports = { createScanBaseline, hasFreshScanReport }`,
    { filename }
  )
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  createScanBaseline,
  hasFreshScanReport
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
