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
  collectConsoleComponentQueries,
  enrichIssuesWithConsoleComponents,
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
  collectConsoleComponentQueries,
  enrichIssuesWithConsoleComponents,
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

const rbacWithAliasAppID = getAssociatedComponent({
  resource_kind: 'RoleBinding',
  resource_name: 'read-secrets',
  component: 'read-secrets',
  app_id: '12ad50f2f5e047ab9efa1002ad89119d'
})
assert.strictEqual(rbacWithAliasAppID.name, '')
assert.strictEqual(rbacWithAliasAppID.alias, '')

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
assert.strictEqual(rainbondObject.alias, '')
assert.strictEqual(rainbondObject.linkable, true)

const inheritedRainbondObject = getResourceObject({
  resource_kind: 'ReplicaSet',
  resource_name: 'aqzx-security-86c4bdc7d4',
  component: 'gr55fd5f'
}, {
  component_display_name: 'security'
}, {
  hasComponentRoute: true
})
assert.strictEqual(inheritedRainbondObject.name, 'security')
assert.strictEqual(inheritedRainbondObject.alias, '')
assert.strictEqual(inheritedRainbondObject.linkable, true)

const plainRainbondObject = getResourceObject({
  resource_kind: 'ReplicaSet',
  resource_name: 'aqzx-security-86c4bdc7d4',
  component: 'gr55fd5f',
  component_display_name: 'security'
}, {
  package_name: '配置审计'
})
assert.strictEqual(plainRainbondObject.name, 'security')
assert.strictEqual(plainRainbondObject.alias, '')
assert.strictEqual(plainRainbondObject.linkable, false)

const k8sWorkloadObject = getResourceObject({
  resource_kind: 'StatefulSet',
  resource_name: 'gr8a8482',
  k8s_resource_name: 'demo-2048-gr8a8482',
  component: 'gr8a8482'
}, {
  package_name: 'login'
}, {
  hasK8sRoute: true
})
assert.strictEqual(k8sWorkloadObject.name, 'demo-2048-gr8a8482')
assert.strictEqual(k8sWorkloadObject.linkable, true)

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

const unresolvedIssues = {
  total: 1,
  items: [
    {
      cve: 'CVE-2017-12424',
      resources: [
        {
          tenant_name: 'zqh',
          region_name: 'rainbond',
          resource_kind: 'ReplicaSet',
          resource_name: 'demo-2048-7d9c4',
          component: 'grd82167',
          service_id: 'bcdcbd64a80243bf9be22edc769d7eef',
          app_id: 'bcdcbd64a80243bf9be22edc769d7eef'
        }
      ]
    }
  ]
}

const componentQueries = collectConsoleComponentQueries(unresolvedIssues.items)
assert.deepStrictEqual(JSON.parse(JSON.stringify(componentQueries)), [
  {
    key: 'zqh\u0000grd82167',
    team_name: 'zqh',
    service_alias: 'grd82167'
  }
])

const enrichedIssues = enrichIssuesWithConsoleComponents(unresolvedIssues, {
  'zqh\u0000grd82167': {
    group_id: 833,
    service_alias: 'grd82167',
    service_cname: '示例 2048'
  }
})
const enrichedResource = enrichedIssues.items[0].resources[0]
assert.strictEqual(enrichedResource.service_cname, '示例 2048')
assert.strictEqual(enrichedResource.component_display_name, '示例 2048')
assert.strictEqual(enrichedResource.route_app_id, '833')
assert.strictEqual(enrichedResource.component, 'grd82167')
assert.strictEqual(enrichedResource.app_id, 'bcdcbd64a80243bf9be22edc769d7eef')
assert.strictEqual(getResourceObject(enrichedResource, {}, {
  hasComponentRoute: true
}).name, '示例 2048')

assert.strictEqual(getResourceObject({
  service_cname: '中文组件名',
  component_display_name: 'generated-component-name'
}, {}, {
  hasComponentRoute: true
}).name, '中文组件名')
