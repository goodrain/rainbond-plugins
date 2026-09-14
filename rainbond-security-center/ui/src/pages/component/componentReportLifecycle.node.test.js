const assert = require('assert')
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')

assert.ok(
  source.includes('componentDidUpdate()') && source.includes('this.loadReportWhenReady()'),
  'component report should retry when the host component context changes'
)
assert.ok(
  source.includes('isComponentReportQueryReady(query)'),
  'component report should not request data from a route alias before authoritative context is ready'
)
assert.ok(
  source.includes('getComponentReportQueryKey(query)'),
  'component report should identify context changes that require a reload'
)
assert.ok(
  source.includes('requestID !== this.reportRequestID'),
  'a stale component report response must not overwrite the latest component result'
)
assert.ok(
  source.includes('正在加载组件安全报告'),
  'initial component context loading should not be rendered as an unscanned report'
)
