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

const workloadRouteMeta = {
  deployment: { resource: 'deployments', group: 'apps' },
  deployments: { resource: 'deployments', group: 'apps' },
  replicaset: { resource: 'replicasets', group: 'apps' },
  replicasets: { resource: 'replicasets', group: 'apps' },
  statefulset: { resource: 'statefulsets', group: 'apps' },
  statefulsets: { resource: 'statefulsets', group: 'apps' },
  daemonset: { resource: 'daemonsets', group: 'apps' },
  daemonsets: { resource: 'daemonsets', group: 'apps' },
  job: { resource: 'jobs', group: 'batch' },
  jobs: { resource: 'jobs', group: 'batch' },
  cronjob: { resource: 'cronjobs', group: 'batch' },
  cronjobs: { resource: 'cronjobs', group: 'batch' }
}

const buildK8sResourceRoute = ({ teamName, regionName, resourceKind, resourceName } = {}) => {
  const kind = trimValue(resourceKind).toLowerCase()
  const name = trimValue(resourceName)
  if (!teamName || !regionName || !kind || !name) {
    return ''
  }
  const prefix = `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/k8s-center`
  const workload = workloadRouteMeta[kind]
  if (workload) {
    const resource = workload.resource
    return `${prefix}/workloads/${resource}/${encodeURIComponent(name)}?group=${workload.group}&tab=workload&version=v1&workloadKind=${resource}`
  }
  if (kind === 'pod' || kind === 'pods') {
    return `${prefix}/pods/${encodeURIComponent(name)}`
  }
  if (kind === 'service' || kind === 'services') {
    return `${prefix}/services/${encodeURIComponent(name)}`
  }
  return ''
}

export {
  buildComponentRoute,
  buildK8sResourceRoute,
  getRouteAppID
}
