const assert = require('assert')
const fs = require('fs')
const vm = require('vm')
const source = fs.readFileSync(require('path').join(__dirname, 'databaseUpdates.js'), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/export const /g, 'const ').replace(/export async function /g, 'async function ')
const load = (request, extras = {}) => {
  const sandbox = { request, pluginData: { id: 'rainbond-security-center' }, URLSearchParams, window: { location: { hash: '', search: '' } }, module: { exports: {} }, ...extras }
  new vm.Script(`${source}\nmodule.exports = { uploadDatabasePackage, initializeDatabasePackage, applyDatabasePackage, fetchOnlineDatabasePackage, downloadDatabasePackage }`).runInNewContext(sandbox)
  return sandbox.module.exports
}
const ok = data => Promise.resolve({ data: { code: 200, data } })
async function main() {
  const calls = []
  const api = load((url, options) => {
    calls.push({ url, options })
    if (options.method === 'put') return ok({ upload_id: 'session', offset: Number(url.split('offset=')[1]) + options.data.length })
    return ok({ upload_id: 'session', max_chunk_bytes: 4 })
  })
  const data = Buffer.from('0123456789')
  const progress = []
  await api.uploadDatabasePackage({ regionName: 'test-region' }, { name: 'bundle.tar', size: data.length, slice: (start, end) => data.subarray(start, end) }, value => progress.push(value))
  assert.deepStrictEqual(progress, [40, 80, 100])
  assert(calls.every(call => call.url.startsWith('/console/regions/test-region/backend/plugins/rainbond-security-center/api/v1/database-updates/')))
  assert.strictEqual(calls.filter(call => call.options.method === 'put').length, 3)
  assert(calls[calls.length - 1].url.endsWith('/uploads/session/complete'))
  assert(!calls.some(call => call.url.endsWith('/apply')), 'upload must require a separate activation')
  await api.applyDatabasePackage({ region_name: 'test-region' })
  assert(calls[calls.length - 1].url.endsWith('/apply'))
  await api.initializeDatabasePackage({ regionName: 'test-region' })
  assert(calls[calls.length - 1].url.endsWith('/initialize'))
  assert.strictEqual(calls[calls.length - 1].options.method, 'post')
  let canceled = false
  const failing = load((url, options) => {
    if (options.method === 'put') return Promise.reject(new Error('offline'))
    if (options.method === 'delete') canceled = true
    return ok({ upload_id: 'session', max_chunk_bytes: 4 })
  })
  await assert.rejects(() => failing.uploadDatabasePackage({}, { name: 'bundle.tar', size: 10, slice: () => data }), /offline/)
  assert(canceled, 'failed upload should release server upload session')
  await assert.rejects(() => failing.uploadDatabasePackage({}, { name: 'wrong.zip', size: 10 }), /tar/)
  let streamed = false
  const writable = {}
  const streamApi = load(() => { throw new Error('stream download must avoid buffering through axios') }, {
    window: { showSaveFilePicker: async () => ({ createWritable: async () => writable }) },
    Cookies: { get: () => 'local-fixture' },
    fetch: async (url, options) => {
      assert(url.endsWith('/database-updates/package'))
      assert.strictEqual(options.headers.Authorization, 'GRJWT local-fixture')
      return { ok: true, body: { pipeTo: async target => { assert.strictEqual(target, writable); streamed = true } } }
    }
  })
  await streamApi.downloadDatabasePackage({ regionName: 'rainbond' })
  assert(streamed, 'large package should be streamed to disk')
  console.log('database update API: chunked upload, separate activation, failure cleanup and format validation passed')
}
main().catch(error => { console.error(error); process.exit(1) })
