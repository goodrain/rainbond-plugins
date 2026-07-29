const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadNetworkPolicyDependencies = () => {
  const filename = path.join(__dirname, 'networkPolicyDependencies.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    String,
    Number,
    Array,
    Object,
    Set
  }
  const script = new vm.Script(`${source}
module.exports = {
  buildAddRuleOptions,
  buildNetworkDependencySnapshot,
  getComponentApplicationName,
  getComponentQualifiedDisplayName,
  getComponentPeer,
  normalizePortList
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  buildAddRuleOptions,
  buildNetworkDependencySnapshot,
  getComponentApplicationName,
  getComponentQualifiedDisplayName,
  getComponentPeer,
  normalizePortList
} = loadNetworkPolicyDependencies()

const plain = value => JSON.parse(JSON.stringify(value))

assert.deepStrictEqual(normalizePortList([
  '8080',
  { container_port: '8081' },
  { port: 8082 },
  { service_port: 8083 },
  0,
  'bad'
]), [8080, 8081, 8082, 8083])

assert.strictEqual(getComponentPeer({
  service_cname: '展示名',
  service_alias: 'nginx',
  service_id: 'svc-nginx'
}), 'svc-nginx')

assert.strictEqual(getComponentApplicationName({
  group_name: '业务应用',
  service_cname: '网关服务'
}), '业务应用')

assert.strictEqual(getComponentQualifiedDisplayName({
  group_name: '业务应用',
  service_cname: '网关服务'
}), '网关服务（业务应用）')

const outboundOptions = buildAddRuleOptions([
  {
    group_name: '业务应用',
    service_cname: '网关服务',
    service_alias: 'gateway',
    service_id: 'svc-gateway',
    ports_list: [{ container_port: '80' }, { port: 8080 }]
  },
  {
    group_name: '业务应用',
    service_cname: '网关服务副本',
    service_alias: 'gateway-copy',
    service_id: 'svc-gateway',
    ports_list: [8081]
  },
  {
    group_name: '默认应用',
    service_cname: '无端口组件',
    service_alias: 'empty',
    service_id: 'svc-empty'
  }
], 'out', [9000])

assert.strictEqual(outboundOptions.length, 2)
const gatewayOption = outboundOptions.find(item => item.value === 'svc-gateway')
const emptyOption = outboundOptions.find(item => item.value === 'svc-empty')
assert.deepStrictEqual(plain(gatewayOption), {
  value: 'svc-gateway',
  label: '网关服务',
  displayLabel: '网关服务（业务应用）',
  appName: '业务应用',
  groupName: '业务应用',
  serviceAlias: 'gateway',
  secondaryLabel: '应用：业务应用 / 组件：gateway / ID：svc-gateway',
  ports: [80, 8080],
  searchText: '网关服务 网关服务（业务应用） 业务应用 gateway svc-gateway 80 8080'
})
assert.deepStrictEqual(emptyOption.ports, [])
assert.strictEqual(emptyOption.displayLabel, '无端口组件（默认应用）')

const inboundOptions = buildAddRuleOptions({
  list: [{
    group_name: '来源应用',
    service_cname: '调用方',
    service_alias: 'caller',
    service_id: 'svc-caller',
    ports_list: [7000]
  }]
}, 'in', [{ container_port: '8080' }, '8081'])

assert.deepStrictEqual(inboundOptions[0].ports, [8080, 8081])
assert.strictEqual(inboundOptions[0].displayLabel, '调用方（来源应用）')

const snapshot = buildNetworkDependencySnapshot(
  {
    list: [{
      group_name: '业务应用',
      group_id: 'app-nginx',
      service_cname: 'nginx',
      service_alias: 'nginx',
      service_id: 'svc-nginx',
      ports_list: [{ container_port: '80' }, { port: 8080 }]
    }],
    bean: {
      port_list: []
    }
  },
  {
    list: [{
      group_name: 'nginx',
      group_id: 'app-demo',
      service_cname: 'demo-2048',
      service_alias: 'demo-2048',
      service_id: 'svc-demo-2048',
      ports_list: [1234]
    }],
    bean: {
      port_list: []
    }
  },
  {
    list: [
      { container_port: '8080' },
      { port: 8081 },
      { container_port: 'bad' }
    ]
  }
)

assert.strictEqual(snapshot.loaded, true)
assert.deepStrictEqual(snapshot.currentPortOptions, [8080, 8081])
assert.deepStrictEqual(plain(snapshot.componentLabels), {
  'svc-nginx': 'nginx',
  'svc-demo-2048': 'demo-2048'
})
assert.deepStrictEqual(plain(snapshot.componentRoutes), {
  'svc-nginx': {
    appID: 'app-nginx',
    componentID: 'nginx'
  },
  'svc-demo-2048': {
    appID: 'app-demo',
    componentID: 'demo-2048'
  }
})
assert.deepStrictEqual(plain(snapshot.inboundRules.map(item => ({
  peer: item.peer,
  port: item.port,
  origin: item.origin,
  removable: item.removable,
  displayName: item.displayName,
  routeInfo: item.routeInfo
}))), [
  {
    peer: 'svc-demo-2048',
    port: '8080',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'demo-2048',
    routeInfo: {
      appID: 'app-demo',
      componentID: 'demo-2048'
    }
  },
  {
    peer: 'svc-demo-2048',
    port: '8081',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'demo-2048',
    routeInfo: {
      appID: 'app-demo',
      componentID: 'demo-2048'
    }
  }
])
assert.deepStrictEqual(plain(snapshot.outboundRules.map(item => ({
  peer: item.peer,
  port: item.port,
  origin: item.origin,
  removable: item.removable,
  displayName: item.displayName,
  routeInfo: item.routeInfo
}))), [
  {
    peer: 'svc-nginx',
    port: '80',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'nginx',
    routeInfo: {
      appID: 'app-nginx',
      componentID: 'nginx'
    }
  },
  {
    peer: 'svc-nginx',
    port: '8080',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'nginx',
    routeInfo: {
      appID: 'app-nginx',
      componentID: 'nginx'
    }
  }
])
