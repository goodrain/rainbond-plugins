const trimValue = value => {
  if (value === undefined || value === null) {
    return ''
  }
  return String(value).trim()
}

const isConsoleRouteAppID = value => /^[1-9]\d*$/.test(trimValue(value))

const getRouteAppID = row => {
  const data = row && typeof row === 'object' ? row : {}
  const candidates = [
    data.route_app_id,
    data.console_app_id,
    data.group_id,
    data.groupID,
    data.appID,
    data.app_id
  ]
  for (let index = 0; index < candidates.length; index += 1) {
    const value = trimValue(candidates[index])
    if (isConsoleRouteAppID(value)) {
      return value
    }
  }
  return ''
}

const buildComponentRoute = ({ teamName, regionName, appID, componentID } = {}) => {
  if (!teamName || !regionName || !appID || !componentID) {
    return ''
  }
  return `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/apps/${encodeURIComponent(appID)}/overview?type=components&componentID=${encodeURIComponent(componentID)}&tab=overview`
}

export {
  buildComponentRoute,
  getRouteAppID
}
