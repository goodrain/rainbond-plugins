const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const PLUGIN_ID = 'rainbond-observability';

function test(name, fn) {
  fn();
  console.log(`ok - ${name}`);
}

function loadNetworkMonitoring() {
  const filename = path.join(__dirname, 'networkMonitoring.js');
  let source = fs.readFileSync(filename, 'utf8');
  source = source.replace(/export const /g, 'const ');
  source += '\nmodule.exports = { resolveComponentContext, resolveTeamPathFromRecord, getLatestTrendPoint, getPeakTrendValues, getRealtimeMetricPoint, getTeamThroughputItems, getWindowSeconds, getRouteThroughput, getDelayedQueryEndTime, buildWindowQueryParams, buildComponentDisplayMap, getComponentDisplayName, resolveRecordAppID, resolveRecordComponentID, normalizeSLAGatewayDomains, DEFAULT_REFRESH_INTERVAL_MS, REFRESH_INTERVAL_OPTIONS };';
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(__dirname);
  mod._compile(source, filename);
  return mod.exports;
}

const {
  resolveComponentContext,
  resolveTeamPathFromRecord,
  getLatestTrendPoint,
  getPeakTrendValues,
  getRealtimeMetricPoint,
  getTeamThroughputItems,
  getWindowSeconds,
  getRouteThroughput,
  getDelayedQueryEndTime,
  buildWindowQueryParams,
  buildComponentDisplayMap,
  getComponentDisplayName,
  resolveRecordAppID,
  resolveRecordComponentID,
  normalizeSLAGatewayDomains,
  DEFAULT_REFRESH_INTERVAL_MS,
  REFRESH_INTERVAL_OPTIONS,
} = loadNetworkMonitoring();

test('frontend plugin identity uses rainbond observability plugin id', function () {
  const pluginData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'pluginData.json'), 'utf8'));
  const contentSource = fs.readFileSync(path.join(__dirname, '..', 'pages', 'content', 'index.js'), 'utf8');
  const otherSource = fs.readFileSync(path.join(__dirname, '..', 'pages', 'other', 'index.js'), 'utf8');

  assert.equal(pluginData.name, PLUGIN_ID);
  assert.equal(pluginData.id, PLUGIN_ID);
  assert.equal(contentSource.includes(`/proxy/plugins/${PLUGIN_ID}/grafana/`), true);
  assert.equal(contentSource.includes(`/plugins/${PLUGIN_ID}`), true);
  assert.equal(otherSource.includes(`tab=${PLUGIN_ID}`), true);
});

test('resolveTeamPathFromRecord maps namespace to Rainbond team name via user teams', function () {
  const teamPath = resolveTeamPathFromRecord(
    { namespace: 'xuzl', team_alias: '研发团队' },
    {
      baseInfo: {
        currentUser: {
          teams: [
            { namespace: 'xuzl', team_name: '9tmvzlgs', team_alias: '研发团队' },
          ],
        },
      },
    },
  );

  assert.equal(teamPath, '9tmvzlgs');
});

test('resolveTeamPathFromRecord does not use namespace as team route fallback', function () {
  const teamPath = resolveTeamPathFromRecord({ namespace: 'xuzl' }, {});

  assert.equal(teamPath, '');
});

test('resolveComponentContext reads component id from baseInfo', function () {
  const context = resolveComponentContext({
    baseInfo: {
      componentID: 'gr1ea4bc',
      appDetail: {
        group_name: 'demo-app',
      },
    },
  });

  assert.equal(context.componentID, 'gr1ea4bc');
  assert.equal(context.appName, 'demo-app');
});

test('resolveComponentContext falls back to service alias', function () {
  const context = resolveComponentContext({
    baseInfo: {
      appDetail: {
        service: {
          service_alias: 'grservice',
          service_cname: 'web',
        },
      },
    },
  });

  assert.equal(context.componentID, 'grservice');
  assert.equal(context.name, 'web');
});

test('resolveComponentContext prefers service alias used by route-level buckets', function () {
  const context = resolveComponentContext({
    baseInfo: {
      componentID: 'gr-alias',
      service_alias: 'gr-alias',
      appDetail: {
        service: {
          service_id: 'svc-real-id',
          service_alias: 'gr-alias',
        },
      },
    },
  });

  assert.equal(context.componentID, 'gr-alias');
});

test('resolveComponentContext reads component id from current url query', function () {
  global.window = {
    location: {
      hash: '#/team/t1/region/r1/apps/1023/overview?type=components&componentID=grquery&tab=plugin',
    },
  };

  const context = resolveComponentContext({});

  assert.equal(context.componentID, 'grquery');

  delete global.window;
});

