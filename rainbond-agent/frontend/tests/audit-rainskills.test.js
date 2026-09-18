const assert = require('assert')
const fs = require('fs')
const path = require('path')

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

const auditSource = read('src/pages/content/AuditTab.js')
const helperSource = read('src/pages/content/helpers.js')
const apiSource = read('src/api/index.js')
const styleSource = read('src/pages/content/index.less')

assert.match(auditSource, /label:\s*['"]RainSkills CLI['"],\s*value:\s*['"]rainskills_cli['"]/)
assert.match(auditSource, /label:\s*['"]对话审批['"],\s*value:\s*['"]conversation['"]/)
assert.match(helperSource, /rainskills_cli:\s*['"]RainSkills CLI['"]/)
assert.match(helperSource, /rainskills_cli:\s*sources\.rainskills_cli\s*\|\|\s*0/)

for (const field of [
  'root_skill_id',
  'package_version',
  'source_revision',
  'content_sha256',
  'bundle_sha256',
  'provenance',
  'content_available',
]) {
  assert.match(auditSource, new RegExp(field))
}

assert.match(auditSource, /selectedDetail\.confirmation/)
assert.match(auditSource, /CLI 确认/)
assert.match(auditSource, /renderOperationConversation\(operation\)/)
assert.match(helperSource, /对话审批/)
assert.match(helperSource, /RainSkills CLI 对话触发/)
assert.doesNotMatch(helperSource, /RainSkills CLI 直接调用，不包含对话上下文/)
assert.match(auditSource, /renderApprovalSummary\(operation\.approval_summary, operation\)/)
assert.match(auditSource, /renderApprovalSummary\(summary, record\)/)
assert.match(helperSource, /function readComponentNavigationAlias\(context = \{\}\)/)
assert.match(helperSource, /context\.operation_descriptor/)
assert.match(helperSource, /descriptorTarget\.navigation_id/)
assert.match(helperSource, /descriptorTarget\.name/)
assert.match(helperSource, /target_mode !== 'single'/)
assert.match(helperSource, /legacyID\.startsWith\('gr'\)/)
assert.match(helperSource, /componentID:\s*readComponentNavigationAlias\(context\)/)
assert.match(helperSource, /function isAiEngineOperationRecord\(record = \{\}\)/)
assert.match(helperSource, /resourceType\.startsWith\('ai_engine_'\)/)
assert.match(helperSource, /resourceType === 'platform_plugin'/)
assert.match(helperSource, /if \(isAiEngineOperationRecord\(record\)\) \{\s*return renderPlainOperationContent/)
assert.ok(
  helperSource.indexOf('if (isAiEngineOperationRecord(record))') <
    helperSource.indexOf('const scopedContent = renderScopedOperationContent(record'),
  'AI Engine records must bypass generic team-scoped rendering'
)
assert.match(auditSource, /className=\{styles\.toolCallsTable\}/)
assert.match(auditSource, /tableLayout=["']fixed["']/)
assert.match(styleSource, /\.toolCallsTable\s*\{[\s\S]*?max-width:\s*100%/)
assert.match(styleSource, /\.traceDataBlock\s*\{[\s\S]*?min-width:\s*0/)
assert.match(styleSource, /\.traceDataBlock\s*\{[\s\S]*?max-width:\s*100%/)
assert.match(auditSource, /<pre className=\{styles\.skillContentBlock\}>\{skill\.content\}<\/pre>/)
assert.match(auditSource, /Skill 正文不可用/)
assert.doesNotMatch(auditSource, /dangerouslySetInnerHTML/)
assert.doesNotMatch(apiSource, /agent-rainskills-audit|skill-snapshots/)

console.log('audit rainskills tests passed')
