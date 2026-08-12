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

const getRouteAppID = row => {
  const data = row && typeof row === 'object' ? row : {}
  const value = firstValue([
    data.route_app_id,
    data.console_app_id,
    data.group_id,
    data.groupID,
    data.appID,
    data.app_id
  ])
  return isConsoleRouteAppID(value) ? value : ''
}

export {
  getRouteAppID
}
