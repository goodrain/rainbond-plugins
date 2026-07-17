const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadRuntimeIssueActions = () => {
  const filename = path.join(__dirname, 'runtimeIssueActions.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    String,
    Array,
    encodeURIComponent
  }
  const script = new vm.Script(`${source}
module.exports = {
  buildComponentViewRoute,
  getRuntimeIssueFixTarget,
  issueSearchText
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  buildComponentViewRoute,
  getRuntimeIssueFixTarget,
  issueSearchText
} = loadRuntimeIssueActions()

const plain = value => JSON.parse(JSON.stringify(value))

assert.deepStrictEqual(
  plain(getRuntimeIssueFixTarget({
    title: 'Containers should have CPU requests and memory limits',
    suggestion: 'Set resources requests and limits'
  })),
  { kind: 'route', tab: 'expansion', label: '手动伸缩' }
)

assert.deepStrictEqual(
  plain(getRuntimeIssueFixTarget({
    title: '未设置 CPU 内存',
    suggestion: '配置资源限制'
  })),
  { kind: 'route', tab: 'expansion', label: '手动伸缩' }
)

assert.deepStrictEqual(
  plain(getRuntimeIssueFixTarget({
    title: '容器缺少 livenessProbe 健康检查'
  })),
  { kind: 'route', tab: 'advancedSettings', subTab: 'setting', label: '健康检测' }
)

assert.deepStrictEqual(
  plain(getRuntimeIssueFixTarget({
    title: '容器以 privileged 特权模式运行',
    suggestion: '关闭 privileged 配置'
  })),
  { kind: 'runtimeConfig', label: '运行安全配置' }
)

assert.strictEqual(
  buildComponentViewRoute({
    teamName: 'zq',
    regionName: 'rainbond',
    appID: 'app-1',
    componentID: 'gr123',
    tab: 'expansion',
    refresh: 202607171234
  }),
  '/team/zq/region/rainbond/apps/app-1/overview?type=components&componentID=gr123&tab=expansion&refresh=202607171234'
)

assert.strictEqual(
  buildComponentViewRoute({
    teamName: 'zq',
    regionName: 'rainbond',
    appID: 'app-1',
    componentID: 'gr123',
    tab: 'advancedSettings',
    subTab: 'setting'
  }),
  '/team/zq/region/rainbond/apps/app-1/overview?type=components&componentID=gr123&tab=advancedSettings&subTab=setting'
)

assert.strictEqual(buildComponentViewRoute({ teamName: 'zq', tab: 'expansion' }), '')
assert.ok(issueSearchText({ title: 'CPU Requests', suggestion: 'Set Limits' }).includes('cpu requests'))
