const numberValue = value => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

const getHighPrioritySummary = summary => {
  const source = summary || {}
  const critical = numberValue(source.critical)
  const high = numberValue(source.high)
  return {
    critical,
    high,
    total: critical + high
  }
}

const getEnvironmentPosture = summary => {
  const source = summary || {}
  const highPriority = getHighPrioritySummary(source)
  const total = numberValue(source.total)
  if (highPriority.critical > 0 || highPriority.total >= 50) {
    return {
      label: '风险严重',
      tag: '需优先处理',
      tone: 'postureCritical',
      description: '存在大量严重或高危问题，请优先处理会直接影响环境安全的风险。'
    }
  }
  if (highPriority.high > 0) {
    return {
      label: '及格',
      tag: '高危待处理',
      tone: 'postureWarning',
      description: '环境可继续运行，但仍有高危问题需要尽快收敛。'
    }
  }
  if (total > 0) {
    return {
      label: '优秀',
      tag: '无严重高危',
      tone: 'posturePass',
      description: '当前没有严重和高危问题，可继续治理中低风险。'
    }
  }
  return {
    label: '健康',
    tag: '未发现风险',
    tone: 'postureHealthy',
    description: '当前未发现安全问题，环境状态健康。'
  }
}

const getDomainMetrics = domain => {
  const source = domain || {}
  const primary = source.primary || {}
  const secondary = source.secondary || {}
  if (source.key === 'image' || source.key === 'runtime') {
    return [
      { ...secondary, emphasis: true },
      { ...primary, emphasis: false }
    ]
  }
  return [
    { ...primary, emphasis: false },
    { ...secondary, emphasis: false }
  ]
}

export {
  getHighPrioritySummary,
  getEnvironmentPosture,
  getDomainMetrics
}
