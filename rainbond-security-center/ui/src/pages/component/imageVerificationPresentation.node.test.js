const assert = require('assert')
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')

assert.ok(source.includes('运行镜像与扫描镜像不一致'), 'component report should warn about runtime image mismatches')
assert.ok(source.includes("renderDetailItem('实际运行镜像'"), 'issue details should show the runtime image')
assert.ok(source.includes('去重记录'), 'component report should explain record and resource hit counts')
assert.ok(!source.includes('fallbackRuntimeChecks'), 'missing runtime reports must not render fabricated checks')
assert.ok(source.includes('尚无运行安全报告'), 'missing runtime reports should be shown as unscanned')
