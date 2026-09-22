const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const filename = path.join(__dirname, 'componentContext.js')
const source = fs.readFileSync(filename, 'utf8').replace(/export\s*\{[\s\S]*?\}\s*$/, '')
const sandbox = { module: { exports: {} }, exports: {} }

new vm.Script(
  `${source}\nmodule.exports = { resolveComponentContext }`,
  { filename }
).runInNewContext(sandbox)

const { resolveComponentContext } = sandbox.module.exports

const fullContext = resolveComponentContext({
  baseInfo: {
    appDetail: {
      service: {
        service_id: 'service-123',
        service_alias: 'gr123',
        service_cname: '订单服务',
      },
    },
  },
  globalUtile: {
    getSlidePanelComponentID: () => 'gr123',
    getCurrRegionName: () => 'rainbond',
  },
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(fullContext)), {
  componentId: 'gr123',
  componentName: '订单服务',
  region: 'rainbond',
})

const hostWithoutAppDetail = resolveComponentContext({
  baseInfo: {
    service_alias: 'gr456',
    region_name: 'rainbond',
  },
  globalUtile: {
    getSlidePanelComponentID: () => 'gr456',
  },
})

assert.strictEqual(
  hostWithoutAppDetail.componentName,
  'gr456',
  'component alias should be used when the host does not provide a display name'
)

const directNameContext = resolveComponentContext({
  baseInfo: {
    component_id: 'service-789',
    service_cname: '  支付服务  ',
    regionName: 'region-a',
  },
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(directNameContext)), {
  componentId: 'service-789',
  componentName: '支付服务',
  region: 'region-a',
})

console.log('SourceScan component context tests passed')
