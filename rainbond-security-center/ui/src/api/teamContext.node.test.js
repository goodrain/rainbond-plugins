const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadTeamContext = (testWindow, testDocument) => {
  const filename = path.join(__dirname, 'teamContext.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    URLSearchParams,
    window: testWindow,
    document: testDocument
  }
  const script = new vm.Script(`${source}
module.exports = {
  TEAM_CONTEXT_HEADER,
  extractEnterpriseId,
  normalizeTeamContext,
  normalizeTeamNamesResponse,
  encodeTeamContextHeader,
  isStrictEmptyTeamContext
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const {
  TEAM_CONTEXT_HEADER,
  extractEnterpriseId,
  normalizeTeamContext,
  normalizeTeamNamesResponse,
  encodeTeamContextHeader,
  isStrictEmptyTeamContext
} = loadTeamContext()

assert.strictEqual(TEAM_CONTEXT_HEADER, 'X-Rainbond-Team-Context')
assert.strictEqual(extractEnterpriseId({ enterprise_id: '597' }), '597')
assert.strictEqual(extractEnterpriseId({ eid: 'enterprise-a' }), 'enterprise-a')
assert.strictEqual(extractEnterpriseId({ currentEnterprise: { enterprise_id: 'current-enterprise' } }), 'current-enterprise')
assert.strictEqual(extractEnterpriseId({ currentUser: { enterprise_id: 'user-enterprise' } }), 'user-enterprise')
assert.strictEqual(extractEnterpriseId({ reduxInfo: { user: { currentUser: { enterprise_id: 'redux-enterprise' } } } }), 'redux-enterprise')
assert.strictEqual(extractEnterpriseId({ globalUtile: { getCurrEnterpriseId: () => 'global-enterprise' } }), 'global-enterprise')

const { extractEnterpriseId: extractEnterpriseIdFromRoute } = loadTeamContext({
  location: {
    pathname: '/',
    search: '',
    hash: '#/enterprise/597112a5f2584fe587062f1d7a61ecee/plugins/rainbond-security-center?regionName=rainbond'
  }
})
assert.strictEqual(extractEnterpriseIdFromRoute({}), '597112a5f2584fe587062f1d7a61ecee')

const { extractEnterpriseId: extractEnterpriseIdFromStorage } = loadTeamContext({
  location: { pathname: '/', search: '', hash: '' },
  localStorage: { getItem: key => (key === 'enterprise_id' ? 'stored-enterprise' : '') },
  sessionStorage: { getItem: () => '' }
})
assert.strictEqual(extractEnterpriseIdFromStorage({}), 'stored-enterprise')

const { extractEnterpriseId: extractEnterpriseIdFromCookie } = loadTeamContext(
  { location: { pathname: '/', search: '', hash: '' } },
  { cookie: 'enterprise_id=cookie-enterprise; token=hidden' }
)
assert.strictEqual(extractEnterpriseIdFromCookie({}), 'cookie-enterprise')

const context = normalizeTeamContext({
  list: [
    { team_name: 'team-a', team_alias: '研发团队', namespace: 'team-a' },
    { tenant_name: 'team-b', tenant_alias: '测试团队', namespace: 'team-b' },
    { team_name: 'ie0wlhx4', team_alias: '平台插件', namespace: 'rbd-plugins' },
    { team_alias: '不存在团队' }
  ]
})

const myTeamsContext = normalizeTeamContext({
  list: [
    { team_name: 'zq', team_alias: 'zq', region_list: [{ region_name: 'rainbond' }] }
  ]
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(myTeamsContext)), {
  strict: true,
  teams: [
    {
      team_name: 'zq',
      team_alias: 'zq',
      team_display_name: 'zq',
      namespace: 'zq',
      route_team_name: 'zq',
      region_name: 'rainbond'
    }
  ]
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(context)), {
  strict: true,
  teams: [
    { team_name: 'team-a', team_alias: '研发团队', team_display_name: '研发团队', namespace: 'team-a', route_team_name: 'team-a' },
    { team_name: 'team-b', team_alias: '测试团队', team_display_name: '测试团队', namespace: 'team-b', route_team_name: 'team-b' },
    { team_name: 'ie0wlhx4', team_alias: '平台插件', team_display_name: '平台插件', namespace: 'rbd-plugins', route_team_name: 'ie0wlhx4' }
  ]
})

const objectContext = normalizeTeamContext({
  bean: {
    list: {
      'team-c': {
        tenant_name: 'team-c',
        tenant_alias: 'team-c',
        display_name: '业务团队',
        namespace: 'team-c'
      }
    }
  }
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(objectContext)), {
  strict: true,
  teams: [
    { team_name: 'team-c', team_alias: 'team-c', team_display_name: '业务团队', namespace: 'team-c', route_team_name: 'team-c' }
  ]
})

const consoleGeneralMessageContext = normalizeTeamContext({
  bean: {
    list: [
      { team_name: 'admin', team_alias: 'admin 工作空间', namespace: 'admin' }
    ]
  },
  list: []
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(consoleGeneralMessageContext)), {
  strict: true,
  teams: [
    { team_name: 'admin', team_alias: 'admin 工作空间', team_display_name: 'admin 工作空间', namespace: 'admin', route_team_name: 'admin' }
  ]
})

const teamNamesContext = normalizeTeamNamesResponse({
  bean: {
    tenant_names: [
      {
        team_name: '平台插件',
        team_alias: 'rbd-plugins',
        namespace: 'rbd-plugins',
        team_display_name: '平台插件'
      }
    ]
  }
})

assert.deepStrictEqual(JSON.parse(JSON.stringify(teamNamesContext)), {
  strict_scope: true,
  list: [
    {
      team_name: 'rbd-plugins',
      team_alias: 'rbd-plugins',
      team_display_name: '平台插件',
      namespace: 'rbd-plugins',
      route_disabled: true
    }
  ]
})

const namespaceOnlyContext = normalizeTeamContext(teamNamesContext)
assert.deepStrictEqual(JSON.parse(JSON.stringify(namespaceOnlyContext)), {
  strict: true,
  teams: [
    {
      team_name: 'rbd-plugins',
      team_alias: 'rbd-plugins',
      team_display_name: '平台插件',
      namespace: 'rbd-plugins',
      route_disabled: true
    }
  ]
})

const header = encodeTeamContextHeader(context)
assert.strictEqual(typeof header, 'string')
assert.deepStrictEqual(JSON.parse(decodeURIComponent(header)), JSON.parse(JSON.stringify(context)))
assert.deepStrictEqual(JSON.parse(JSON.stringify(normalizeTeamContext({ list: [], strict_scope: false }))), {
  teams: [],
  strict: false
})
assert.deepStrictEqual(JSON.parse(decodeURIComponent(encodeTeamContextHeader({ teams: [], strict: true }))), {
  teams: [],
  strict: true
})
assert.strictEqual(encodeTeamContextHeader({ teams: [] }), '')
assert.strictEqual(isStrictEmptyTeamContext({ teams: [], strict: true }), true)
assert.strictEqual(isStrictEmptyTeamContext({ teams: [{ team_name: 'zq', namespace: 'zq' }], strict: true }), false)
assert.strictEqual(isStrictEmptyTeamContext({ teams: [], strict: false }), false)
