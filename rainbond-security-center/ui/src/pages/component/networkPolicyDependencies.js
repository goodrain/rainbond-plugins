const automaticRuleOrigin = '依赖自动生成'

const flattenValues = values => (Array.isArray(values) ? values : [values]).reduce((result, value) => {
  if (Array.isArray(value)) {
    return result.concat(flattenValues(value))
  }
  if (value !== undefined && value !== null && value !== '') {
    result.push(value)
  }
  return result
}, [])

const firstValue = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = source[index]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return value
    }
  }
  return ''
}

const getPortValue = port => {
  if (port && typeof port === 'object') {
    return firstValue([
      port.container_port,
      port.containerPort,
      port.port,
      port.service_port,
      port.servicePort,
      port.target_port,
      port.targetPort
    ])
  }
  return port
}

const normalizePortList = ports => {
  const normalized = flattenValues(ports)
    .map(port => Number(getPortValue(port)))
    .filter(port => Number.isInteger(port) && port > 0 && port <= 65535)
  return Array.from(new Set(normalized)).sort((a, b) => a - b)
}

const getResponseList = response => {
  if (Array.isArray(response)) {
    return response
  }
  if (!response) {
    return []
  }
  if (Array.isArray(response.list)) {
    return response.list
  }
  if (Array.isArray(response.data)) {
    return response.data
  }
  if (response.data && Array.isArray(response.data.list)) {
    return response.data.list
  }
  if (response.bean && Array.isArray(response.bean.list)) {
    return response.bean.list
  }
  return []
}

const getBeanPorts = response => {
  const bean = response && response.bean ? response.bean : {}
  return normalizePortList([
    bean.port_list,
    bean.ports_list,
    bean.ports,
    bean.container_ports,
    bean.container_port,
    bean.containerPort,
    bean.port
  ])
}

const getComponentPorts = item => {
  if (!item) {
    return []
  }
  return normalizePortList([
    item.ports_list,
    item.port_list,
    item.ports,
    item.service_ports,
    item.container_ports,
    item.container_port,
    item.containerPort,
    item.port,
    item.service_port,
    item.servicePort,
    item.target_port,
    item.targetPort
  ])
}

const getComponentAlias = item => {
  if (!item) {
    return ''
  }
  return String(firstValue([
    item.service_alias,
    item.app_alias,
    item.component_alias,
    item.k8s_component_name,
    item.service_name,
    item.name,
    item.service_id
  ]) || '').trim()
}

const getComponentApplicationName = item => {
  if (!item) {
    return ''
  }
  return String(firstValue([
    item.group_name,
    item.groupName,
    item.application_name,
    item.applicationName,
    item.app_name,
    item.appName,
    item.group_alias,
    item.groupAlias,
    item.group_id,
    item.groupID
  ]) || '').trim()
}

const getCurrentComponentPorts = portsResponse => {
  const listPorts = getResponseList(portsResponse).map(getComponentPorts)
  return normalizePortList([
    getBeanPorts(portsResponse),
    listPorts
  ])
}

const getInboundFallbackPorts = item => {
  if (!item) {
    return []
  }
  return normalizePortList([
    item.current_ports_list,
    item.current_port_list,
    item.target_ports_list,
    item.target_port_list,
    item.be_dep_ports_list,
    item.be_dep_port_list
  ])
}

const getComponentPeer = item => {
  if (!item) {
    return ''
  }
  return String(firstValue([
    item.service_id,
    item.dep_service_id,
    item.be_dep_service_id,
    item.service_alias,
    item.app_alias,
    item.component_alias,
    item.k8s_component_name,
    item.service_name,
    item.name
  ]) || '').trim()
}

const getComponentDisplayName = item => {
  if (!item) {
    return ''
  }
  return String(firstValue([
    item.service_cname,
    item.service_alias,
    item.app_alias,
    item.component_alias,
    item.k8s_component_name,
    item.service_name,
    item.name,
    item.service_id
  ]) || '').trim()
}

const getComponentQualifiedDisplayName = item => {
  const displayName = getComponentDisplayName(item)
  const appName = getComponentApplicationName(item)
  if (displayName && appName && displayName !== appName) {
    return `${displayName}（${appName}）`
  }
  return displayName || appName
}

const getComponentRuleDisplayName = item => {
  return getComponentDisplayName(item) || getComponentApplicationName(item)
}

const getComponentRouteInfo = item => {
  if (!item) {
    return {}
  }
  const appID = String(firstValue([
    item.group_id,
    item.groupID,
    item.app_id,
    item.appID,
    item.application_id,
    item.applicationID
  ]) || '').trim()
  const componentID = getComponentAlias(item)
  if (!appID || !componentID) {
    return {}
  }
  return { appID, componentID }
}

