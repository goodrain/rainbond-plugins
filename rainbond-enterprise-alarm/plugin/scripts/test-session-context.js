const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const babel = require('@babel/core');

const filename = path.resolve(__dirname, '../src/page/content/sessionContext.js');
const compiled = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
  filename,
  babelrc: false,
  configFile: false,
  presets: ['@babel/preset-env'],
}).code;
const loaded = { exports: {} };
vm.runInNewContext(compiled, { module: loaded, exports: loaded.exports, require, URLSearchParams, AbortController, setTimeout, clearTimeout });
const { checkAlarmSession, authStateForStatus } = loaded.exports;

const identity = { region: 'region-one', app: 'registered-app' };
function granted() {
  return { bean: { protocol: 1, user_id: 17, username: 'Fixture User', enterprise_id: 'fixture-enterprise',
    region_name: identity.region, plugin_id: 'rainbond-enterprise-alarm', region_app_id: identity.app, access: true, role: 'Admin' } };
}
function transport(status, payload = {}) {
  return async (url, options) => {
    assert.equal(url, '/console/regions/region-one/plugins/rainbond-enterprise-alarm/session-context');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { region_app_id: identity.app });
    assert.deepEqual({ ...options.headers }, { 'Content-Type': 'application/json' });
    assert(options.signal, 'entry checks must have a bounded request lifetime');
    return { status, json: async () => payload };
  };
}

test('the installed app binding enters through the current same-origin session only', async () => {
  const result = await checkAlarmSession(identity.region, identity.app, transport(200, granted()));
  assert.equal(result.state, 'ready');
});

test('invalid or foreign successful responses fail closed', async () => {
  for (const patch of [
    { protocol: true }, { protocol: 1.0 + 0.1 }, { protocol: '1' }, { user_id: 0 },
    { access: 'true' }, { role: 'Viewer' }, { region_name: 'other' }, { region_app_id: 'other' },
    { plugin_id: 'other' }, { enterprise_id: '' },
  ]) {
    const payload = granted();
    Object.assign(payload.bean, patch);
    assert.equal((await checkAlarmSession(identity.region, identity.app, transport(200, payload))).state, 'unavailable');
  }
});

test('authentication, permission, unsupported and unavailable states remain distinguishable', async () => {
  for (const [status, state] of [[401, 'expired'], [403, 'forbidden'], [404, 'unsupported'], [405, 'unsupported'], [500, 'unavailable'], [503, 'unavailable']]) {
    assert.equal(authStateForStatus(status), state);
    assert.equal((await checkAlarmSession(identity.region, identity.app, transport(status))).state, state);
  }
});

test('missing identity and transport errors cannot open the frame', async () => {
  let calls = 0;
  const unavailable = async () => { calls += 1; throw new Error('private transport details'); };
  assert.equal((await checkAlarmSession('', identity.app, unavailable)).state, 'unavailable');
  assert.equal((await checkAlarmSession(identity.region, '', unavailable)).state, 'unavailable');
  assert.equal(calls, 0);
  assert.deepEqual({ ...await checkAlarmSession(identity.region, identity.app, unavailable) }, { state: 'unavailable' });
  assert.equal((await checkAlarmSession(identity.region, identity.app,
    async () => ({ status: 200, json: async () => null }))).state, 'unavailable');
  assert.equal((await checkAlarmSession(identity.region, identity.app,
    async () => ({ status: 200, json: async () => { throw new Error('private body'); } }))).state, 'unavailable');
});
