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

const assertFixTarget = (issue, expected) => {
  assert.deepStrictEqual(plain(getRuntimeIssueFixTarget(issue)), expected)
}

assertFixTarget(
  {
    title: 'Containers should have CPU requests and memory limits',
    suggestion: 'Set resources requests and limits'
  },
  { kind: 'route', tab: 'expansion', label: '手动伸缩' }
)

assertFixTarget(
  {
    title: '未设置 CPU 内存',
    suggestion: '配置资源限制'
  },
  { kind: 'route', tab: 'expansion', label: '手动伸缩' }
)

assertFixTarget(
  {
    title: '容器缺少 livenessProbe 健康检查'
  },
  { kind: 'route', tab: 'advancedSettings', subTab: 'setting', label: '健康检测' }
)

assertFixTarget(
  { title: 'Containers should not mount hostPath volumes' },
  { kind: 'route', tab: 'advancedSettings', subTab: 'mnt', label: '存储设置' }
)

assertFixTarget(
  { title: 'ContainerPort should be explicitly configured' },
  { kind: 'route', tab: 'advancedSettings', subTab: 'port', label: '端口设置' }
)

assertFixTarget(
  { title: 'Workloads should not use hostNetwork' },
  { kind: 'route', tab: 'advancedSettings', subTab: 'setting', label: '其他设置' }
)

assertFixTarget(
  {
    title: '容器以 privileged 特权模式运行',
    suggestion: '关闭 privileged 配置'
  },
  { kind: 'runtimeConfig', label: '运行安全配置' }
)

const runtimeSecurityIssues = [
  {
    title: 'Root file system is not read-only',
    description: 'Limit writable resources and mounted volumes for the container.',
    suggestion: "Change 'containers[].securityContext.readOnlyRootFilesystem' to 'true'."
  },
  {
    title: 'Default security context configured',
    description: 'Review workload resource and volume defaults.',
    suggestion: 'Explicitly define runAsNonRoot, capabilities and readOnlyRootFilesystem within the security context.'
  },
  {
    title: 'Can elevate its own privileges',
    suggestion: "Set 'containers[].securityContext.allowPrivilegeEscalation' to 'false'."
  },
  {
    title: 'Runs as root user',
    suggestion: "Set 'containers[].securityContext.runAsNonRoot' to true."
  },
  {
    title: 'Seccomp policies disabled',
    suggestion: 'Specify seccomp by seccomp profile type.'
  },
  {
    title: 'Default capabilities: some containers do not drop all',
    suggestion: "Add 'ALL' to containers[].securityContext.capabilities.drop."
  },
  {
    title: 'Default capabilities: some containers do not drop any',
    suggestion: "Specify at least one capability in containers[].securityContext.capabilities.drop."
  },
  {
    title: 'Runs with UID <= 10000',
    suggestion: "Set 'containers[].securityContext.runAsUser' to an integer > 10000."
  },
  {
    title: 'Runs with GID <= 10000',
    suggestion: "Set 'containers[].securityContext.runAsGroup' to an integer > 10000."
  },
  {
    title: 'Runtime/Default Seccomp profile not set',
    suggestion: "Set 'spec.securityContext.seccompProfile.type' to 'RuntimeDefault'."
  },
  {
    title: 'Container capabilities must only include NET_BIND_SERVICE',
    suggestion: "Set capabilities.drop to 'ALL' and capabilities.add to 'NET_BIND_SERVICE'."
  }
]

runtimeSecurityIssues.forEach(issue => {
  assertFixTarget(issue, { kind: 'runtimeConfig', label: '运行安全配置' })
})

assertFixTarget(
  {
    title: 'Restrict container images to trusted registries',
    description: 'Review the workload security context and image source.',
    suggestion: 'Use images from trusted registries.'
  },
  { kind: 'route', tab: 'advancedSettings', subTab: 'resource', label: '构建源' }
)

const trustedRegistryTarget = getRuntimeIssueFixTarget({
  title: 'Restrict container images to trusted registries'
})
assert.strictEqual(
  buildComponentViewRoute({
    teamName: 'oyql35ju',
    regionName: 'rainbond',
    appID: '833',
    componentID: 'grd82167',
    tab: trustedRegistryTarget.tab,
    subTab: trustedRegistryTarget.subTab
  }),
  '/team/oyql35ju/region/rainbond/apps/833/overview?type=components&componentID=grd82167&tab=advancedSettings&subTab=resource'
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
