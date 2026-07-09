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
  buildNetworkDependencySnapshot,
  getComponentPeer,
  normalizePortList
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  buildNetworkDependencySnapshot,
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

const snapshot = buildNetworkDependencySnapshot(
  {
    list: [{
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
assert.deepStrictEqual(plain(snapshot.inboundRules.map(item => ({
  peer: item.peer,
  port: item.port,
  origin: item.origin,
  removable: item.removable,
  displayName: item.displayName
}))), [
  {
    peer: 'svc-demo-2048',
    port: '8080',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'demo-2048'
  },
  {
    peer: 'svc-demo-2048',
    port: '8081',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'demo-2048'
  }
])
assert.deepStrictEqual(plain(snapshot.outboundRules.map(item => ({
  peer: item.peer,
  port: item.port,
  origin: item.origin,
  removable: item.removable,
  displayName: item.displayName
}))), [
  {
    peer: 'svc-nginx',
    port: '80',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'nginx'
  },
  {
    peer: 'svc-nginx',
    port: '8080',
    origin: '依赖自动生成',
    removable: false,
    displayName: 'nginx'
  }
])
