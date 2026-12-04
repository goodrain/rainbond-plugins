const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadTeamContext = () => {
  const filename = path.join(__dirname, 'teamContext.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    URLSearchParams
  }
  const script = new vm.Script(`${source}
module.exports = {
  TEAM_CONTEXT_HEADER,
  encodeTeamContextHeader,
  extractEnterpriseId,
  normalizeTeamContext,
  normalizeTeamNamesResponse
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const loadApi = request => {
  const filename = path.join(__dirname, 'index.js')
  const teamContext = loadTeamContext()
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/import request from '\.\.\/utils\/request'\n/, '')
    .replace(/import pluginData from '\.\.\/pluginData\.json'\n/, '')
    .replace(/import \{ unwrapConsolePayload \} from '\.\/consoleResponse'\n/, '')
    .replace(/import \{[\s\S]*?\} from '\.\/teamContext'\n/, '')
    .replace(/export\s+async\s+function/g, 'async function')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    URLSearchParams,
    window: { location: { hash: '', pathname: '/', search: '' } },
    request,
    pluginData: { id: 'rainbond-security-center' },
    unwrapConsolePayload: response => {
      const payload = response && response.data ? response.data : {}
      if (Number(payload.code) >= 400) {
        throw new Error(payload.msg_show || payload.msg || 'request failed')
      }
      return payload.data || payload
    },
    ...teamContext
  }
  const script = new vm.Script(`${source}
module.exports = {
  fetchEnterpriseTeams,
  fetchEnterpriseTeamContext,
  fetchEnterpriseAppComponents,
  fetchConsoleComponentInfo,
  fetchScanHistory,
  fetchDatabaseStatus,
  startComponentScan
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const ok = payload => Promise.resolve({ data: { code: 200, ...payload } })

async function testEnterpriseTeamsEmptyDoesNotFallbackToMyTeamsScope() {
  const calls = []
  const api = loadApi(url => {
    calls.push(url)
    if (url.endsWith('/teams')) {
      return ok({ bean: { list: [] } })
    }
    if (url.endsWith('/myteams')) {
      return ok({ list: [{ team_name: 'ie0wlhx4', team_alias: '平台插件', namespace: 'rbd-plugins' }] })
    }
    if (url.endsWith('/team_names')) {
      return ok({ bean: { tenant_names: ['zq', 'zqh', 'rbd-plugins'] } })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const context = await api.fetchEnterpriseTeamContext({ enterprise_id: 'eid-demo' })

  assert.deepStrictEqual(calls, [
    '/console/enterprise/eid-demo/teams'
  ])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(context)), {
    teams: [],
    strict: true
  })
}

async function testEnterpriseTeamsFailureDoesNotFallbackToMyTeamsScope() {
  const calls = []
  const api = loadApi(url => {
    calls.push(url)
    if (url.endsWith('/teams')) {
      return Promise.reject(new Error('timeout'))
    }
    if (url.endsWith('/myteams')) {
      return ok({ list: [{ team_name: 'admin', team_alias: 'admin 工作空间', namespace: 'admin' }] })
    }
    throw new Error(`unexpected request ${url}`)
  })

  let error = null
  try {
    await api.fetchEnterpriseTeamContext({ enterprise_id: 'eid-demo' })
  } catch (caught) {
    error = caught
  }

  assert(error)
  assert.deepStrictEqual(calls, [
    '/console/enterprise/eid-demo/teams'
  ])
}

async function testMergeMyTeamsOnlyEnrichesEnterpriseTeams() {
  const calls = []
  const api = loadApi(url => {
    calls.push(url)
    if (url.endsWith('/teams')) {
      return ok({
        bean: {
          list: [
            { team_name: 'admin', team_alias: 'admin 工作空间', namespace: 'admin' },
            { team_name: 'zq', team_alias: 'zq', namespace: 'zq' }
          ],
          total_count: 6
        }
      })
    }
    if (url.endsWith('/myteams')) {
      return ok({
        list: [
          { team_name: 'admin', team_alias: 'admin 工作空间', namespace: 'admin', region_list: [{ region_name: 'rainbond' }] },
          { team_name: 'zq', team_alias: 'zq', namespace: 'zq', region_list: [{ region_name: 'rainbond' }] }
        ]
      })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const context = await api.fetchEnterpriseTeamContext({ enterprise_id: 'eid-demo' })

  assert.deepStrictEqual(calls, [
    '/console/enterprise/eid-demo/teams',
    '/console/enterprise/eid-demo/myteams'
  ])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(context.teams.map(item => item.team_name))), ['admin', 'zq'])
  assert.strictEqual(context.teams[1].route_team_name, 'zq')
  assert.strictEqual(context.teams[1].region_name, 'rainbond')
}

async function testTeamNamesAreNotUsedAsStrictEnterpriseScope() {
  const calls = []
  const api = loadApi(url => {
    calls.push(url)
    if (url.endsWith('/teams')) {
      return ok({ list: [] })
    }
    if (url.endsWith('/team_names')) {
      return ok({ bean: { tenant_names: ['zq', 'rbd-plugins', ''] } })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const context = await api.fetchEnterpriseTeamContext({ enterprise_id: 'eid-demo' })

  assert.deepStrictEqual(calls, [
    '/console/enterprise/eid-demo/teams'
  ])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(context.teams)), [])
}

async function testFetchEnterpriseAppComponentsUsesEnterpriseAppEndpointForNumericAppID() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    if (url === '/console/enterprise/eid-demo/app/171/components') {
      return ok({
        list: [
          {
            service_id: 'svc-171',
            service_alias: 'gr171dbc',
            service_cname: '网关服务'
          }
        ],
        total_count: 1
      })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const response = await api.fetchEnterpriseAppComponents({ enterprise_id: 'eid-demo' }, '171')

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].options.method, 'get')
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[0].options.params)), { page: 1, page_size: 1000 })
  assert.deepStrictEqual(JSON.parse(JSON.stringify(response)), {
    list: [
      {
        service_id: 'svc-171',
        service_alias: 'gr171dbc',
        service_cname: '网关服务'
      }
    ],
    total: 1
  })
}

async function testFetchEnterpriseAppComponentsSkipsAliasAppID() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    throw new Error(`unexpected request ${url}`)
  })

  const response = await api.fetchEnterpriseAppComponents(
    { enterprise_id: 'eid-demo' },
    '12ad50f2f5e047ab9efa1002ad89119d'
  )

  assert.deepStrictEqual(calls, [])
  assert.deepStrictEqual(JSON.parse(JSON.stringify(response)), {
    list: [],
    total: 0,
    skipped_invalid_app_id: true
  })
}

