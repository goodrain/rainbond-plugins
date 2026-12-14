const assert = require('node:assert/strict')
const test = require('node:test')

const {
  LOG_QUERY_LIMIT,
  buildLogCountExpression,
  collectCompleteLogRange,
  parseLogCountFrames,
} = require('../src/pages/content/logDownload.cjs')

test('keeps each Loki log request at the supported limit', () => {
  assert.equal(LOG_QUERY_LIMIT, 5000)
})

test('builds a count query for the exact selected duration', () => {
  assert.equal(
    buildLogCountExpression('{service_alias="gr123"} |= "error"', 1000, 6500),
    'sum(count_over_time({service_alias="gr123"} |= "error" [5500ms]))'
  )
})

test('parses and sums Grafana instant-query value frames', () => {
  assert.equal(
    parseLogCountFrames([
      {
        schema: {
          fields: [{ name: 'Time' }, { name: 'Value' }],
        },
        data: {
          values: [[1000], [3200]],
        },
      },
      {
        schema: {
          fields: [{ name: 'Time' }, { name: 'Value #B' }],
        },
        data: {
          values: [[1000], [1801]],
        },
      },
    ]),
    5001
  )
})

test('recursively splits saturated time ranges before returning logs', async () => {
  const queriedRanges = []
  const progress = []

  const logs = await collectCompleteLogRange({
    from: 0,
    to: 10,
    limit: 2,
    fetchRange: async range => {
      queriedRanges.push([range.from, range.to])

      if (range.from === 0 && range.to === 10) {
        return ['truncated-1', 'truncated-2']
      }
      if (range.from === 0 && range.to === 5) {
        return ['old']
      }
      return ['new']
    },
    onProgress: count => progress.push(count),
  })

  assert.deepEqual(queriedRanges, [[0, 10], [0, 5], [5, 10]])
  assert.deepEqual(logs, ['old', 'new'])
  assert.deepEqual(progress, [1, 2])
})

test('pre-splits a range when the counted total exceeds one Loki batch', async () => {
  const queriedRanges = []

  const logs = await collectCompleteLogRange({
    from: 0,
    to: 10,
    limit: 2,
    expectedTotal: 3,
    fetchRange: async range => {
      queriedRanges.push([range.from, range.to])
      return [`log-${range.from}`]
    },
  })

  assert.deepEqual(queriedRanges, [[0, 3], [3, 6], [6, 10]])
  assert.equal(logs.length, 3)
})

test('returns all fetched logs when count_over_time estimate slightly exceeds range results', async () => {
  const logs = await collectCompleteLogRange({
    from: 0,
    to: 10,
    limit: 5,
    expectedTotal: 3,
    fetchRange: async () => ['one', 'two'],
  })

  assert.deepEqual(logs, ['one', 'two'])
})

test('rejects instead of returning a partial download when a batch fails', async () => {
  await assert.rejects(
    collectCompleteLogRange({
      from: 0,
      to: 10,
      limit: 2,
      fetchRange: async range => {
        if (range.from === 0 && range.to === 10) {
          return ['truncated-1', 'truncated-2']
        }
        throw new Error('query failed')
      },
    }),
    /query failed/
  )
})

test('rejects when a one-millisecond range still reaches the limit', async () => {
  await assert.rejects(
    collectCompleteLogRange({
      from: 0,
      to: 1,
      limit: 2,
      fetchRange: async () => ['one', 'two'],
    }),
    /单位时间内日志过多/
  )
})
