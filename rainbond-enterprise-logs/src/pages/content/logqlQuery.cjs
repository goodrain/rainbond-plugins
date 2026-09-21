const MAX_LOGQL_QUERY_LENGTH = 10000
const ALLOWED_SELECTOR_LABELS = new Set([
  'namespace',
  'service_alias',
  'container',
  'stream',
])

const escapeLogqlString = value =>
  String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')

const maskQuotedContent = value => {
  let quote = null
  let escaped = false

  return Array.from(value).map(character => {
    if (escaped) {
      escaped = false
      return quote ? ' ' : character
    }

    if (character === '\\' && quote === '"') {
      escaped = true
      return ' '
    }

    if (quote) {
      if (character === quote) {
        quote = null
      }
      return ' '
    }

    if (character === '"' || character === '`') {
      quote = character
      return ' '
    }

    return character
  }).join('')
}

const findSelectorEnd = query => {
  let quoted = false
  let escaped = false

  for (let index = 1; index < query.length; index += 1) {
    const character = query[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (character === '\\' && quoted) {
      escaped = true
      continue
    }

    if (character === '"') {
      quoted = !quoted
      continue
    }

    if (character === '}' && !quoted) {
      return index
    }
  }

  return -1
}

const buildLogqlExample = (conditions = [], lineFilterExpression = '') => {
  const selectors = conditions
    .filter(item => ALLOWED_SELECTOR_LABELS.has(item?.label) && item?.value)
    .map(item => `${item.label}="${escapeLogqlString(item.value)}"`)

  if (!selectors.length) {
    return ''
  }

  return `{${selectors.join(', ')}}${lineFilterExpression || ''}`
}

const validateLogqlQuery = (query, selectedNamespace) => {
  const normalizedQuery = String(query || '').trim()

  if (!selectedNamespace) {
    return {
      valid: false,
      error: '请先选择团队范围',
    }
  }

  if (!normalizedQuery) {
    return {
      valid: false,
      error: '请输入 LogQL 查询语句',
    }
  }

  if (normalizedQuery.length > MAX_LOGQL_QUERY_LENGTH) {
    return {
      valid: false,
      error: `LogQL 查询语句不能超过 ${MAX_LOGQL_QUERY_LENGTH} 个字符`,
    }
  }

  const unquotedQuery = maskQuotedContent(normalizedQuery)
  const hasMetricExpression =
    /\b(?:absent_over_time|avg_over_time|bytes_over_time|bytes_rate|count_over_time|first_over_time|last_over_time|max_over_time|min_over_time|quantile_over_time|rate|stddev_over_time|stdvar_over_time|sum_over_time)\s*\(/i.test(unquotedQuery) ||
    /\b(?:sum|avg|max|min|count|stddev|stdvar|bottomk|topk|sort|sort_desc)\s*\(/i.test(unquotedQuery) ||
    /\|\s*unwrap\b/i.test(unquotedQuery) ||
    /\[[^\]]+\]/.test(unquotedQuery)

  if (hasMetricExpression || !normalizedQuery.startsWith('{')) {
    return {
      valid: false,
      error: '当前仅支持日志型 LogQL，不支持指标聚合查询',
    }
  }

  const selectorEnd = findSelectorEnd(normalizedQuery)
  if (selectorEnd < 0) {
    return {
      valid: false,
      error: 'LogQL 流选择器格式不正确',
    }
  }

  const selector = normalizedQuery.slice(1, selectorEnd)
  if (/(?:^|,)\s*namespace\s*(?:=~|!=|!~)/.test(selector)) {
    return {
      valid: false,
      error: 'namespace 必须使用 = 精确匹配所选团队',
    }
  }

  const namespaceMatchers = Array.from(
    selector.matchAll(/(?:^|,)\s*namespace\s*=\s*"((?:\\.|[^"\\])*)"\s*(?=,|$)/g)
  )
  const expectedNamespace = escapeLogqlString(selectedNamespace)

  if (!namespaceMatchers.length) {
    return {
      valid: false,
      error: 'LogQL 必须包含与所选团队一致的 namespace 精确匹配条件',
    }
  }

  if (
    namespaceMatchers.length !== 1 ||
    namespaceMatchers[0][1] !== expectedNamespace
  ) {
    return {
      valid: false,
      error: 'LogQL 中的 namespace 必须与所选团队一致',
    }
  }

  return {
    valid: true,
    query: normalizedQuery,
  }
}

module.exports = {
  MAX_LOGQL_QUERY_LENGTH,
  buildLogqlExample,
  validateLogqlQuery,
}
