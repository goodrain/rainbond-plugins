const assert = require('assert')
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
const stylesheet = fs.readFileSync(path.join(__dirname, 'index.less'), 'utf8')

assert.ok(!source.includes("title: '命中次数'"), 'platform issue tables should not show hit count columns')
assert.ok(source.includes('renderIssueDetailModal'), 'platform issues should render a detail modal')
assert.ok(source.includes('getK8sResourceRoute'), 'unresolved components should build a K8s native resource fallback route')
assert.ok(source.includes('componentRoute || k8sResourceRoute'), 'Rainbond component routes should keep priority over K8s fallback routes')
assert.ok(source.includes('showIssueDetail(issue, row)'), 'affected resource details should expose per-resource detail action')
assert.ok(
  !source.includes('row.service_id && <span>{row.service_id}</span>'),
  'affected resource object cell should not expose platform component service ids'
)
assert.ok(source.includes('修复建议'), 'issue detail modal should show remediation guidance')
assert.ok(source.includes('placeholder="搜索问题"'), 'issue list search should target issue keywords')
assert.ok(source.includes('keyword: state.issueSearch'), 'initial issue query should pass the issue keyword')
assert.ok(source.includes('keyword: nextState.issueSearch'), 'issue reload should pass the issue keyword')
assert.ok(
  source.includes('问题记录按漏洞和检查项去重'),
  'platform issue list should explain the difference between rows and hit counts'
)
assert.ok(!source.includes('placeholder="搜索资源名称"'), 'issue list search should not target resource names')
assert.ok(
  !source.includes('fetchEnterpriseAppComponents'),
  'platform issue loading should not bulk request enterprise app component lists'
)
assert.ok(
  source.includes('fetchConsoleComponentInfo'),
  'platform issue loading should resolve display names and numeric app ids from component detail'
)
assert.ok(stylesheet.includes('.issueDetailBody'), 'issue detail modal should have platform detail styles')
assert.ok(stylesheet.includes('.issueSuggestionText'), 'issue detail modal should style remediation text')