const buildComponentLabelMap = items => {
  return getResponseList(items).reduce((labels, item) => {
    const peer = getComponentPeer(item)
    const label = getComponentRuleDisplayName(item)
    if (peer && label) {
      labels[peer] = label
    }
    return labels
  }, {})
}

const buildComponentRouteMap = items => {
  return getResponseList(items).reduce((routes, item) => {
    const peer = getComponentPeer(item)
    const routeInfo = getComponentRouteInfo(item)
    if (peer && routeInfo.appID && routeInfo.componentID) {
      routes[peer] = routeInfo
    }
    return routes
  }, {})
}

const getRuleIdentity = (direction, peer, port) => {
  if (!peer || !port) {
    return ''
  }
  return `${direction}-${peer}-${Number(port)}`
}

const buildAutomaticRules = (items, direction, fixedPorts) => {
  const rules = []
  const sourceItems = getResponseList(items)
  sourceItems.forEach(item => {
    const peer = getComponentPeer(item)
    const displayName = getComponentRuleDisplayName(item)
    const routeInfo = getComponentRouteInfo(item)
    const ports = direction === 'in'
      ? (normalizePortList(fixedPorts).length > 0 ? normalizePortList(fixedPorts) : getInboundFallbackPorts(item))
      : getComponentPorts(item)
    if (!peer || ports.length === 0) {
      return
    }
    ports.forEach(port => {
      rules.push({
        key: `auto-${getRuleIdentity(direction, peer, port)}`,
        peer,
        port: String(port),
        origin: automaticRuleOrigin,
        removable: false,
        displayName,
        ...(routeInfo.appID && routeInfo.componentID ? { routeInfo } : {})
      })
    })
  })
  return rules
}

const buildAddRuleOptions = (items, direction, currentPortOptions) => {
  const seen = new Set()
  const currentPorts = normalizePortList(currentPortOptions)
  return getResponseList(items)
    .reduce((options, item) => {
      const value = getComponentPeer(item)
      if (!value || seen.has(value)) {
        return options
      }
      const label = getComponentDisplayName(item) || value
      const appName = getComponentApplicationName(item)
      const serviceAlias = getComponentAlias(item)
      const displayLabel = getComponentQualifiedDisplayName(item) || value
      const routeInfo = getComponentRouteInfo(item)
      const secondaryLabel = [
        appName ? `应用：${appName}` : '',
        serviceAlias && serviceAlias !== label && serviceAlias !== value ? `组件：${serviceAlias}` : '',
        value && value !== serviceAlias && value !== label ? `ID：${value}` : ''
      ].filter(Boolean).join(' / ')
      const ports = direction === 'in' ? currentPorts : getComponentPorts(item)
      seen.add(value)
      options.push({
        value,
        label,
        displayLabel,
        appName,
        groupName: appName,
        serviceAlias,
        ...(routeInfo.appID && routeInfo.componentID ? { routeInfo } : {}),
        secondaryLabel,
        ports,
        searchText: [label, displayLabel, appName, serviceAlias, value, ports.join(' ')]
          .filter(Boolean)
          .join(' ')
      })
      return options
    }, [])
    .sort((left, right) => {
      const appCompare = String(left.appName || '').localeCompare(String(right.appName || ''), 'zh-CN')
      if (appCompare !== 0) {
        return appCompare
      }
      return String(left.label || left.value).localeCompare(String(right.label || right.value), 'zh-CN')
    })
}

const buildNetworkDependencySnapshot = (dependencies = {}, reverseDependencies = {}, portsResponse = {}) => {
  const dependencyList = getResponseList(dependencies)
  const reverseDependencyList = getResponseList(reverseDependencies)
  const currentPorts = normalizePortList([
    getBeanPorts(dependencies),
    getBeanPorts(reverseDependencies),
    getCurrentComponentPorts(portsResponse)
  ])
  const componentLabels = {
    ...buildComponentLabelMap(dependencyList),
    ...buildComponentLabelMap(reverseDependencyList)
  }
  const componentRoutes = {
    ...buildComponentRouteMap(dependencyList),
    ...buildComponentRouteMap(reverseDependencyList)
  }
  return {
    loaded: true,
    inboundRules: buildAutomaticRules(reverseDependencyList, 'in', currentPorts),
    outboundRules: buildAutomaticRules(dependencyList, 'out'),
    currentPortOptions: currentPorts,
    componentLabels,
    componentRoutes
  }
}

export {
  buildAddRuleOptions,
  buildAutomaticRules,
  buildComponentLabelMap,
  buildComponentRouteMap,
  buildNetworkDependencySnapshot,
  getBeanPorts,
  getComponentAlias,
  getComponentApplicationName,
  getComponentDisplayName,
  getComponentPeer,
  getComponentPorts,
  getComponentQualifiedDisplayName,
  getComponentRuleDisplayName,
  getComponentRouteInfo,
  getResponseList,
  normalizePortList
}
