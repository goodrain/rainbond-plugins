const defaultRuntimeSecurityConfig = {
  runAsNonRoot: false,
  privileged: true,
  readOnlyRootFilesystem: false,
  allowPrivilegeEscalation: true,
  runAsUser: '',
  runAsGroup: '',
  seccompRuntimeDefault: false,
  capabilitiesAdd: [],
  capabilitiesDrop: []
}

const boolKeys = [
  'runAsNonRoot',
  'privileged',
  'readOnlyRootFilesystem',
  'allowPrivilegeEscalation'
]

const securityIdentityKeys = ['runAsUser', 'runAsGroup']

const cloneConfig = config => ({
  ...defaultRuntimeSecurityConfig,
  ...(config || {}),
  runAsUser: normalizePositiveIntegerString(config && config.runAsUser),
  runAsGroup: normalizePositiveIntegerString(config && config.runAsGroup),
  seccompRuntimeDefault: Boolean(config && config.seccompRuntimeDefault),
  capabilitiesAdd: normalizeStringArray(config && config.capabilitiesAdd, defaultRuntimeSecurityConfig.capabilitiesAdd),
  capabilitiesDrop: normalizeStringArray(config && config.capabilitiesDrop, defaultRuntimeSecurityConfig.capabilitiesDrop)
})

const normalizePositiveIntegerString = value => {
  const normalized = String(value === undefined || value === null ? '' : value).trim()
  if (!/^\d+$/.test(normalized)) {
    return ''
  }
  return Number(normalized) > 0 ? normalized : ''
}

const normalizeStringArray = (value, fallback = []) => {
  const source = Array.isArray(value) ? value : fallback
  return Array.from(new Set(
    source
      .map(item => String(item || '').trim())
      .filter(Boolean)
  ))
}

const parseBool = value => {
  if (typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'string') {
    return value.trim().toLowerCase() === 'true'
  }
  return Boolean(value)
}

const findAttribute = (attributes, name) => {
  return (Array.isArray(attributes) ? attributes : []).find(item => item && item.name === name)
}

const parseRuntimeSecurityAttributes = attributes => {
  const securityContext = findAttribute(attributes, 'securityContext')
  const podSecurityContext = findAttribute(attributes, 'podSecurityContext')
  const legacyPrivileged = findAttribute(attributes, 'privileged')
  const containerParsed = parseSecurityContextValue(securityContext && securityContext.attribute_value)
  const podParsed = parseSecurityContextValue(podSecurityContext && podSecurityContext.attribute_value)
  const config = cloneConfig({
    ...containerParsed,
    ...podParsed
  })

  if (!securityContext && legacyPrivileged) {
    config.privileged = parseBool(legacyPrivileged.attribute_value)
  }

  return {
    config,
    securityContextExists: Boolean(securityContext),
    podSecurityContextExists: Boolean(podSecurityContext),
    legacyPrivilegedExists: Boolean(legacyPrivileged)
  }
}

const parseSecurityContextValue = value => {
  if (!value) {
    return {}
  }
  if (Array.isArray(value)) {
    return parseKeyValueList(value)
  }
  if (typeof value === 'object') {
    return normalizeParsedSecurityContext(value)
  }
  if (typeof value === 'string') {
    return parseSecurityContextString(value)
  }
  return {}
}

const parseKeyValueList = items => {
  return normalizeParsedSecurityContext(
    items.reduce((result, item) => {
      if (item && item.key) {
        result[item.key] = item.value
      }
      return result
    }, {})
  )
}

const parseSecurityContextString = raw => {
  try {
    return normalizeParsedSecurityContext(JSON.parse(raw))
  } catch (error) {
    return parseSecurityContextYaml(raw)
  }
}

const parseSecurityContextYaml = raw => {
  const result = {}
  const lines = String(raw || '').split(/\r?\n/)
  let section = ''
  let listKey = ''

  lines.forEach(line => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      return
    }
    const boolMatch = trimmed.match(/^(runAsNonRoot|privileged|readOnlyRootFilesystem|allowPrivilegeEscalation):\s*(true|false)$/i)
    if (boolMatch) {
      result[boolMatch[1]] = boolMatch[2].toLowerCase() === 'true'
      section = ''
      listKey = ''
      return
    }
    const intMatch = trimmed.match(/^(runAsUser|runAsGroup):\s*(\d+)$/)
    if (intMatch) {
      result[intMatch[1]] = intMatch[2]
      section = ''
      listKey = ''
      return
    }
    if (trimmed === 'seccompProfile:') {
      section = 'seccompProfile'
      result.seccompProfile = result.seccompProfile || {}
      return
    }
    if (section === 'seccompProfile') {
      const seccompTypeMatch = trimmed.match(/^type:\s*([\w-]+)$/)
      if (seccompTypeMatch) {
        result.seccompProfile.type = seccompTypeMatch[1]
        return
      }
    }
    if (trimmed === 'capabilities:') {
      section = 'capabilities'
      result.capabilities = result.capabilities || {}
      return
    }
    if (section === 'capabilities') {
      const emptyListMatch = trimmed.match(/^(add|drop):\s*\[\]$/)
      if (emptyListMatch) {
        result.capabilities[emptyListMatch[1]] = []
        listKey = ''
        return
      }
      if (trimmed === 'add:' || trimmed === 'drop:') {
        listKey = trimmed.replace(':', '')
        result.capabilities[listKey] = []
        return
      }
      if (listKey && trimmed.startsWith('- ')) {
        result.capabilities[listKey].push(trimmed.slice(2).trim())
      }
    }
  })

  return normalizeParsedSecurityContext(result)
}

