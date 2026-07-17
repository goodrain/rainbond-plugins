const TEAM_CONTEXT_HEADER = 'X-Rainbond-Team-Context'

const trimValue = value => {
  if (value === undefined || value === null) {
    return ''
  }
  return String(value).trim()
}

const firstNonEmpty = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = trimValue(source[index])
    if (value) {
      return value
    }
  }
  return ''
}

const builtinTeamDisplayNames = {
  'rbd-system': '系统工作空间',
  'rbd-plugins': '平台插件',
  default: '默认团队'
}

const knownTeamDisplayName = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const key = trimValue(source[index])
    if (key && builtinTeamDisplayNames[key]) {
      return builtinTeamDisplayNames[key]
    }
  }
  return ''
}

const getSearchParams = () => {
  if (typeof window === 'undefined' || !window.location) {
    return new URLSearchParams('')
  }
  const hash = window.location.hash || ''
  const hashQuery = hash.indexOf('?') >= 0 ? hash.split('?').slice(1).join('?') : ''
  const locationQuery = window.location.search ? window.location.search.replace(/^\?/, '') : ''
  return new URLSearchParams([locationQuery, hashQuery].filter(Boolean).join('&'))
}

const getPathValue = key => {
  if (typeof window === 'undefined' || !window.location) {
    return ''
  }
  const hashPath = (window.location.hash || '').split('?')[0].replace(/^#/, '')
  const paths = [window.location.pathname || '', hashPath]
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex += 1) {
    const parts = paths[pathIndex].split('/').filter(Boolean)
    const index = parts.indexOf(key)
    if (index >= 0 && parts[index + 1]) {
      return parts[index + 1]
    }
  }
  return ''
}

const getNestedValue = (source, path) => path.reduce((current, key) => {
  if (!current || typeof current !== 'object') {
    return ''
  }
  return current[key]
}, source)

const callMaybe = fn => {
  if (typeof fn !== 'function') {
    return ''
  }
  try {
    return fn()
  } catch (error) {
    return ''
  }
}

const getStorageValue = key => {
  if (typeof window === 'undefined') {
    return ''
  }
  const stores = [window.localStorage, window.sessionStorage]
  for (let index = 0; index < stores.length; index += 1) {
    const store = stores[index]
    if (!store || typeof store.getItem !== 'function') {
      continue
    }
    try {
      const value = trimValue(store.getItem(key))
      if (value) {
        return value
      }
    } catch (error) {
      // Browser storage can throw in private mode or cross-origin shells.
    }
  }
  return ''
}

const getCookieValue = key => {
  if (typeof document === 'undefined' || !document.cookie) {
    return ''
  }
  const cookies = document.cookie.split(';')
  for (let index = 0; index < cookies.length; index += 1) {
    const parts = cookies[index].split('=')
    if (trimValue(parts.shift()) === key) {
      try {
        return decodeURIComponent(parts.join('=') || '')
      } catch (error) {
        return parts.join('=') || ''
      }
    }
  }
  return ''
}

const extractEnterpriseId = (baseInfo = {}) => {
  const searchParams = getSearchParams()
  return firstNonEmpty([
    baseInfo.enterprise_id,
    baseInfo.enterpriseId,
    baseInfo.eid,
    callMaybe(getNestedValue(baseInfo, ['globalUtile', 'getCurrEnterpriseId'])),
    callMaybe(getNestedValue(baseInfo, ['globalUtil', 'getCurrEnterpriseId'])),
    getNestedValue(baseInfo, ['enterprise', 'enterprise_id']),
    getNestedValue(baseInfo, ['enterprise', 'enterpriseId']),
    getNestedValue(baseInfo, ['enterprise', 'currentEnterprise', 'enterprise_id']),
    getNestedValue(baseInfo, ['enterprise', 'currentEnterprise', 'enterpriseId']),
    getNestedValue(baseInfo, ['currentEnterprise', 'enterprise_id']),
    getNestedValue(baseInfo, ['currentEnterprise', 'enterpriseId']),
    getNestedValue(baseInfo, ['currentUser', 'enterprise_id']),
    getNestedValue(baseInfo, ['currentUser', 'enterpriseId']),
    getNestedValue(baseInfo, ['currentUser', 'eid']),
    getNestedValue(baseInfo, ['user', 'enterprise_id']),
    getNestedValue(baseInfo, ['user', 'currentUser', 'enterprise_id']),
    getNestedValue(baseInfo, ['user', 'currentUser', 'enterpriseId']),
    getNestedValue(baseInfo, ['userInfo', 'enterprise_id']),
    getNestedValue(baseInfo, ['reduxInfo', 'user', 'currentUser', 'enterprise_id']),
    getNestedValue(baseInfo, ['reduxInfo', 'user', 'currentUser', 'enterpriseId']),
    getNestedValue(baseInfo, ['reduxInfo', 'enterprise', 'currentEnterprise', 'enterprise_id']),
    getNestedValue(baseInfo, ['reduxInfo', 'enterprise', 'currentEnterprise', 'enterpriseId']),
    searchParams.get('enterprise_id'),
    searchParams.get('enterpriseId'),
    searchParams.get('eid'),
    getPathValue('enterprise'),
    getStorageValue('enterprise_id'),
    getStorageValue('enterpriseId'),
    getStorageValue('eid'),
    getCookieValue('enterprise_id'),
    getCookieValue('enterpriseId'),
    getCookieValue('eid')
  ])
}

