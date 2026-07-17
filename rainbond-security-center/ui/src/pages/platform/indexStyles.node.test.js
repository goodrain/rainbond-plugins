const assert = require('assert')
const fs = require('fs')
const path = require('path')

const stylesheet = fs.readFileSync(path.join(__dirname, 'index.less'), 'utf8')

const getClassBlock = className => {
  const pattern = new RegExp(`\\.${className}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm')
  const match = stylesheet.match(pattern)
  return match ? match[1] : ''
}

const riskBadgeBlock = getClassBlock('issueTabRiskBadge')
const postureStatusBlock = getClassBlock('postureStatus')
const domainMetricEmphasisBlock = getClassBlock('domainMetricEmphasis')
const heroStatsBlock = getClassBlock('heroStats')
const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')

assert.ok(riskBadgeBlock, 'issueTabRiskBadge style block should exist')
assert.ok(
  /\.issueTabs :global\(\.rbd-security-ant-tabs-tab\)\s*\{[\s\S]*?flex:\s*1 1 0;[\s\S]*?height:\s*56px;/.test(stylesheet),
  'issue tabs should be equal-width with a 56px tab height'
)
assert.ok(
  /\.issueTabs :global\(\.rbd-security-ant-tabs-ink-bar\)\s*\{[\s\S]*?height:\s*3px;[\s\S]*?border-radius:\s*999px 999px 0 0;[\s\S]*?background:\s*#1677ff;/.test(stylesheet),
  'issue tab active indicator should be a 3px rounded blue bar'
)
assert.ok(
  /\.issueTabTitleWrap\s*\{[\s\S]*?gap:\s*10px;/.test(stylesheet),
  'issue tab badge should sit inline with an 8-12px gap from the title'
)
assert.ok(source.includes('issueTabTitleWrap'), 'issue tab badge should be rendered inside the title wrapper')
assert.ok(
  /border-radius:\s*999px;/.test(riskBadgeBlock),
  'issueTabRiskBadge should use a compact pill style'
)
assert.ok(/height:\s*20px;/.test(riskBadgeBlock), 'issueTabRiskBadge should use a lightweight 20px height')
assert.ok(/background:\s*#fff2f0;/.test(riskBadgeBlock), 'issueTabRiskBadge should use the light danger background')
assert.ok(/color:\s*#ff4d4f;/.test(riskBadgeBlock), 'issueTabRiskBadge should use the light danger text color')
assert.ok(!/box-shadow/.test(riskBadgeBlock), 'issueTabRiskBadge should not use a glow or shadow')

assert.ok(postureStatusBlock, 'postureStatus style block should exist after score display removal')
assert.ok(domainMetricEmphasisBlock, 'domainMetricEmphasis style block should highlight high priority domain metrics')
assert.ok(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/.test(heroStatsBlock), 'overview stats should show critical, high and affected teams')
assert.ok(/\.teamStat\s+strong\s*\{[\s\S]*?color:\s*#c41d7f;/.test(stylesheet), 'affected team count should use an emphasized impact color')
assert.ok(source.includes('影响团队'), 'platform overview should keep affected teams visible')
assert.ok(source.includes('formatNumber(highPriorityCount)'), 'issue tab badge should show the combined high priority count')
assert.ok(source.includes('styles.issueSection'), 'security issue list should use the refined issue section styles')
assert.ok(!source.includes('ExclamationCircleFilled'), 'issue tab badge should not use the previous warning icon')
assert.ok(!/IssueTabRiskBadge/.test(stylesheet), 'issue tab badges should not keep issue-type color variants')
assert.ok(!/linear-gradient\(180deg,\s*#ff7875/.test(stylesheet), 'issue tab badge should not keep the previous high-saturation gradient')
assert.ok(!source.includes('key === activeIssueType ? 0'), 'active issue tab should keep showing its risk badge')
assert.ok(!/scoreRule/.test(stylesheet), 'score rule styles should not remain in platform overview')
assert.ok(!/scoreNumber/.test(stylesheet), 'score number styles should not remain in platform overview')
