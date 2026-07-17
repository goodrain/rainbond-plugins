const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadResourcePresentation = () => {
  const filename = path.join(__dirname, 'resourcePresentation.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {}
  }
  const script = new vm.Script(`${source}
module.exports = {
  getAssociatedComponent,
  getResourceObject,
  getResourceTypeLabel,
  getIssueResourceObjectType,
  getResourceKind
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  getAssociatedComponent,
  getResourceObject,
  getResourceTypeLabel,
  getIssueResourceObjectType,
  getResourceKind
} = loadResourcePresentation()

assert.strictEqual(getResourceKind({
  resource_kind: 'RoleBinding'
}), 'RoleBinding')

const rbacComponent = getAssociatedComponent({
  resource_kind: 'RoleBinding',
  resource_name: 'read-secrets',
  component: 'read-secrets'
})
assert.strictEqual(rbacComponent.name, '')
assert.strictEqual(rbacComponent.alias, '')

const rainbondComponent = getAssociatedComponent({
  resource_kind: 'ReplicaSet',
  resource_name: 'aqzx-security-86c4bdc7d4',
  component: 'gr55fd5f',
  component_display_name: 'security',
  service_id: 'd3906d4b96dbc71cf18e5461e955fd5f'
})
assert.strictEqual(rainbondComponent.name, 'security')
assert.strictEqual(rainbondComponent.alias, 'gr55fd5f')

assert.strictEqual(getResourceTypeLabel({
  resource_kind: 'ReplicaSet',
  component: 'gr55fd5f',
  component_display_name: 'security'
}, {
  hasComponentRoute: true
}), '平台组件')

const rainbondObject = getResourceObject({
  resource_kind: 'ReplicaSet',
  resource_name: 'aqzx-security-86c4bdc7d4',
  component: 'gr55fd5f',
  component_display_name: 'security'
}, {
  package_name: '配置审计'
}, {
  hasComponentRoute: true
})
assert.strictEqual(rainbondObject.name, 'security')
assert.strictEqual(rainbondObject.alias, 'gr55fd5f')
assert.strictEqual(rainbondObject.linkable, true)

assert.strictEqual(getResourceTypeLabel({
  resource_kind: 'RoleBinding',
  resource_name: 'read-secrets',
  component: 'read-secrets'
}), 'RoleBinding')

assert.strictEqual(getResourceTypeLabel({}), '')

assert.strictEqual(getResourceTypeLabel({
  problem_object: '配置审计'
}), '')

const rbacObject = getResourceObject({
  resource_kind: 'RoleBinding',
  resource_name: 'read-secrets',
  component: 'read-secrets'
}, {
  package_name: '权限评估'
})
assert.strictEqual(rbacObject.name, 'read-secrets')
assert.strictEqual(rbacObject.alias, '')
assert.strictEqual(rbacObject.linkable, false)

assert.strictEqual(getIssueResourceObjectType({
  resource_kind: 'RoleBinding'
}, {
  package_name: '权限评估'
}), 'RoleBinding')

assert.strictEqual(getIssueResourceObjectType({}, {
  package_name: '配置审计'
}), '')

assert.strictEqual(getIssueResourceObjectType({
  problem_object: '配置审计'
}, {
  package_name: '配置审计'
}), '')
