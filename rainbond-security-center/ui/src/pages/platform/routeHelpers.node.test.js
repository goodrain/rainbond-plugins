const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadRouteHelpers = () => {
  const filename = path.join(__dirname, 'routeHelpers.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {}
  }
  const script = new vm.Script(`${source}
module.exports = {
  buildComponentRoute,
  buildK8sResourceRoute,
  getRouteAppID
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const { buildComponentRoute, buildK8sResourceRoute, getRouteAppID } = loadRouteHelpers()

assert.strictEqual(getRouteAppID({
  app_id: '12ad50f2f5e047ab9efa1002ad89119d',
  group_id: '769',
  appID: ''
}), '769')

assert.strictEqual(getRouteAppID({
  app_id: '12ad50f2f5e047ab9efa1002ad89119d',
  group_id: '',
  appID: ''
}), '')

assert.strictEqual(getRouteAppID({
  app_id: '770',
  group_id: '',
  appID: ''
}), '770')

assert.strictEqual(getRouteAppID({
  route_app_id: '771',
  app_id: '12ad50f2f5e047ab9efa1002ad89119d',
  group_id: '769'
}), '771')

assert.strictEqual(getRouteAppID({
  console_app_id: '772',
  app_id: '12ad50f2f5e047ab9efa1002ad89119d'
}), '772')

assert.strictEqual(getRouteAppID({
  group_id: 'bcdcbd64a80243bf9be22edc769d7eef',
  app_id: '833'
}), '833')

assert.strictEqual(buildComponentRoute({
  teamName: 'oyql35ju',
  regionName: 'rainbond',
  appID: '833',
  componentID: 'grd82167'
}), '/team/oyql35ju/region/rainbond/apps/833/overview?type=components&componentID=grd82167&tab=overview')

assert.strictEqual(buildK8sResourceRoute({
  teamName: 'oyql35ju',
  regionName: 'rainbond',
  resourceKind: 'StatefulSet',
  resourceName: 'demo-2048-gr8a8482'
}), '/team/oyql35ju/region/rainbond/k8s-center/workloads/statefulsets/demo-2048-gr8a8482?group=apps&tab=workload&version=v1&workloadKind=statefulsets')

assert.strictEqual(buildK8sResourceRoute({
  teamName: 'team-a',
  regionName: 'region-a',
  resourceKind: 'Job',
  resourceName: 'backup-job'
}), '/team/team-a/region/region-a/k8s-center/workloads/jobs/backup-job?group=batch&tab=workload&version=v1&workloadKind=jobs')

assert.strictEqual(buildK8sResourceRoute({
  teamName: 'team-a',
  regionName: 'region-a',
  resourceKind: 'Pod',
  resourceName: 'api-7d9c4'
}), '/team/team-a/region/region-a/k8s-center/pods/api-7d9c4')

assert.strictEqual(buildK8sResourceRoute({
  teamName: 'team-a',
  regionName: 'region-a',
  resourceKind: 'RoleBinding',
  resourceName: 'read-secrets'
}), '')

assert.strictEqual(buildK8sResourceRoute({
  teamName: 'team-a',
  regionName: 'region-a',
  resourceKind: 'StatefulSet',
  resourceName: ''
}), '')
