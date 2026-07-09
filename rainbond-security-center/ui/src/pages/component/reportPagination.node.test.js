const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadReportPagination = () => {
  const filename = path.join(__dirname, 'reportPagination.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    Number,
    String
  }
  const script = new vm.Script(`${source}
module.exports = {
  buildReportPagination
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const { buildReportPagination } = loadReportPagination()

const pagination = buildReportPagination(25)

assert.strictEqual(pagination.total, 25)
assert.strictEqual(pagination.pageSize, 10)
assert.deepStrictEqual(JSON.parse(JSON.stringify(pagination.pageSizeOptions)), ['10', '20', '50'])
assert.strictEqual(pagination.showSizeChanger, true)
assert.strictEqual(pagination.hideOnSinglePage, true)
assert.strictEqual(pagination.showTotal(25), '共 25 条')

const normalized = buildReportPagination('not-a-number')

assert.strictEqual(normalized.total, 0)
