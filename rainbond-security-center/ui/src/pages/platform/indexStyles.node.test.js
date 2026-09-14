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
const issueTabTitleBlock = getClassBlock('issueTabTitle')
const activeIssueTabTitleBlock = stylesheet.match(/\.issueTabs :global\(\.rbd-security-ant-tabs-tab-active\) \.issueTabTitle\s*\{([\s\S]*?)\n\}/m)?.[1] || ''
const postureStatusBlock = getClassBlock('postureStatus')
const domainMetricEmphasisBlock = getClassBlock('domainMetricEmphasis')
const heroStatsBlock = getClassBlock('heroStats')
const securityCenterBlock = getClassBlock('securityCenter')
const pageHeaderBlock = getClassBlock('pageHeader')
const pageActionsBlock = getClassBlock('pageActions')
const hostedPageHeaderBlock = stylesheet.match(/\.hostedSecurityCenter \.pageHeader\s*\{([\s\S]*?)\n\}/m)?.[1] || ''
const hostedPageActionsBlock = stylesheet.match(/\.hostedSecurityCenter \.pageActions\s*\{([\s\S]*?)\n\}/m)?.[1] || ''
const heroBlock = getClassBlock('hero')
const heroTopBlock = getClassBlock('heroTop')
const shieldHaloBlock = getClassBlock('shieldHalo')
const postureStatusStrongBlock = stylesheet.match(/\.postureStatus strong\s*\{([\s\S]*?)\n\}/m)?.[1] || ''
const heroStatStrongBlock = stylesheet.match(/\.heroStat strong\s*\{([\s\S]*?)\n\}/m)?.[1] || ''
const domainCardBlock = getClassBlock('domainCard')
const scanTrustBlock = getClassBlock('scanTrust')
const sectionBlock = getClassBlock('section')
const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')

