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
  getRouteAppID
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const { getRouteAppID } = loadRouteHelpers()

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