async function testFetchConsoleComponentInfoUsesTeamComponentDetailEndpoint() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    if (url === '/console/teams/zq/apps/gr171dbc/detail') {
      return ok({
        bean: {
          service: {
            service_id: 'svc-171',
            service_alias: 'gr171dbc',
            service_cname: '网关服务'
          }
        }
      })
    }
    throw new Error(`unexpected request ${url}`)
  })

  const response = await api.fetchConsoleComponentInfo({}, {
    team_name: 'zq',
    component: 'gr171dbc'
  })

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].options.method, 'get')
  assert.deepStrictEqual(JSON.parse(JSON.stringify(response)), {
    service_id: 'svc-171',
    service_alias: 'gr171dbc',
    service_cname: '网关服务'
  })
}

async function testFetchScanHistoryUsesTheSameTeamScopeAsTheDashboard() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    return ok({ data: { items: [] } })
  })
  const teamContext = {
    strict: true,
    teams: [{ team_name: 'team-a', namespace: 'team-a' }]
  }

  await api.fetchScanHistory({ region_name: 'rainbond' }, { teamContext })

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].url, '/console/regions/rainbond/backend/plugins/rainbond-security-center/api/v1/scans')
  assert.ok(calls[0].options.headers['X-Rainbond-Team-Context'])
}

async function testStartComponentScanForwardsKubernetesNamespace() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    return ok({ data: { status: 'triggered' } })
  })

  await api.startComponentScan({ region_name: 'rainbond' }, {
    team_name: 'oyql35ju',
    namespace: 'zqh',
    region_name: 'rainbond',
    service_alias: 'grd82167',
    service_id: 'bcdcbd64a80243bf9be22edc769d7eef'
  })

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].options.method, 'post')
  assert.strictEqual(calls[0].options.data.namespace, 'zqh')
}

async function testFetchDatabaseStatusUsesIndependentReadOnlyEndpoint() {
  const calls = []
  const api = loadApi((url, options) => {
    calls.push({ url, options })
    return ok({ data: { status: 'unknown' } })
  })
  const result = await api.fetchDatabaseStatus({ region_name: 'test-region' })
  assert.strictEqual(calls[0].url, '/console/regions/test-region/backend/plugins/rainbond-security-center/api/v1/database-status')
  assert.strictEqual(calls[0].options.method, 'get')
  assert.strictEqual(result.status, 'unknown')
  assert.strictEqual(result.updated_at, undefined)
}

Promise.resolve()
  .then(testFetchDatabaseStatusUsesIndependentReadOnlyEndpoint)
  .then(testEnterpriseTeamsEmptyDoesNotFallbackToMyTeamsScope)
  .then(testEnterpriseTeamsFailureDoesNotFallbackToMyTeamsScope)
  .then(testMergeMyTeamsOnlyEnrichesEnterpriseTeams)
  .then(testTeamNamesAreNotUsedAsStrictEnterpriseScope)
  .then(testFetchEnterpriseAppComponentsUsesEnterpriseAppEndpointForNumericAppID)
  .then(testFetchEnterpriseAppComponentsSkipsAliasAppID)
  .then(testFetchConsoleComponentInfoUsesTeamComponentDetailEndpoint)
  .then(testFetchScanHistoryUsesTheSameTeamScopeAsTheDashboard)
  .then(testStartComponentScanForwardsKubernetesNamespace)