test('getLatestTrendPoint returns partial preview point', function () {
  const latest = getLatestTrendPoint([
    { timestamp: 1000, request_per_second: 4 },
    { timestamp: 1005, request_per_second: 9, partial: true },
  ]);

  assert.equal(latest.timestamp, 1005);
  assert.equal(latest.partial, true);
});

test('getPeakTrendValues ignores partial preview point', function () {
  const peaks = getPeakTrendValues([
    { timestamp: 1000, request_per_second: 4, avg_latency_ms: 10 },
    { timestamp: 1005, request_per_second: 99, avg_latency_ms: 80, partial: true },
  ]);

  assert.equal(peaks.request_per_second, 4);
  assert.equal(peaks.avg_latency_ms, 10);
});

test('getRealtimeMetricPoint prefers overview realtime fields', function () {
  const realtime = getRealtimeMetricPoint(
    {
      realtime_request_per_second: 12,
      realtime_egress_bytes_per_sec: 2048,
      realtime_error_rate: 0.2,
      realtime_avg_latency_ms: 80,
    },
    [
      { timestamp: 1005, request_per_second: 1, egress_bytes_per_sec: 2, error_rate: 0.01, avg_latency_ms: 10 },
    ],
  );

  assert.equal(realtime.request_per_second, 12);
  assert.equal(realtime.egress_bytes_per_sec, 2048);
  assert.equal(realtime.error_rate, 0.2);
  assert.equal(realtime.avg_latency_ms, 80);
});

test('getRealtimeMetricPoint falls back to latest trend point for old responses', function () {
  const realtime = getRealtimeMetricPoint({}, [
    { timestamp: 1005, request_per_second: 9, egress_bytes_per_sec: 512, error_rate: 0.1, avg_latency_ms: 32 },
  ]);

  assert.equal(realtime.request_per_second, 9);
  assert.equal(realtime.egress_bytes_per_sec, 512);
  assert.equal(realtime.error_rate, 0.1);
  assert.equal(realtime.avg_latency_ms, 32);
});

test('getRealtimeMetricPoint does not use window aggregate fields as realtime values', function () {
  const realtime = getRealtimeMetricPoint({
    throughput_per_second: 6,
    egress_bytes_per_sec: 1024,
    error_rate: 0.03,
    avg_latency_ms: 45,
  }, []);

  assert.equal(realtime.request_per_second, 0);
  assert.equal(realtime.egress_bytes_per_sec, 0);
  assert.equal(realtime.error_rate, 0);
  assert.equal(realtime.avg_latency_ms, 0);
});

test('refresh interval defaults to 10 seconds and omits 2 second option', function () {
  assert.equal(DEFAULT_REFRESH_INTERVAL_MS, 10000);
  assert.equal(REFRESH_INTERVAL_OPTIONS.some(item => item.value === 2000), false);
  assert.equal(REFRESH_INTERVAL_OPTIONS[0].value, 5000);
});

test('platform page uses consolidated app rankings request with legacy fallback', function () {
  const contentSource = fs.readFileSync(path.join(__dirname, '..', 'pages', 'content', 'index.js'), 'utf8');

  assert.equal(contentSource.includes('getPlatformAppRankings'), true);
  assert.equal(contentSource.includes('fetchPlatformAppRankings'), true);
  assert.equal(contentSource.includes('fallbackPlatformAppRankings'), true);
});

test('getTeamThroughputItems aggregates app throughput by team', function () {
  const teams = getTeamThroughputItems([
    {
      app_id: 'app-a',
      app_name: '订单服务',
      team_name: 'team-a',
      team_alias: '研发团队',
      request_count: 100,
      error_count: 5,
      throughput_per_second: 20,
    },
    {
      app_id: 'app-b',
      app_name: '支付服务',
      team_name: 'team-a',
      team_alias: '研发团队',
      request_count: 50,
      error_count: 0,
      throughput_per_second: 30,
    },
    {
      app_id: 'app-c',
      app_name: '文档服务',
      team_name: 'team-b',
      team_alias: '运营团队',
      request_count: 60,
      error_count: 6,
      throughput_per_second: 10,
    },
  ]);

  assert.equal(teams.length, 2);
  assert.equal(teams[0].name, '研发团队');
  assert.equal(teams[0].request_count, 150);
  assert.equal(teams[0].error_count, 5);
  assert.equal(teams[0].app_count, 2);
  assert.equal(teams[0].top_app_name, '支付服务');
  assert.equal(teams[0].top_app_throughput_per_second, 30);
  assert.equal(teams[0].throughput_per_second, 50);
  assert.equal(Number(teams[0].error_rate.toFixed(4)), 0.0333);
});

