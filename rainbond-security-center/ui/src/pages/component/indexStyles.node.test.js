const assert = require('assert')
const fs = require('fs')
const path = require('path')

const stylesheet = fs.readFileSync(path.join(__dirname, 'index.less'), 'utf8')
const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')

const getClassBlock = className => {
  const pattern = new RegExp(`\\.${className}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm')
  const match = stylesheet.match(pattern)
  return match ? match[1] : ''
}

const riskBadgeBlock = getClassBlock('reportTabRiskBadge')
const addRuleFormBlock = getClassBlock('addRuleForm')

assert.ok(riskBadgeBlock, 'reportTabRiskBadge style block should exist')
assert.ok(
  /\.rbd-security-ant-tabs-tab\s*\{[\s\S]*?flex:\s*1 1 0;[\s\S]*?height:\s*56px;/.test(stylesheet),
  'reportTabs should use equal-width 56px tabs like the platform issue tabs'
)
assert.ok(
  /\.rbd-security-ant-tabs-ink-bar\s*\{[\s\S]*?height:\s*3px;[\s\S]*?border-radius:\s*999px 999px 0 0;[\s\S]*?background:\s*#1677ff;/.test(stylesheet),
  'reportTabs should use a rounded blue indicator'
)
assert.ok(
  source.includes('reportTabTitleWrap'),
  'report tab badge should be rendered beside the title'
)
assert.ok(
  /height:\s*20px;/.test(riskBadgeBlock) &&
  /background:\s*#fff2f0;/.test(riskBadgeBlock) &&
  /color:\s*#ff4d4f;/.test(riskBadgeBlock),
  'reportTabRiskBadge should use the lightweight platform pill style'
)
assert.ok(
  !/position:\s*absolute;/.test(riskBadgeBlock) && !/box-shadow/.test(riskBadgeBlock),
  'reportTabRiskBadge should avoid floating placement and glow'
)

assert.ok(addRuleFormBlock, 'addRuleForm style block should exist')
assert.ok(
  /display:\s*grid;/.test(addRuleFormBlock),
  'addRuleForm should use grid layout to keep component and port controls aligned'
)
assert.ok(
  /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+112px\s+auto;/.test(addRuleFormBlock),
  'addRuleForm should keep component selector, port selector, and actions in one row on desktop'
)
