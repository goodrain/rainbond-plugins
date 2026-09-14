const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const platformSource = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
const apiFilename = path.join(__dirname, '../../api/index.js')

const loadApi = request => {
  const source = fs
    .readFileSync(apiFilename, 'utf8')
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
    extractEnterpriseId: baseInfo => baseInfo.enterprise_id || '',
    unwrapConsolePayload: response => {
      const payload = response && response.data ? response.data : {}
      return payload.data || payload
    }
  }
  const script = new vm.Script(`${source}
module.exports = { fetchSecurityConfig, updateSecurityConfig }
`, { filename: apiFilename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

async function testFetchUsesEnterpriseConsoleEndpoint() {
  const calls = []
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    return Promise.resolve({
      data: {
        code: 200,
        data: {
          bean: { login_captcha_enabled: true, login_limit_enabled: false }
        }
      }
    })
  })

  const config = await api.fetchSecurityConfig({ enterprise_id: 'eid-demo' })

  assert.strictEqual(calls[0].url, '/console/enterprise/eid-demo/login-security-config')
  assert.strictEqual(calls[0].options.method, 'get')
  assert.strictEqual(config.login_captcha_enabled, true)
}

async function testUpdateWritesConsoleBeforePluginMirror() {
  const calls = []
  const saved = { login_captcha_enabled: true, login_limit_enabled: true }
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    if (calls.length === 1) {
      return Promise.resolve({ data: { code: 200, data: { bean: saved } } })
    }
    return Promise.resolve({ data: { code: 200, data: saved } })
  })

  const config = await api.updateSecurityConfig(
    { enterprise_id: 'eid-demo', region_name: 'rainbond' },
    { ...saved, failure_threshold: 999 }
  )

  assert.strictEqual(calls.length, 2)
  assert.strictEqual(calls[0].url, '/console/enterprise/eid-demo/login-security-config')
  assert.strictEqual(calls[1].url, '/console/regions/rainbond/backend/plugins/rainbond-security-center/api/v1/config')
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[0].options.data)), saved)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[1].options.data)), saved)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(config)), saved)
}

async function testMirrorFailureKeepsEffectiveConsoleResult() {
  const calls = []
  const saved = { login_captcha_enabled: false, login_limit_enabled: true }
  const api = loadApi((url, options = {}) => {
    calls.push({ url, options })
    if (calls.length === 1) {
      return Promise.resolve({ data: { code: 200, data: { bean: saved } } })
    }
    return Promise.reject(new Error('plugin unavailable'))
  })

  const config = await api.updateSecurityConfig(
    { enterprise_id: 'eid-demo', region_name: 'rainbond' },
    saved
  )

  assert.strictEqual(config.login_limit_enabled, true)
  assert.strictEqual(config.mirror_sync_failed, true)
}

assert.ok(platformSource.includes("['login_captcha_enabled', '登录验证码']"), 'login captcha switch should remain')
assert.ok(platformSource.includes("['login_limit_enabled', '失败锁定']"), 'failed-login lock switch should remain')
assert.ok(!platformSource.includes('register_captcha_enabled'), 'registration captcha switch should be removed')
assert.ok(!platformSource.includes('reset_captcha_enabled'), 'password-reset captcha switch should be removed')
assert.ok(platformSource.includes('5 分钟内连续失败 3 次后锁定 5 分钟'), 'fixed lock policy should be explained')
assert.ok(platformSource.includes('mirror_sync_failed'), 'mirror failures should be presented separately')

Promise.resolve()
  .then(testFetchUsesEnterpriseConsoleEndpoint)
  .then(testUpdateWritesConsoleBeforePluginMirror)
  .then(testMirrorFailureKeepsEffectiveConsoleResult)
  .then(() => console.log('login security config tests passed'))
