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

const getEnvironmentPosture = (summary, trust) => {
  if (trust && trust.status === '扫描中') return { label: '检测中', tag: '结果待确认', tone: 'postureWarning', description: '正在检测，当前数字为上次已读取报告。' }
  if (!summary || (trust && trust.status === '扫描失败') || (numberValue(summary.total) === 0 && (!trust || trust.status === '暂无数据'))) return { label: '待核实', tag: '无完整扫描证据', tone: 'postureWarning', description: '尚无可用扫描证据，不能判定环境安全。' }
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
      label: '存在高危',
      tag: '高危待处理',
      tone: 'postureWarning',
      description: '已读取报告中存在高危问题，请核对影响范围并安排修复。'
    }
  }
  if (total > 0) {
    return {
      label: '存在中低危',
      tag: '无严重高危',
      tone: 'posturePass',
      description: '当前没有严重和高危问题，可继续治理中低风险。'
    }
  }
  return {
    label: '未发现已知风险',
    tag: '仅限已有报告',
    tone: 'postureHealthy',
    description: '已读取报告中未发现已知风险，尚未报告和已变更资源仍需核实。'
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
