const positiveCount = value => {
  const count = Number(value)
  return Number.isFinite(count) && count > 0 ? count : 1
}

const collectImageMismatches = issues => {
  const result = []
  const seen = {}
  ;(Array.isArray(issues) ? issues : []).forEach(issue => {
    const resources = Array.isArray(issue && issue.resources) && issue.resources.length
      ? issue.resources
      : [issue]
    resources.forEach(resource => {
      const verification = resource && resource.image_verification
        ? resource.image_verification
        : issue && issue.image_verification
      if (!verification || verification.status !== 'mismatch') {
        return
      }
      const scanImage = verification.scan_image || (resource && resource.image) || (issue && issue.image) || '-'
      const runtimeImage = verification.runtime_image || '-'
      const key = `${scanImage}\u0000${runtimeImage}`
      if (!seen[key]) {
        seen[key] = true
        result.push({ scanImage, runtimeImage })
      }
    })
  })
  return result
}

const countIssueHits = issues => (Array.isArray(issues) ? issues : [])
  .reduce((total, issue) => total + positiveCount(issue && issue.count), 0)

const describeIssueCounts = (recordCount, hitCount) => {
  const records = Number(recordCount || 0)
  const hits = Number(hitCount || 0)
  if (records === hits) {
    return `${records} 条去重记录`
  }
  return `${records} 条去重记录 / ${hits} 次资源命中`
}

export {
  collectImageMismatches,
  countIssueHits,
  describeIssueCounts
}