assert.ok(/padding:\s*0 0 24px;/.test(securityCenterBlock), 'plugin content should start at the top of the host content area')
assert.ok(/background:\s*transparent;/.test(securityCenterBlock), 'plugin canvas should reuse the host background')
assert.ok(/justify-content:\s*flex-end;/.test(pageHeaderBlock), 'standalone preview should keep a normal top toolbar')
assert.ok(/display:\s*flex;/.test(pageActionsBlock), 'top actions should share a wrapping flex row')
assert.ok(/height:\s*0;/.test(hostedPageHeaderBlock), 'hosted top actions should not reserve another empty row')
assert.ok(/margin:\s*0;/.test(hostedPageHeaderBlock), 'hosted top actions should not add vertical spacing')
assert.ok(/position:\s*absolute;/.test(hostedPageActionsBlock), 'desktop hosted actions should align with the host title row')
assert.ok(/right:\s*0;/.test(hostedPageActionsBlock) && /bottom:\s*16px;/.test(hostedPageActionsBlock), 'desktop hosted actions should sit at the top-right edge')
assert.ok(/gap:\s*12px;/.test(heroBlock), 'overview sections should keep a clear compact rhythm')
assert.ok(/padding:\s*0;/.test(heroBlock), 'overview should not add another container inset')
assert.ok(/border:\s*0;/.test(heroBlock), 'overview layout wrapper should be visually flat')
assert.ok(/box-shadow:\s*none;/.test(heroBlock), 'overview layout wrapper should not look like a nested card')
assert.ok(/min-height:\s*160px;/.test(heroTopBlock), 'overview headline should give the environment posture enough visual weight')
assert.ok(/grid-template-columns:\s*116px minmax\(300px, 1fr\) minmax\(300px, 360px\);/.test(heroTopBlock), 'overview headline should return to its three-column status layout')
assert.ok(/width:\s*72px;/.test(shieldHaloBlock) && /height:\s*72px;/.test(shieldHaloBlock), 'shield artwork should reinforce the environment posture')
assert.ok(/font-size:\s*44px;/.test(postureStatusStrongBlock), 'environment posture should be the strongest text on the card')
assert.ok(/font-size:\s*32px;/.test(heroStatStrongBlock), 'overview metrics should use the compact display size')
assert.ok(/\.heroTop\.postureCritical \.shieldHalo\s*\{[\s\S]*?color:\s*#cf1322;/.test(stylesheet), 'critical posture should also color the leading shield')
assert.ok(/grid-template-rows:\s*auto auto;/.test(domainCardBlock), 'domain cards should only reserve rows for heading and metrics')
assert.ok(/min-height:\s*96px;/.test(domainCardBlock), 'domain cards should collapse after removing footer copy')
assert.ok(/padding:\s*14px 16px;/.test(domainCardBlock), 'domain cards should keep balanced internal spacing')
assert.ok(/box-shadow:\s*none;/.test(domainCardBlock), 'secondary domain cards should not add another elevation layer')
assert.ok(/min-height:\s*36px;/.test(scanTrustBlock), 'scan trust metadata should use a lightweight row')
assert.ok(/border:\s*0;/.test(scanTrustBlock), 'scan trust metadata should not be another nested card')
assert.ok(/background:\s*transparent;/.test(scanTrustBlock), 'scan trust metadata should blend into the overview')
assert.ok(/zoom:\s*0\.9;/.test(securityCenterBlock), 'plugin canvas should match the requested 90% visual scale')
assert.ok(/width:\s*100%;/.test(securityCenterBlock), 'layout-aware scaling should keep the plugin canvas within its host width')
assert.ok(!/width:\s*111\.111111%;/.test(securityCenterBlock), 'plugin canvas should not overflow by compensating CSS zoom twice')
assert.ok(/box-sizing:\s*border-box;/.test(securityCenterBlock), 'plugin canvas width should include page padding')
assert.ok(!/transform:\s*scale\(/.test(securityCenterBlock), 'plugin canvas should keep layout-aware scaling instead of transform scaling')
assert.ok(/border:\s*0;/.test(sectionBlock), 'data sections should not be wrapped in another card border')
assert.ok(/border-top:\s*1px solid #edf0f5;/.test(sectionBlock), 'data sections should be separated by a subtle rule')
assert.ok(/box-shadow:\s*none;/.test(sectionBlock), 'data sections should stay on the host canvas')
assert.ok(!/<h1>[\s\S]*?安全中心[\s\S]*?<\/h1>/.test(source), 'plugin content should not repeat the host page title')
assert.ok(source.includes('<header className={styles.pageHeader}>'), 'dashboard actions should render in the top toolbar')
assert.ok(source.includes('<div className={styles.pageActions}>'), 'dashboard actions should share a responsive toolbar wrapper')
assert.ok(source.includes('this.props.globalUtile ? styles.hostedSecurityCenter'), 'host title alignment should only apply inside Rainbond')
assert.ok(!source.includes('styles.heroActions'), 'dashboard actions should no longer render inside the environment posture card')
assert.ok(source.includes('styles.heroTopUnavailable'), 'dashboard actions should remain available when posture data is unavailable')
assert.ok(!source.includes('postureSummary'), 'overview should not repeat how the posture is calculated')
assert.ok(!source.includes('domain.description'), 'domain cards should prioritize status and metrics over introductions')
assert.ok(!source.includes('domain.footer'), 'domain cards should not render explanatory footer copy')
assert.ok(!source.includes('styles.issueActionBar'), 'issue type guidance should not repeat the active tab')
assert.ok(source.includes('styles.sectionMeta'), 'issue list should keep its count explanation behind lightweight metadata')
assert.ok(source.includes('<InfoCircleOutlined aria-label="计数说明" />'), 'issue count explanation should be discoverable and accessible')

assert.ok(riskBadgeBlock, 'issueTabRiskBadge style block should exist')
assert.ok(
  /\.issueTabs :global\(\.rbd-security-ant-tabs-tab\)\s*\{[\s\S]*?flex:\s*0 0 50%;[\s\S]*?max-width:\s*50%;[\s\S]*?height:\s*48px;/.test(stylesheet),
  'issue tabs should keep two fixed equal-width columns'
)
assert.ok(
  /\.issueTabs :global\(\.rbd-security-ant-tabs-nav-list\)\s*\{[\s\S]*?transform:\s*none !important;/.test(stylesheet),
  'issue tab list should not auto-pan when the active tab changes'
)
assert.ok(
  /\.issueTabs :global\(\.rbd-security-ant-tabs-nav-operations\)\s*\{[\s\S]*?display:\s*none !important;/.test(stylesheet),
  'fixed issue tabs should not render an overflow menu'
)
assert.ok(/font-weight:\s*600;/.test(issueTabTitleBlock), 'issue tab titles should keep a stable font weight')
assert.ok(
  activeIssueTabTitleBlock && !/font-weight:/.test(activeIssueTabTitleBlock),
  'active issue tabs should not change title width'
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
