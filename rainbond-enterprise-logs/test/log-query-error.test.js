const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const { formatLokiQueryError } = require('../src/pages/content/logQueryError.cjs')

test('formats axios timeout and gateway timeout with actionable guidance', () => {
  assert.equal(
    formatLokiQueryError({ code: 'ECONNABORTED', message: 'timeout of 60000ms exceeded' }),
    '日志查询超时，请缩小时间范围或增加过滤条件后重试'
  )
  assert.equal(
    formatLokiQueryError({ response: { status: 504 } }),
    '日志查询超时，请缩小时间范围或增加过滤条件后重试'
  )
})

test('surfaces Loki/Grafana error details when available', () => {
  assert.equal(
    formatLokiQueryError({
      response: {
        status: 400,
        data: {
          results: {
            A: {
              error: 'the query time range exceeds the limit',
            },
          },
        },
      },
    }),
    '日志查询失败：the query time range exceeds the limit'
  )
  assert.equal(
    formatLokiQueryError(
      { response: { status: 400, data: { message: 'parse error at line 1' } } },
      { isLogql: true }
    ),
    '查询执行失败：parse error at line 1'
  )
})

test('falls back to generic messages when no error detail is available', () => {
  assert.equal(formatLokiQueryError(new Error('network error')), '日志查询失败，请稍后重试')
  assert.equal(
    formatLokiQueryError(new Error('network error'), { isLogql: true }),
    '查询执行失败，请检查 LogQL 语句后重试'
  )
})

test('keeps request timeout >= 60s and isolates log volume query errors from raw logs', () => {
  const requestSource = fs.readFileSync(
    path.join(__dirname, '../src/utils/request.js'),
    'utf8'
  )
  const timeoutMatch = requestSource.match(/timeout:\s*(\d+)/)
  assert.ok(timeoutMatch, 'request.js should define a timeout')
  assert.ok(Number(timeoutMatch[1]) >= 60000, 'request timeout should be at least 60000ms')

  const contentSource = fs.readFileSync(
    path.join(__dirname, '../src/pages/content/index.js'),
    'utf8'
  )
  assert.match(contentSource, /const logVolumePromise = queryLogsVolume\(logVolumePayload[\s\S]*?\.catch\(/)
})