const normalizeList = value => {
  if (Array.isArray(value)) {
    return value
  }
  if (value && typeof value === 'object') {
    return Object.keys(value).map(key => value[key])
  }
  return []
}

const firstRegionName = value => {
  if (!value) {
    return ''
  }
  if (Array.isArray(value)) {
    return firstRegionName(value[0])
  }
  if (typeof value === 'object') {
    return firstNonEmpty([value.region_name, value.regionName, value.name, value.region_alias])
  }
  return trimValue(value)
}

const normalizeTeamContext = response => {
  const list = []
  ;[
    response && response.list,
    response && response.bean && response.bean.list
  ].forEach(value => {
    normalizeList(value).forEach(item => {
      list.push(item)
    })
  })
  const strict = !(response && response.strict_scope === false)
  const teams = []
  const seen = {}
  list.forEach(item => {
    if (!item || typeof item !== 'object') {
      return
    }
    const rawTeamName = firstNonEmpty([item.team_name, item.tenant_name])
    const namespace = firstNonEmpty([item.namespace, item.team_namespace, item.tenant_namespace, rawTeamName])
    const teamName = firstNonEmpty([rawTeamName, namespace, item.team_id, item.tenant_id])
    const routeDisabled = item.route_disabled === true || item.route_available === false
    const routeTeamName = routeDisabled
      ? ''
      : firstNonEmpty([item.route_team_name, item.routeTeamName, item.tenant_name, item.team_name])
    const rawAlias = firstNonEmpty([item.team_alias, item.tenant_alias, item.alias])
    const rawName = trimValue(item.name)
    const regionName = firstNonEmpty([
      item.region_name,
      item.regionName,
      firstRegionName(item.region),
      firstRegionName(item.region_list),
      firstRegionName(item.regions)
    ])
    const aliasDisplayName = rawAlias && rawAlias !== teamName && rawAlias !== namespace ? rawAlias : ''
    const nameDisplayName = rawName && rawName !== teamName && rawName !== namespace ? rawName : ''
    const teamDisplayName = firstNonEmpty([
      item.team_display_name,
      item.tenant_display_name,
      item.display_name,
      item.show_name,
      nameDisplayName,
      aliasDisplayName,
      knownTeamDisplayName([namespace, teamName, rawAlias]),
      rawAlias,
      teamName
    ])
    const teamAlias = firstNonEmpty([rawAlias, teamDisplayName, teamName])
    if (!teamName || !namespace) {
      return
    }
    const key = `${namespace}:${teamName}`
    if (seen[key]) {
      return
    }
    seen[key] = true
    const normalizedTeam = {
      team_name: teamName,
      team_alias: teamAlias,
      team_display_name: teamDisplayName,
      namespace
    }
    if (routeTeamName) {
      normalizedTeam.route_team_name = routeTeamName
    } else {
      normalizedTeam.route_disabled = true
    }
    if (regionName) {
      normalizedTeam.region_name = regionName
    }
    teams.push(normalizedTeam)
  })
  return { teams, strict }
}

const normalizeTeamNameItems = value => {
  const names = normalizeList(value)
  const seen = {}
  return names.reduce((result, item) => {
    const rawAlias = typeof item === 'object'
      ? firstNonEmpty([item.team_alias, item.tenant_alias, item.alias])
      : ''
    const name = typeof item === 'object'
      ? firstNonEmpty([item.namespace, item.team_namespace, item.tenant_namespace, item.team_name, item.tenant_name])
      : trimValue(item)
    if (!name || seen[name]) {
      return result
    }
    seen[name] = true
    const rawDisplayName = typeof item === 'object'
      ? firstNonEmpty([item.team_display_name, item.tenant_display_name, item.display_name, item.show_name, item.name])
      : ''
    const displayName = firstNonEmpty([
      rawDisplayName && rawDisplayName !== name ? rawDisplayName : '',
      knownTeamDisplayName([name, rawAlias]),
      rawAlias && rawAlias !== name ? rawAlias : '',
      name
    ])
    result.push({
      team_name: name,
      team_alias: firstNonEmpty([rawAlias, name]),
      team_display_name: displayName,
      namespace: name,
      route_disabled: true
    })
    return result
  }, [])
}

const normalizeTeamNamesResponse = response => {
  const names = response && response.bean && response.bean.tenant_names
    ? response.bean.tenant_names
    : response && response.tenant_names
      ? response.tenant_names
      : response && response.list
        ? response.list
        : response
  return {
    list: normalizeTeamNameItems(names),
    strict_scope: true
  }
}

const encodeTeamContextHeader = context => {
  if (!context || (!context.strict && (!Array.isArray(context.teams) || context.teams.length === 0))) {
    return ''
  }
  return encodeURIComponent(JSON.stringify(context))
}

const isStrictEmptyTeamContext = context => {
  if (!context || !context.strict) {
    return false
  }
  return !Array.isArray(context.teams) || context.teams.length === 0
}

export {
  TEAM_CONTEXT_HEADER,
  extractEnterpriseId,
  normalizeTeamContext,
  normalizeTeamNamesResponse,
  encodeTeamContextHeader,
  isStrictEmptyTeamContext
}
