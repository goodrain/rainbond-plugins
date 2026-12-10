const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const webRoot = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const ts = require(process.env.ALARM_TEST_TYPESCRIPT || path.join(webRoot, 'node_modules/typescript'));
const filename = path.join(webRoot, 'src/utils/hostSession.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

function load(pathname = '/console/regions/fixture/backend/plugins/rainbond-enterprise-alarm/') {
  const loaded = { exports: {} };
  const events = [];
  vm.runInNewContext(compiled, {
    exports: loaded.exports,
    module: loaded,
    require,
    window: { location: { pathname }, dispatchEvent(event) { events.push(event); } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    AbortController,
    setTimeout,
    clearTimeout,
  }, { filename });
  return { ...loaded.exports, events };
}

test('the web reads the actual server managed mode before handling user requests', async () => {
  const actual = load();
  assert.equal(actual.isRainbondManaged(), true, 'a proxied page must fail closed until mode is available');
  const mode = await actual.loadAuthenticationMode('/same-origin-base', async (url, options) => {
    assert.equal(url, '/same-origin-base/api/n9e/auth/mode');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert(options.signal);
    return { status: 200, json: async () => ({ err: '', dat: { protocol: 1, mode: 'rainbond' } }) };
  });
  assert.equal(mode, 'rainbond');
  assert.equal(actual.isRainbondManaged(), true);
  await assert.rejects(actual.loadAuthenticationMode('/base', async () => {
    throw new Error('private transport failure');
  }), (error) => error.authState === 'unavailable' && !error.message.includes('private'));
});

test('standalone mode stays local only after a valid server response', async () => {
  const actual = load('/standalone/');
  await actual.loadAuthenticationMode('', async () => ({ status: 200, json: async () => ({ err: '', dat: { protocol: 1, mode: 'local' } }) }));
  assert.equal(actual.isRainbondManaged(), false);
});

test('wrong mode/protocol or missing capability never opens local password fallback', async () => {
  for (const dat of [{ protocol: true, mode: 'rainbond' }, { protocol: '1', mode: 'rainbond' }, { protocol: 1, mode: 'unknown' }]) {
    const actual = load();
    await assert.rejects(actual.loadAuthenticationMode('/base', async () => ({ status: 200, json: async () => ({ err: '', dat }) })));
    assert.equal(actual.isRainbondManaged(), true);
  }
  const actual = load();
  await assert.rejects(actual.loadAuthenticationMode('/base', async () => ({ status: 404 })), (error) => error.authState === 'unsupported');
  assert.equal(actual.isRainbondManaged(), true);
  await assert.rejects(actual.loadAuthenticationMode('/base', async () => ({ status: 200,
    json: async () => ({ err: '', dat: { protocol: 1, mode: 'local' } }) })), (error) => error.authState === 'unsupported');
  assert.equal(actual.isRainbondManaged(), true, 'a misconfigured proxied installation must not enable independent login');
});

test('managed errors contain a stable UI state and never retain transport data', () => {
  const actual = load();
  for (const [status, state] of [[401, 'expired'], [403, 'forbidden'], [404, 'unsupported'], [405, 'unsupported'], [503, 'unavailable']]) {
    const error = actual.managedAuthenticationError(status);
    assert.equal(error.authState, state);
    assert.equal(error.message.includes('private'), false);
    assert.equal(actual.events.at(-1).type, 'rainbond-auth-state');
    assert.equal(actual.events.at(-1).detail, state);
  }
});

test('the real request interceptor rejects managed failures before local refresh or reading response bodies', async () => {
  const host = load();
  let callback;
  let defaults;
  let refreshes = 0;
  let managed = true;
  const requestSource = ts.transpileModule(fs.readFileSync(path.join(webRoot, 'src/utils/request.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const loaded = { exports: {} };
  const context = {
    exports: loaded.exports, module: loaded,
    window: { location: { pathname: '/console/regions/r/backend/plugins/rainbond-enterprise-alarm/', hash: '#/alert-rules' } },
    URLSearchParams,
    localStorage: { getItem() { throw new Error('managed responses must not read independent login credentials'); } },
    require(name) {
      if (name === 'umi-request') return { extend(options) {
        defaults = options;
        return { interceptors: { request: { use() {} }, response: { use(handler) { callback = handler; } } } };
      } };
      if (name === 'antd') return { notification: { error() { throw new Error('managed errors must render their stable state'); } } };
      if (name === 'lodash') return require(path.join(webRoot, 'node_modules/lodash'));
      if (name === '@/services/login') return { UpdateAccessToken() { refreshes += 1; } };
      if (name === '@/utils/constant') return { N9E_PATHNAME: 'n9e', AccessTokenKey: 'access_token' };
      if (name === '@/utils/basePath') return { withBasePath: (value) => value };
      if (name === 'i18next') return { language: 'fixture' };
      if (name === './hostSession') return { ...host, isRainbondManaged: () => managed };
      throw new Error('unexpected test import: ' + name);
    },
  };
  vm.runInNewContext(requestSource, context, { filename: 'request.ts' });
  assert.equal(defaults.credentials, 'include');
  for (const [status, state] of [[401, 'expired'], [403, 'forbidden'], [503, 'unavailable']]) {
    let caught;
    await assert.rejects(callback({ status, clone() { throw new Error('never read the private error body'); } }, {}), (error) => {
      caught = error;
      return error.authState === state;
    });
    assert.throws(() => defaults.errorHandler(caught), (error) => error.authState === state);
  }
  for (const status of [404, 405]) {
    for (const header of ['unsupported', null, 'forbidden', 'Unsupported']) {
      let bodyReads = 0;
      const response = {
        status,
        headers: { get(name) {
          assert.equal(name, 'X-Rainbond-Auth-State');
          return header;
        } },
        clone() {
          bodyReads += 1;
          if (header === 'unsupported') throw new Error('authentication body must remain private');
          return { text: async () => JSON.stringify({ err: 'Fixture business resource missing' }) };
        },
      };
      const before = host.events.length;
      await assert.rejects(callback(response, {}), (error) => header === 'unsupported'
        ? error.authState === 'unsupported' : !error.authState && error.message === 'Fixture business resource missing');
      assert.equal(bodyReads, header === 'unsupported' ? 0 : 1);
      assert.equal(host.events.length, before + (header === 'unsupported' ? 1 : 0));
    }
  }
  managed = false;
  await assert.rejects(callback({ status: 404, headers: { get: () => 'unsupported' },
    clone: () => ({ text: async () => JSON.stringify({ err: 'Standalone business resource missing' }) }) }, {}),
  (error) => !error.authState && error.message === 'Standalone business resource missing');
  assert.equal(refreshes, 0);
});
