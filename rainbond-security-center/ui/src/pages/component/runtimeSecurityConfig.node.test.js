const assert = require('assert')

const {
  parseRuntimeSecurityAttributes,
  buildRuntimeSecurityAttribute
} = require('./runtimeSecurityConfig')

const existingAttributes = [
  {
    name: 'securityContext',
    save_type: 'yaml',
    attribute_value: [
      'runAsNonRoot: true',
      'privileged: false',
      'readOnlyRootFilesystem: true',
      'allowPrivilegeEscalation: false',
      'capabilities:',
      '  drop:',
      '    - ALL',
      '  add:',
      '    - NET_BIND_SERVICE'
    ].join('\n')
  },
  {
    name: 'privileged',
    save_type: 'string',
    attribute_value: 'true'
  }
]

const parsed = parseRuntimeSecurityAttributes(existingAttributes)
assert.deepStrictEqual(parsed.config, {
  runAsNonRoot: true,
  privileged: false,
  readOnlyRootFilesystem: true,
  allowPrivilegeEscalation: false,
  capabilitiesAdd: ['NET_BIND_SERVICE'],
  capabilitiesDrop: ['ALL']
})
assert.strictEqual(parsed.securityContextExists, true)
assert.strictEqual(parsed.legacyPrivilegedExists, true)

const attribute = buildRuntimeSecurityAttribute({
  runAsNonRoot: true,
  privileged: false,
  readOnlyRootFilesystem: true,
  allowPrivilegeEscalation: false,
  capabilitiesAdd: ['NET_BIND_SERVICE'],
  capabilitiesDrop: ['ALL']
})

assert.strictEqual(attribute.name, 'securityContext')
assert.strictEqual(attribute.save_type, 'yaml')
assert.match(attribute.attribute_value, /runAsNonRoot: true/)
assert.match(attribute.attribute_value, /privileged: false/)
assert.match(attribute.attribute_value, /readOnlyRootFilesystem: true/)
assert.match(attribute.attribute_value, /allowPrivilegeEscalation: false/)
assert.match(attribute.attribute_value, /drop:\n    - ALL/)
assert.match(attribute.attribute_value, /add:\n    - NET_BIND_SERVICE/)

const emptyCapabilities = buildRuntimeSecurityAttribute({
  capabilitiesAdd: [],
  capabilitiesDrop: []
})

assert.match(emptyCapabilities.attribute_value, /drop: \[\]/)
assert.match(emptyCapabilities.attribute_value, /add: \[\]/)
