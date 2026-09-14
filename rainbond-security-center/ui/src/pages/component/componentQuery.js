const firstValue = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = source[index]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim()
    }
  }
  return ''
}

const buildComponentQuery = ({ baseInfo = {}, route = {} } = {}) => {
  const service = baseInfo.service || {}
  const component = baseInfo.component || {}
  const routeAlias = firstValue([
    route.component_id,
    route.componentID,
    route.service_alias,
    route.app_alias
  ])
  const contextAlias = firstValue([
    baseInfo.service_alias,
    baseInfo.app_alias,
    baseInfo.component_alias,
    baseInfo.componentID,
    baseInfo.serviceAlias,
    service.service_alias,
    service.app_alias,
    component.service_alias,
    component.app_alias,
    component.component_alias,
    baseInfo.component_name,
    baseInfo.service_name
  ])
  const serviceAlias = firstValue([routeAlias, contextAlias])
  const serviceID = firstValue([
    baseInfo.service_id,
    baseInfo.serviceId,
    baseInfo.component_id,
    baseInfo.componentId,
    service.service_id,
    component.service_id
  ])
  const contextMatchesRoute = !routeAlias || !contextAlias || routeAlias === contextAlias
  const trustedServiceID = contextMatchesRoute && serviceID && serviceID !== serviceAlias
    ? serviceID
    : ''

  return {
    team_name: firstValue([
      route.team_name,
      route.tenant_name,
      baseInfo.team_name,
      baseInfo.tenant_name
    ]),
    namespace: firstValue([
      route.namespace,
      route.team_namespace,
      baseInfo.namespace,
      baseInfo.team_namespace,
      baseInfo.currentTeam && baseInfo.currentTeam.namespace
    ]),
    region_name: firstValue([
      route.region_name,
      route.regionName,
      baseInfo.region_name,
      baseInfo.regionName
    ]),
    service_alias: serviceAlias,
    service_id: trustedServiceID
  }
}

const isComponentReportQueryReady = (query = {}) => {
  const componentIdentity = firstValue([query.service_alias, query.service_id])
  const authoritativeIdentity = firstValue([query.namespace, query.service_id])
  return !!(query.region_name && componentIdentity && authoritativeIdentity)
}

const getComponentReportQueryKey = (query = {}) => {
  return [
    query.team_name,
    query.namespace,
    query.region_name,
    query.service_alias,
    query.service_id
  ].map(value => String(value || '').trim()).join('\u0000')
}

export {
  buildComponentQuery,
  getComponentReportQueryKey,
  isComponentReportQueryReady
}