const normalizeParsedSecurityContext = value => {
  const config = {}
  boolKeys.forEach(key => {
    if (Object.prototype.hasOwnProperty.call(value || {}, key)) {
      config[key] = parseBool(value[key])
    }
  })
  securityIdentityKeys.forEach(key => {
    if (Object.prototype.hasOwnProperty.call(value || {}, key)) {
      config[key] = normalizePositiveIntegerString(value[key])
    }
  })
  const seccompProfile = value && value.seccompProfile ? value.seccompProfile : {}
  if (Object.prototype.hasOwnProperty.call(seccompProfile, 'type')) {
    config.seccompRuntimeDefault = String(seccompProfile.type || '').toLowerCase() === 'runtimedefault'
  }
  const capabilities = value && value.capabilities ? value.capabilities : {}
  if (Object.prototype.hasOwnProperty.call(capabilities, 'add')) {
    config.capabilitiesAdd = normalizeStringArray(capabilities.add, [])
  }
  if (Object.prototype.hasOwnProperty.call(capabilities, 'drop')) {
    config.capabilitiesDrop = normalizeStringArray(capabilities.drop, [])
  }
  return config
}

const buildRuntimeSecurityAttribute = config => ({
  name: 'securityContext',
  save_type: 'yaml',
  attribute_value: buildSecurityContextYaml(cloneConfig(config))
})

const buildPodRuntimeSecurityAttribute = config => ({
  name: 'podSecurityContext',
  save_type: 'yaml',
  attribute_value: buildPodSecurityContextYaml(cloneConfig(config))
})

const buildRuntimeSecurityAttributes = config => [
  buildRuntimeSecurityAttribute(config),
  buildPodRuntimeSecurityAttribute(config)
]

const buildSecurityContextYaml = config => {
  const lines = [
    `runAsNonRoot: ${Boolean(config.runAsNonRoot)}`,
    `privileged: ${Boolean(config.privileged)}`,
    `readOnlyRootFilesystem: ${Boolean(config.readOnlyRootFilesystem)}`,
    `allowPrivilegeEscalation: ${Boolean(config.allowPrivilegeEscalation)}`
  ]

  appendSecurityIdentity(lines, config)
  appendSeccompProfile(lines, config)
  lines.push('capabilities:')
  appendCapabilityList(lines, 'drop', config.capabilitiesDrop)
  appendCapabilityList(lines, 'add', config.capabilitiesAdd)

  return lines.join('\n')
}

const buildPodSecurityContextYaml = config => {
  const lines = [
    `runAsNonRoot: ${Boolean(config.runAsNonRoot)}`
  ]
  appendSecurityIdentity(lines, config)
  appendSeccompProfile(lines, config)
  return lines.join('\n')
}

const appendSecurityIdentity = (lines, config) => {
  if (config.runAsUser) {
    lines.push(`runAsUser: ${config.runAsUser}`)
  }
  if (config.runAsGroup) {
    lines.push(`runAsGroup: ${config.runAsGroup}`)
  }
}

const appendSeccompProfile = (lines, config) => {
  if (!config.seccompRuntimeDefault) {
    return
  }
  lines.push('seccompProfile:')
  lines.push('  type: RuntimeDefault')
}

const appendCapabilityList = (lines, name, values) => {
  const normalized = normalizeStringArray(values, [])
  if (normalized.length === 0) {
    lines.push(`  ${name}: []`)
    return
  }
  lines.push(`  ${name}:`)
  normalized.forEach(item => {
    lines.push(`    - ${item}`)
  })
}

const isRecordAlreadyExistsError = error => {
  const responsePayload = error && error.response && error.response.data ? error.response.data : {}
  const dataPayload = responsePayload && responsePayload.data ? responsePayload.data : {}
  const candidates = [
    error && error.message,
    responsePayload.msg,
    responsePayload.msg_show,
    responsePayload.message,
    dataPayload.msg,
    dataPayload.msg_show,
    dataPayload.message
  ]
  return candidates.some(item => String(item || '').toLowerCase().indexOf('already exist') >= 0)
}

export {
  defaultRuntimeSecurityConfig,
  cloneConfig as cloneRuntimeSecurityConfig,
  parseRuntimeSecurityAttributes,
  buildRuntimeSecurityAttribute,
  buildPodRuntimeSecurityAttribute,
  buildRuntimeSecurityAttributes,
  buildSecurityContextYaml,
  isRecordAlreadyExistsError
}