test('getTeamThroughputItems merges unknown team sentinel records by namespace', function () {
  const teams = getTeamThroughputItems([
    {
      app_id: '9',
      team_id: 'unknown_team',
      namespace: 'rbd-prd',
      request_count: 331,
      error_count: 6,
      throughput_per_second: 1.1033333333,
    },
    {
      app_id: '4',
      namespace: 'rbd-prd',
      request_count: 3,
      error_count: 0,
      throughput_per_second: 0.01,
    },
    {
      app_id: '3124',
      namespace: 'rbd-prd',
      request_count: 2,
      error_count: 0,
      throughput_per_second: 0.0066666667,
    },
  ]);

  assert.equal(teams.length, 1);
  assert.equal(teams[0].team_id, '');
  assert.equal(teams[0].namespace, 'rbd-prd');
  assert.equal(teams[0].name, 'rbd-prd');
  assert.equal(teams[0].request_count, 336);
  assert.equal(teams[0].app_count, 3);
});

test('getRouteThroughput uses the selected query window', function () {
  assert.equal(getWindowSeconds('5m'), 300);
  assert.equal(getWindowSeconds('10m'), 600);
  assert.equal(getWindowSeconds('30m'), 1800);
  assert.equal(getRouteThroughput({ request_count: 600 }, '10m'), 1);
});

test('buildWindowQueryParams delays end_time by 6 seconds', function () {
  const nineOClock = Date.UTC(2026, 0, 1, 9, 0, 0);
  const params = buildWindowQueryParams('5m', { limit: 10 }, nineOClock);

  assert.equal(params.window, '5m');
  assert.equal(params.limit, 10);
  assert.equal(params.end_time, Date.UTC(2026, 0, 1, 8, 59, 54) / 1000);
  assert.equal(getDelayedQueryEndTime(nineOClock), params.end_time);
});

test('component display map resolves service alias to Chinese component name', function () {
  const map = buildComponentDisplayMap([
    {
      service_alias: 'gr1ea4bc',
      service_id: 'svc-real-id',
      service_cname: '网关测试组件',
    },
  ]);

  assert.equal(map.gr1ea4bc, '网关测试组件');
  assert.equal(map['svc-real-id'], '网关测试组件');
  assert.equal(getComponentDisplayName({ component_id: 'gr1ea4bc' }, map), '网关测试组件');
});

test('record component jump id only accepts real Rainbond component ids', function () {
  assert.equal(resolveRecordComponentID({ component_id: 'gr1ea4bc', service_alias: 'rainbond' }), 'gr1ea4bc');
  assert.equal(resolveRecordComponentID({ service_alias: 'rainbond' }), '');
  assert.equal(resolveRecordComponentID({ component_id: 'rainbond' }), '');
  assert.equal(resolveRecordComponentID({ service_id: 'gr707edd' }), 'gr707edd');
});

test('record app jump id only accepts numeric Rainbond app ids', function () {
  assert.equal(resolveRecordAppID({ app_id: '1023', region_app_id: '65f629e7622d450594e3f2e35f6de412' }), '1023');
  assert.equal(resolveRecordAppID({ app_id: '65f629e7622d450594e3f2e35f6de412' }), '');
  assert.equal(resolveRecordAppID({ region_app_id: '65f629e7622d450594e3f2e35f6de412' }), '');
  assert.equal(resolveRecordAppID({ group_id: 1136 }), '1136');
});

test('normalizeSLAGatewayDomains filters wildcard hosts and deduplicates domains', function () {
  const result = normalizeSLAGatewayDomains([
    {
      name: 'route-a',
      protocol: 'HTTPS',
      service_alias: 'grweb',
      component_name: 'Web 服务',
      match: {
        hosts: ['Demo.Example.com', '*.example.com', 'demo.example.com'],
        paths: ['/'],
      },
    },
    {
      name: 'route-b',
      match: {
        hosts: ['api.example.com'],
        paths: ['/api'],
      },
    },
  ]);

  assert.equal(result.items.length, 2);
  assert.equal(result.selection_required, true);
  assert.equal(result.default_domain, '');
  assert.equal(result.items[0].domain, 'demo.example.com');
  assert.equal(result.items[0].scheme, 'https');
  assert.equal(result.items[0].url, 'https://demo.example.com/');
  assert.equal(result.items[0].component_name, 'Web 服务');
  assert.equal(result.items[1].domain, 'api.example.com');
  assert.equal(result.items[1].scheme, 'http');
});

test('normalizeSLAGatewayDomains selects the only gateway domain by default', function () {
  const result = normalizeSLAGatewayDomains([
    {
      match: {
        hosts: ['app.example.com'],
      },
    },
  ]);

  assert.equal(result.items.length, 1);
  assert.equal(result.default_domain, 'app.example.com');
  assert.equal(result.selection_required, false);
});
