const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = readFileSync(join(__dirname, '../src/pages/content/index.js'), 'utf8')
const levelSource = source.slice(
  source.indexOf('const normalizeLogLevel ='),
  source.indexOf('const normalizeLogFrames =')
)
const normalizeLogLevel = vm.runInNewContext(`${levelSource}; normalizeLogLevel`)

function createDownloadHarness() {
  const blobs = []
  const warnings = []
  const cleanup = []
  const methodSource = source.slice(
    source.indexOf('  saveLogFile ='),
    source.indexOf('  handleDownloadLogs =')
  )
  const saveLogFile = vm.runInNewContext(
    `class DownloadHarness { ${methodSource} }; new DownloadHarness().saveLogFile`,
    {
      Blob,
      dayjs: () => ({ format: () => '20261208-164854' }),
      message: { warning: value => warnings.push(value) },
      window: {
        URL: {
          createObjectURL: blob => { blobs.push(blob); return 'blob:logs' },
          revokeObjectURL: url => cleanup.push(url),
        },
      },
      document: {
        createElement: () => ({ click() {} }),
        body: { appendChild() {}, removeChild() {} },
      },
    }
  )
  return { saveLogFile, blobs, warnings, cleanup }
}

test('missing log level stays unknown instead of becoming INFO', () => {
  assert.equal(normalizeLogLevel(), '')
  assert.equal(normalizeLogLevel({}), '')
  assert.equal(normalizeLogLevel({ level: '', detected_level: '' }), '')
})

test('preserves levels supplied by Loki labels', () => {
  assert.equal(normalizeLogLevel({ level: 'warn', detected_level: 'info' }), 'WARN')
  assert.equal(normalizeLogLevel({ detected_level: 'error' }), 'ERROR')
})

test('downloads raw Java, JSON, multiline, and empty logs without metadata prefixes', async () => {
  const messages = [
    '2026-12-08 16:48:54 [scheduling-1] WARN example.Job - 空闲检测',
    '{"level":"error","message":"请求失败"}',
    'plain text with no timestamp',
    '  indented\n\tat example.Job.run(Job.java:1)  ',
    '',
    '0',
  ]
  const { saveLogFile, blobs, cleanup } = createDownloadHarness()
  saveLogFile(messages.map(message => ({
    message,
    time: '2026-12-08 16:48:54.001',
    level: 'INFO',
  })))

  assert.equal(blobs.length, 1)
  assert.equal(Buffer.from(await blobs[0].arrayBuffer()).toString('utf8'), messages.join('\n'))
  assert.deepEqual(cleanup, ['blob:logs'])
})

test('empty downloads warn without creating a file', () => {
  const { saveLogFile, blobs, warnings } = createDownloadHarness()
  saveLogFile([])
  assert.equal(blobs.length, 0)
  assert.deepEqual(warnings, ['当前没有可下载的日志'])
})
