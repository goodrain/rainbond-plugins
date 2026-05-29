const test = require('node:test')
const assert = require('node:assert/strict')

const {
  buildDiskUsageRows,
  clampDiskPercent,
  deriveTotalBytes,
} = require('../src/pages/other/diskUsageHelpers')

test('clamps disk usage percent into the visible track range', () => {
  assert.equal(clampDiskPercent(62.5), 62.5)
  assert.equal(clampDiskPercent(150), 100)
  assert.equal(clampDiskPercent(-4), 0)
  assert.equal(clampDiskPercent('abc'), null)
})

test('derives total bytes only when used bytes and percent are both usable', () => {
  assert.equal(deriveTotalBytes(50, 25), 200)
  assert.equal(deriveTotalBytes(50, 0), null)
  assert.equal(deriveTotalBytes(50, null), null)
})

test('builds disk usage rows with clamped percentages and inferred totals', () => {
  const rows = buildDiskUsageRows({
    percentSeries: [
      { name: 'C:', points: [[1, 62.5]] },
      { name: 'D:', points: [[1, 150]] },
    ],
    usedSeries: [
      { name: 'C:', points: [[1, 125]] },
      { name: 'D:', points: [[1, 20]] },
      { name: 'E:', points: [[1, 0]] },
    ],
  })

  assert.deepEqual(rows.map(item => item.name), ['C:', 'D:', 'E:'])
  assert.equal(rows[0].displayPercent, 62.5)
  assert.equal(rows[1].displayPercent, 100)
  assert.equal(rows[2].displayPercent, null)
  assert.equal(rows[2].total, null)
  assert.ok(Math.abs(rows[0].total - 200) < 1e-9)
  assert.equal(rows[1].total, 20)
})
