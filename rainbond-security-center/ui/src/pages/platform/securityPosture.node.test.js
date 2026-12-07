const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadSecurityPosture = () => {
  const filename = path.join(__dirname, 'securityPosture.js')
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
  getHighPrioritySummary,
  getEnvironmentPosture,
  getDomainMetrics
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  getHighPrioritySummary,
  getEnvironmentPosture,
  getDomainMetrics
} = loadSecurityPosture()

const highPrioritySummary = getHighPrioritySummary({ critical: 3, high: 35, total: 120 })
assert.strictEqual(highPrioritySummary.critical, 3)
assert.strictEqual(highPrioritySummary.high, 35)
assert.strictEqual(highPrioritySummary.total, 38)

const nullHighPrioritySummary = getHighPrioritySummary(null)
assert.strictEqual(nullHighPrioritySummary.critical, 0)
assert.strictEqual(nullHighPrioritySummary.high, 0)
assert.strictEqual(nullHighPrioritySummary.total, 0)

assert.strictEqual(getEnvironmentPosture({ total: 0 }).label, '待核实')
assert.strictEqual(getEnvironmentPosture(null).label, '待核实')
assert.strictEqual(getEnvironmentPosture({ total: 8, medium: 8 }).label, '存在中低危')
assert.strictEqual(getEnvironmentPosture({ total: 12, high: 2 }).label, '存在高危')
assert.strictEqual(getEnvironmentPosture({ total: 4665, critical: 134, high: 1414 }).label, '风险严重')

const metrics = getDomainMetrics({
  key: 'image',
  primary: { label: '总问题数', value: 4145 },
  secondary: { label: '严重+高危问题', value: 1548 }
})

assert.strictEqual(metrics[0].label, '严重+高危问题')
assert.strictEqual(metrics[0].value, 1548)
assert.strictEqual(metrics[0].emphasis, true)
assert.strictEqual(metrics[1].label, '总问题数')

assert.strictEqual(getEnvironmentPosture({total: 0}, {status:'暂无数据'}).label, '待核实')
assert.strictEqual(getEnvironmentPosture({total: 0}, {status:'扫描中'}).label, '检测中')
assert.strictEqual(getEnvironmentPosture({total: 0}, {status:'已完成'}).label, '未发现已知风险')
