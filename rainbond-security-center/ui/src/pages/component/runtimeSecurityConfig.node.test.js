const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadRuntimeSecurityConfig = () => {
  const filename = path.join(__dirname, 'runtimeSecurityConfig.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    JSON,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Number
  }
  const script = new vm.Script(`${source}
module.exports = {
  parseRuntimeSecurityAttributes,
  buildRuntimeSecurityAttribute,
  buildPodRuntimeSecurityAttribute,
  buildRuntimeSecurityAttributes,
  isRecordAlreadyExistsError
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  parseRuntimeSecurityAttributes,
  buildRuntimeSecurityAttribute,
  buildPodRuntimeSecurityAttribute,
  buildRuntimeSecurityAttributes,
  isRecordAlreadyExistsError
} = loadRuntimeSecurityConfig()

const emptyParsed = parseRuntimeSecurityAttributes([])
assert.deepStrictEqual(JSON.parse(JSON.stringify(emptyParsed.config)), {
  runAsNonRoot: false,
  privileged: true,
  readOnlyRootFilesystem: false,
  allowPrivilegeEscalation: true,
  runAsUser: '',
  runAsGroup: '',
  seccompRuntimeDefault: false,
  capabilitiesAdd: [],
  capabilitiesDrop: []
})
assert.strictEqual(emptyParsed.securityContextExists, false)
assert.strictEqual(emptyParsed.podSecurityContextExists, false)
assert.strictEqual(emptyParsed.legacyPrivilegedExists, false)

const existingAttributes = [
  {
    name: 'securityContext',
    save_type: 'yaml',
    attribute_value: [
      'runAsNonRoot: true',
      'privileged: false',
      'readOnlyRootFilesystem: true',
      'allowPrivilegeEscalation: false',
      'runAsUser: 10001',
      'runAsGroup: 10001',
      'seccompProfile:',
      '  type: RuntimeDefault',
      'capabilities:',
      '  drop:',
      '    - ALL',
      '  add:',
      '    - NET_BIND_SERVICE'
    ].join('\n')
  },
  {
    name: 'podSecurityContext',
    save_type: 'yaml',
    attribute_value: [
      'runAsNonRoot: true',
      'runAsUser: 10002',
      'runAsGroup: 10002',
      'seccompProfile:',
      '  type: RuntimeDefault'
    ].join('\n')
  },
  {
    name: 'privileged',
    save_type: 'string',
    attribute_value: 'true'
  }
]

const parsed = parseRuntimeSecurityAttributes(existingAttributes)
assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed.config)), {
  runAsNonRoot: true,
  privileged: false,
  readOnlyRootFilesystem: true,
  allowPrivilegeEscalation: false,
  runAsUser: '10002',
  runAsGroup: '10002',
  seccompRuntimeDefault: true,
  capabilitiesAdd: ['NET_BIND_SERVICE'],
  capabilitiesDrop: ['ALL']
})
assert.strictEqual(parsed.securityContextExists, true)
assert.strictEqual(parsed.podSecurityContextExists, true)
assert.strictEqual(parsed.legacyPrivilegedExists, true)

const attribute = buildRuntimeSecurityAttribute({
  runAsNonRoot: true,
  privileged: false,
  readOnlyRootFilesystem: true,
  allowPrivilegeEscalation: false,
  runAsUser: '10001',
  runAsGroup: '10001',
  seccompRuntimeDefault: true,
  capabilitiesAdd: ['NET_BIND_SERVICE'],
  capabilitiesDrop: ['ALL']
})

assert.strictEqual(attribute.name, 'securityContext')
assert.strictEqual(attribute.save_type, 'yaml')
assert.match(attribute.attribute_value, /runAsNonRoot: true/)
assert.match(attribute.attribute_value, /privileged: false/)
assert.match(attribute.attribute_value, /readOnlyRootFilesystem: true/)
assert.match(attribute.attribute_value, /allowPrivilegeEscalation: false/)
assert.match(attribute.attribute_value, /runAsUser: 10001/)
assert.match(attribute.attribute_value, /runAsGroup: 10001/)
assert.match(attribute.attribute_value, /seccompProfile:\n  type: RuntimeDefault/)
assert.match(attribute.attribute_value, /drop:\n    - ALL/)
assert.match(attribute.attribute_value, /add:\n    - NET_BIND_SERVICE/)

const podAttribute = buildPodRuntimeSecurityAttribute({
  runAsNonRoot: true,
  runAsUser: '10001',
  runAsGroup: '10001',
  seccompRuntimeDefault: true
})

assert.strictEqual(podAttribute.name, 'podSecurityContext')
assert.strictEqual(podAttribute.save_type, 'yaml')
assert.match(podAttribute.attribute_value, /runAsNonRoot: true/)
assert.match(podAttribute.attribute_value, /runAsUser: 10001/)
assert.match(podAttribute.attribute_value, /runAsGroup: 10001/)
assert.match(podAttribute.attribute_value, /seccompProfile:\n  type: RuntimeDefault/)

const runtimeAttributes = buildRuntimeSecurityAttributes({
  runAsNonRoot: true,
  runAsUser: '10001',
  runAsGroup: '10001',
  seccompRuntimeDefault: true
})
assert.deepStrictEqual(JSON.parse(JSON.stringify(runtimeAttributes.map(item => item.name))), ['securityContext', 'podSecurityContext'])

const emptyCapabilities = buildRuntimeSecurityAttribute({
  capabilitiesAdd: [],
  capabilitiesDrop: []
})

assert.match(emptyCapabilities.attribute_value, /drop: \[\]/)
assert.match(emptyCapabilities.attribute_value, /add: \[\]/)

assert.strictEqual(isRecordAlreadyExistsError({
  response: {
    data: {
      code: 500,
      msg: 'record already exist',
      msg_show: 'record already exist'
    }
  }
}), true)
assert.strictEqual(isRecordAlreadyExistsError(new Error('network timeout')), false)
