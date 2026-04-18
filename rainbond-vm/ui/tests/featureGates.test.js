const test = require('node:test')
const assert = require('node:assert/strict')

const {
  defaultFeatureGates,
  featureGateCatalog,
  getFeatureGateMeta,
} = require('../src/constants/featureGates')

test('exposes the plugin default feature gates with Chinese metadata', () => {
  assert.deepEqual(defaultFeatureGates, ['VMExport', 'Snapshot', 'HostDevices'])

  const vmExport = getFeatureGateMeta('VMExport')
  const snapshot = getFeatureGateMeta('Snapshot')
  const hostDevices = getFeatureGateMeta('HostDevices')

  assert.equal(vmExport.titleZh, '虚拟机导出')
  assert.equal(snapshot.titleZh, '虚拟机快照')
  assert.equal(hostDevices.titleZh, '宿主机直通设备')
})

test('ships a broad built-in kubevirt feature gate catalog', () => {
  assert.ok(featureGateCatalog.length >= 60)

  const values = new Set(featureGateCatalog.map(item => item.value))
  ;[
    'VMExport',
    'Snapshot',
    'HostDevices',
    'VMPersistentState',
    'EnableVirtioFsConfigVolumes',
    'ContainerPathVolumes',
  ].forEach(value => assert.ok(values.has(value), `${value} should exist in catalog`))
})

test('falls back gracefully for custom feature gates', () => {
  const customGate = getFeatureGateMeta('MyCustomGate')

  assert.equal(customGate.value, 'MyCustomGate')
  assert.equal(customGate.titleZh, '自定义开关')
  assert.match(customGate.descriptionZh, /内置清单/)
})
