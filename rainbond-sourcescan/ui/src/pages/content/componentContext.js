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

const resolveComponentContext = ({ baseInfo = {}, globalUtile = {} } = {}) => {
  const service = baseInfo.appDetail?.service || baseInfo.service || {}
  const component = baseInfo.component || {}
  const componentId = firstValue([
    typeof globalUtile.getSlidePanelComponentID === 'function'
      ? globalUtile.getSlidePanelComponentID()
      : '',
    baseInfo.componentID,
    baseInfo.component_id,
    baseInfo.service_id,
    baseInfo.service_alias,
    service.service_id,
    service.service_alias,
    component.component_id,
    component.service_id,
    component.service_alias,
  ])

  return {
    componentId,
    componentName: firstValue([
      baseInfo.service_cname,
      baseInfo.component_name,
      service.service_cname,
      service.component_name,
      component.service_cname,
      component.component_name,
      baseInfo.service_alias,
      service.service_alias,
      component.service_alias,
      componentId,
    ]),
    region: firstValue([
      typeof globalUtile.getCurrRegionName === 'function'
        ? globalUtile.getCurrRegionName()
        : '',
      baseInfo.region_name,
      baseInfo.regionName,
    ]),
  }
}

export { resolveComponentContext }
