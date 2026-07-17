const highPrioritySeverities = ['critical', 'high']

const issueCount = issue => {
  const count = Number(issue && issue.count)
  return Number.isFinite(count) && count > 0 ? count : 1
}

const countHighPriorityIssues = issues => {
  const source = Array.isArray(issues) ? issues : []
  return source.reduce((total, issue) => {
    const severity = String(issue && issue.severity ? issue.severity : '').toLowerCase()
    if (highPrioritySeverities.indexOf(severity) < 0) {
      return total
    }
    return total + issueCount(issue)
  }, 0)
}

const getInactiveTabRiskCount = (tabKey, activeTab, issues) => {
  if (tabKey === activeTab) {
    return 0
  }
  return countHighPriorityIssues(issues)
}

const formatRiskCount = count => Number(count || 0).toLocaleString('en-US')

export {
  countHighPriorityIssues,
  getInactiveTabRiskCount,
  formatRiskCount
}
