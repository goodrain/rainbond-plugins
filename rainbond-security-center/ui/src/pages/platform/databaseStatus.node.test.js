const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const filename = path.join(__dirname, 'databaseStatus.js')
const source = fs.readFileSync(filename, 'utf8').replace(/export\s*\{[\s\S]*?\}\s*$/, '')
const sandbox = { module: { exports: {} }, Date, Number }
new vm.Script(`${source}\nmodule.exports = { formatDatabaseTime, getDatabaseStatusPresentation }`, { filename }).runInNewContext(sandbox)
const { formatDatabaseTime, getDatabaseStatusPresentation } = sandbox.module.exports

assert.strictEqual(formatDatabaseTime('2026-12-04T06:00:00Z'), '2026-12-04 14:00:00')
assert.strictEqual(formatDatabaseTime('2026-12-04T23:30:00Z'), '2026-12-05 07:30:00')
for (const input of [undefined, null, '', 'bad', '0001-01-01T00:00:00Z']) assert.strictEqual(formatDatabaseTime(input), '未知')

const available = getDatabaseStatusPresentation({ status: 'available', updated_at: '2026-12-04T06:00:00Z', downloaded_at: '2026-12-04T07:00:00Z' })
assert.strictEqual(available.updatedAt, '2026-12-04 14:00:00')
assert.strictEqual(available.downloadedAt, '2026-12-04 15:00:00')
assert.strictEqual(available.label, '已读取')
assert.strictEqual(getDatabaseStatusPresentation({ status: 'update_due', updated_at: '2026-12-04T06:00:00Z' }).label, '待更新')
assert.strictEqual(getDatabaseStatusPresentation({ status: 'unavailable' }).label, '读取失败')
assert.strictEqual(getDatabaseStatusPresentation({ status: 'available' }).updatedAt, '未知')
assert.strictEqual(getDatabaseStatusPresentation(null).label, '未知')
assert.strictEqual(getDatabaseStatusPresentation(null, true).label, '读取中')
console.log('database status presentation tests passed')
