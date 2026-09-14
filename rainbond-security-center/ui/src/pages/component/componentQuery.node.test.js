const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const filename = path.join(__dirname, 'componentQuery.js')
const source = fs.readFileSync(filename, 'utf8').replace(/export\s*\{[\s\S]*?\}\s*$/, '')
const sandbox = { module: { exports: {} }, exports: {} }
new vm.Script(`${source}\nmodule.exports = { buildComponentQuery, getComponentReportQueryKey, isComponentReportQueryReady }`, { filename }).runInNewContext(sandbox)
const {
  buildComponentQuery,
  getComponentReportQueryKey,
  isComponentReportQueryReady
} = sandbox.module.exports

const staleContext = buildComponentQuery({
  baseInfo: {
    team_name: 'oyql35ju',
    namespace: 'zqh',
    region_name: 'rainbond',
    service_alias: 'gr8a8482',
    service_id: '6147de31b1b142e28b4d1608ad8a8482'
  },
  route: {
    team_name: 'oyql35ju',
    region_name: 'rainbond',
    component_id: 'grd82167'
  }
})
assert.deepStrictEqual(JSON.parse(JSON.stringify(staleContext)), {
  team_name: 'oyql35ju',
  namespace: 'zqh',
  region_name: 'rainbond',
  service_alias: 'grd82167',
  service_id: ''
})

const matchingContext = buildComponentQuery({
  baseInfo: {
    team_name: 'oyql35ju',
    currentTeam: { namespace: 'zqh' },
    region_name: 'rainbond',
    service_alias: 'grd82167',
    service_id: 'bcdcbd64a80243bf9be22edc769d7eef'
  },
  route: { component_id: 'grd82167' }
})
assert.strictEqual(matchingContext.service_alias, 'grd82167')
assert.strictEqual(matchingContext.service_id, 'bcdcbd64a80243bf9be22edc769d7eef')
assert.strictEqual(matchingContext.namespace, 'zqh')

assert.strictEqual(buildComponentQuery({
  baseInfo: { service_alias: 'grd82167', service_id: 'grd82167' },
  route: {}
}).service_id, '')

const routeOnlyQuery = {
  team_name: 'oyql35ju',
  region_name: 'rainbond',
  service_alias: 'grd82167',
  service_id: ''
}
assert.strictEqual(
  isComponentReportQueryReady(routeOnlyQuery),
  false,
  'a route alias alone must stay loading until authoritative component context arrives'
)
assert.strictEqual(isComponentReportQueryReady({ ...routeOnlyQuery, namespace: 'zqh' }), true)
assert.strictEqual(isComponentReportQueryReady({ ...routeOnlyQuery, service_id: 'svc-demo-2048' }), true)
assert.strictEqual(isComponentReportQueryReady({ ...routeOnlyQuery, service_alias: '' }), false)

assert.notStrictEqual(
  getComponentReportQueryKey({ ...routeOnlyQuery, namespace: 'zqh' }),
  getComponentReportQueryKey({ ...routeOnlyQuery, namespace: 'zqh', service_id: 'svc-demo-2048' }),
  'the report must reload when the real service id becomes available'
)
