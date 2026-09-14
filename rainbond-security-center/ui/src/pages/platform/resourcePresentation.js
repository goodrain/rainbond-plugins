const trimValue = value => {
  if (value === undefined || value === null) {
    return ''
  }
  return String(value).trim()
}

const firstValue = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = trimValue(source[index])
    if (value) {
      return value
    }
  }
  return ''
}

const isConsoleRouteAppID = value => /^[1-9]\d*$/.test(trimValue(value))

const firstConsoleRouteAppID = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = trimValue(source[index])
    if (isConsoleRouteAppID(value)) {
      return value
    }
  }
  return ''
}

const getResourceKind = row => {
  const data = row && typeof row === 'object' ? row : {}
  return firstValue([
    data.resource_kind,
    data.resourceKind,
    data.resource_type,
    data.resourceType,
    data.kind
  ])
}

const getResourceName = row => {
  const data = row && typeof row === 'object' ? row : {}
  return firstValue([data.resource_name, data.resourceName])
}

const getRouteIdentity = row => {
  const data = row && typeof row === 'object' ? row : {}
  const value = firstValue([
    data.service_id,
    data.route_app_id,
    data.console_app_id,
    data.group_id,
    data.groupID,
    data.appID,
    data.app_id
  ])
  if (value === trimValue(data.service_id)) {
    return value
  }
  return isConsoleRouteAppID(value) ? value : ''
}

const getRawComponentName = row => {
  const data = row && typeof row === 'object' ? row : {}
  return firstValue([
    data.service_cname,
    data.component_display_name,
    data.service_name,
    data.component_name,
    data.component,
    data.service_alias
  ])
}

const getComponentAlias = row => {
  const data = row && typeof row === 'object' ? row : {}
  return firstValue([
    data.component,
    data.service_alias,
    data.component_alias
  ])
}

const isResourceOnlyRow = row => {
  const resourceKind = getResourceKind(row)
  const resourceName = getResourceName(row)
  const componentName = getRawComponentName(row)
  return !!resourceKind && !!resourceName && componentName === resourceName && !getRouteIdentity(row)
}

const getAssociatedComponent = row => {
  if (isResourceOnlyRow(row)) {
    return { name: '', alias: '' }
  }
  const name = getRawComponentName(row)
  const alias = getComponentAlias(row)
  return {
    name,
    alias: alias && alias !== name ? alias : ''
  }
}

const getResourceTypeLabel = (row, options = {}) => {
  if (options.hasComponentRoute) {
    return '平台组件'
  }
  return firstValue([
    getResourceKind(row),
    row && row.resource_type_label
  ])
}

const getResourceObject = (row, issue, options = {}) => {
  if (options.hasComponentRoute) {
    const component = getAssociatedComponent(row)
    const name = firstValue([
      row && row.service_cname,
      row && row.component_display_name,
      issue && issue.service_cname,
      issue && issue.component_display_name,
      component.name,
      getRawComponentName(row),
      getResourceName(row)
    ])
    return {
      name,
      alias: '',
      linkable: !!name
    }
  }

  if (options.hasK8sRoute) {
    const name = firstValue([
      row && row.k8s_resource_name,
      row && row.k8sResourceName
    ])
    const displayName = getResourceName(row)
    return {
      name,
      alias: displayName && displayName !== name ? displayName : '',
      linkable: !!name
    }
  }

  return {
    name: firstValue([
      row && row.service_cname,
      row && row.component_display_name,
      issue && issue.service_cname,
      issue && issue.component_display_name,
      getResourceName(row),
      row && row.component,
      row && row.service_alias,
      row && row.image,
      issue && issue.resource_name,
      issue && issue.component
    ]),
    alias: '',
    linkable: false
  }
}

const getIssueResourceObjectType = row => firstValue([
  getResourceKind(row),
  row && row.resource_type_label
])

const normalizeList = value => {
  if (Array.isArray(value)) {
    return value
  }
  return []
}

const mergeIssueResourceIdentity = (issue = {}, resource = {}) => ({
  ...issue,
  ...resource,
  team_name: firstValue([resource.team_name, issue.team_name]),
  tenant_name: firstValue([resource.tenant_name, issue.tenant_name]),
  route_team_name: firstValue([resource.route_team_name, issue.route_team_name]),
  component: firstValue([resource.component, resource.service_alias, issue.component, issue.service_alias]),
  service_alias: firstValue([resource.service_alias, resource.component, issue.service_alias, issue.component])
})

const getConsoleComponentLookup = (row, getTeamName) => {
  const data = row && typeof row === 'object' ? row : {}
  const teamName = firstValue([
    typeof getTeamName === 'function' ? getTeamName(data) : '',
    data.route_team_name,
    data.tenant_name,
    data.team_name
  ])
  const serviceAlias = firstValue([
    data.service_alias,
    data.component,
    data.component_alias
  ])
  if (!teamName || !serviceAlias || isResourceOnlyRow(data)) {
    return null
  }
  return {
    key: `${teamName}\u0000${serviceAlias}`,
    team_name: teamName,
    service_alias: serviceAlias
  }
}

const collectConsoleComponentQueries = (issues, getTeamName) => {
  const queries = {}
  normalizeList(issues).forEach(issue => {
    const resources = normalizeList(issue && issue.resources)
    const sources = resources.length ? resources : [issue]
    sources.forEach(resource => {
      const lookup = getConsoleComponentLookup(
        mergeIssueResourceIdentity(issue, resource),
        getTeamName
      )
      if (lookup) {
        queries[lookup.key] = lookup
      }
    })
  })
  return Object.keys(queries).map(key => queries[key])
}

const enrichResourceWithConsoleComponent = (issue, resource, components, getTeamName) => {
  const merged = mergeIssueResourceIdentity(issue, resource)
  const lookup = getConsoleComponentLookup(merged, getTeamName)
  const component = lookup && components && components[lookup.key]
  if (!component) {
    return resource
  }
  const serviceCName = firstValue([
    component.service_cname,
    component.component_display_name,
    component.component_cname
  ])
  const routeAppID = firstConsoleRouteAppID([
    component.route_app_id,
    component.console_app_id,
    component.group_id,
    component.groupID,
    component.appID,
    component.app_id
  ])
  return {
    ...resource,
    ...(serviceCName
      ? {
          service_cname: serviceCName,
          component_display_name: serviceCName
        }
      : {}),
    ...(routeAppID ? { route_app_id: routeAppID } : {})
  }
}

const enrichIssuesWithConsoleComponents = (issues, components, getTeamName) => ({
  ...(issues || {}),
  items: normalizeList(issues && issues.items).map(issue => {
    const resources = normalizeList(issue && issue.resources)
    if (!resources.length) {
      return enrichResourceWithConsoleComponent(issue, issue, components, getTeamName)
    }
    return {
      ...issue,
      resources: resources.map(resource => enrichResourceWithConsoleComponent(
        issue,
        resource,
        components,
        getTeamName
      ))
    }
  })
})

export {
  getAssociatedComponent,
  collectConsoleComponentQueries,
  enrichIssuesWithConsoleComponents,
  getResourceObject,
  getResourceTypeLabel,
  getIssueResourceObjectType,
  getResourceKind,
  isResourceOnlyRow
}
