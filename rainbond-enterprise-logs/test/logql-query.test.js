const assert = require('node:assert/strict')
const test = require('node:test')

const {
  MAX_LOGQL_QUERY_LENGTH,
  buildLogqlExample,
  validateLogqlQuery,
} = require('../src/pages/content/logqlQuery.cjs')

test('builds a LogQL example from the current visual query scope', () => {
  assert.equal(
    buildLogqlExample([
      { label: 'namespace', value: 'platform-plugins' },
      { label: 'service_alias', value: 'loki' },
      { label: 'container', value: 'loki' },
      { label: 'stream', value: 'stderr' },
    ], ' |= "error"'),
    '{namespace="platform-plugins", service_alias="loki", container="loki", stream="stderr"} |= "error"'
  )
})

test('escapes label values when building a LogQL example', () => {
  assert.equal(
    buildLogqlExample([
      { label: 'namespace', value: 'team"one' },
    ]),
    '{namespace="team\\"one"}'
  )
})

test('accepts a log query scoped to the selected team', () => {
  assert.deepEqual(
    validateLogqlQuery(
      '{namespace="platform-plugins", service_alias="loki"} |~ "(?i)error|warn"',
      'platform-plugins'
    ),
    { valid: true, query: '{namespace="platform-plugins", service_alias="loki"} |~ "(?i)error|warn"' }
  )
})

test('rejects empty, oversized, or malformed LogQL input', () => {
  assert.equal(validateLogqlQuery('', 'platform-plugins').valid, false)
  assert.equal(
    validateLogqlQuery('x'.repeat(MAX_LOGQL_QUERY_LENGTH + 1), 'platform-plugins').valid,
    false
  )
  assert.equal(validateLogqlQuery('service_alias="loki"', 'platform-plugins').valid, false)
})

test('requires an exact namespace matcher for the selected team', () => {
  assert.match(
    validateLogqlQuery('{service_alias="loki"}', 'platform-plugins').error,
    /namespace/
  )
  assert.match(
    validateLogqlQuery('{namespace="another-team"}', 'platform-plugins').error,
    /所选团队/
  )
  assert.match(
    validateLogqlQuery('{namespace=~"platform-.*"}', 'platform-plugins').error,
    /精确匹配/
  )
})

test('rejects metric LogQL because the page renders log streams', () => {
  assert.match(
    validateLogqlQuery(
      'sum(count_over_time({namespace="platform-plugins"}[5m]))',
      'platform-plugins'
    ).error,
    /日志型 LogQL/
  )
  assert.match(
    validateLogqlQuery(
      '{namespace="platform-plugins"} | json | unwrap duration [5m]',
      'platform-plugins'
    ).error,
    /日志型 LogQL/
  )
})

test('ignores metric-looking words inside quoted line filters', () => {
  assert.equal(
    validateLogqlQuery(
      '{namespace="platform-plugins"} |= "count_over_time(foo[5m])"',
      'platform-plugins'
    ).valid,
    true
  )
})
