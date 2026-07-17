const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadReportTabBadges = () => {
  const filename = path.join(__dirname, 'reportTabBadges.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    Number
  }
  const script = new vm.Script(`${source}
module.exports = {
  countHighPriorityIssues,
  getInactiveTabRiskCount,
  formatRiskCount
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  countHighPriorityIssues,
  getInactiveTabRiskCount,
  formatRiskCount
} = loadReportTabBadges()

const imageIssues = [
  { severity: 'critical', count: 3 },
  { severity: 'high', count: 35 },
  { severity: 'medium', count: 8 },
  { severity: 'low', count: 1 }
]

assert.strictEqual(countHighPriorityIssues(imageIssues), 38)
assert.strictEqual(countHighPriorityIssues([{ severity: 'HIGH' }, { severity: 'critical', count: 0 }]), 2)
assert.strictEqual(getInactiveTabRiskCount('image', 'image', imageIssues), 0)
assert.strictEqual(getInactiveTabRiskCount('image', 'runtime', imageIssues), 38)
assert.strictEqual(formatRiskCount(1568), '1,568')
