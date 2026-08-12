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
      row && row.component_display_name,
      row && row.service_cname,
      issue && issue.component_display_name,
      issue && issue.service_cname,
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

  return {
    name: firstValue([
      row && row.component_display_name,
      row && row.service_cname,
      issue && issue.component_display_name,
      issue && issue.service_cname,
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

export {
  getAssociatedComponent,
  getResourceObject,
  getResourceTypeLabel,
  getIssueResourceObjectType,
  getResourceKind,
  isResourceOnlyRow
}
