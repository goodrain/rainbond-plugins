const assert = require('assert')
const fs = require('fs')
const path = require('path')

const read = (file) =>
  fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

const contentSource = read('src/pages/content/index.js')
const contentStyleSource = read('src/pages/content/index.less')
const configurationSource = read('src/pages/content/ConfigurationTab.js')
const agentConfigurationSource = read('src/pages/content/AgentConfigurationTab.js')
const kubernetesSource = read('src/pages/content/KubernetesCredentialsTab.js')
const feishuSource = read('src/pages/content/FeishuBindingTab.js')
const auditSource = read('src/pages/content/AuditTab.js')
const helperSource = read('src/pages/content/helpers.js')
const apiSource = read('src/api/index.js')
const zhLocale = JSON.parse(read('src/locales/zh-CN.json'))
const enLocale = JSON.parse(read('src/locales/en-US.json'))
const licenseSource = read('src/pages/content/license.js')
const licenseRequiredSource = read('src/pages/content/LicenseRequiredPage.js')

assert.doesNotMatch(
  contentSource,
  /key:\s*['"]feishu-binding['"]/,
  'Feishu must not remain a standalone top-level tab'
)

assert.match(
  configurationSource,
  /tabPosition=["']left["']/,
  'Configuration must use native left-positioned tabs'
)
assert.doesNotMatch(
  configurationSource,
  /className=\{styles\.configurationTabs\}/,
  'Configuration tabs must not depend on custom navigation styles'
)
assert.match(
  contentStyleSource,
  />\s*:global\(\.rainagent-ui-tabs-nav\)/,
  'Outer tab navigation styles must be scoped to the direct nav element'
)
assert.match(agentConfigurationSource, />Agent 配置<\/div>/)
assert.match(agentConfigurationSource, /Web Agent、定时任务和飞书 IM/)

for (const expectation of [
  ['agent', 'Agent 配置', 'AgentConfigurationTab'],
  ['kubernetes', 'Kubernetes 多集群凭据', 'KubernetesCredentialsTab'],
  ['feishu', '飞书 IM 对接', 'FeishuBindingTab'],
]) {
  const [key, label, component] = expectation
  assert.match(configurationSource, new RegExp(`key:\\s*['"]${key}['"]`))
  assert.match(configurationSource, new RegExp(label))
  assert.match(configurationSource, new RegExp(`<${component}`))
}

assert.doesNotMatch(kubernetesSource, /handleBootstrapRegionCredential\(['"]readonly['"]\)/)
assert.doesNotMatch(kubernetesSource, /rainbond-agent-reader/)
assert.doesNotMatch(kubernetesSource, /生成飞书只读凭据/)
assert.match(kubernetesSource, /Web Agent、MCP 和飞书 IM 共用/)
assert.doesNotMatch(kubernetesSource, /登记当前集群|handleRegisterInCluster|registerInClusterCredential/)
assert.doesNotMatch(apiSource, /registerInClusterCredential|disableKubernetesCredential/)
assert.match(kubernetesSource, /deleteKubernetesCredential/)
assert.match(kubernetesSource, /确认删除该 Kubernetes 凭据/)
assert.match(kubernetesSource, /marginLeft:\s*['"]auto['"]/)
assert.doesNotMatch(feishuSource, /renderCredentialStatus|loadReadonlyCredential/)
assert.match(feishuSource, /飞书应用配置/)
assert.match(feishuSource, /App Secret/)
assert.match(feishuSource, /testModalVisible/)
assert.match(feishuSource, /飞书接入与连接测试/)
assert.match(feishuSource, /guideVisible/)
assert.match(feishuSource, /QuestionCircleOutlined/)
assert.match(feishuSource, /type="link"/)
assert.match(feishuSource, />\s*如何配置飞书 IM\s*<\/Button>/)
assert.match(feishuSource, /飞书 IM 配置指引/)
assert.match(feishuSource, /https:\/\/open\.feishu\.cn\/app/)
for (const requiredFeishuSetting of [
  'im:message.p2p_msg:readonly',
  'im:message:send_as_bot',
  'cardkit:card:write',
  'cardkit:card:read',
  'im.message.receive_v1',
  'card.action.trigger',
]) {
  assert.match(feishuSource, new RegExp(requiredFeishuSetting.split('.').join('\\.')))
}
const configGridSource = feishuSource.match(
  /<div className=\{styles\.configGrid\}>([\s\S]*?)<\/div>\s*<Space wrap>/
)
assert.ok(configGridSource, 'Feishu application fields must share one configuration grid')
assert.match(configGridSource[1], /授权有效期（天）/)
assert.match(configGridSource[1], /启用飞书 IM/)
assert.doesNotMatch(feishuSource, /ReloadOutlined|handleRefreshStatus|statusRefreshing/)
assert.doesNotMatch(feishuSource, /飞书接入状态|查看已保存应用配置的启用状态和长连接状态/)
assert.doesNotMatch(feishuSource, /description=\{testResult\.description\}/)
assert.doesNotMatch(
  feishuSource,
  /只需准备同一个企业自建应用的 App ID 和 App Secret"\s*description=/
)
assert.match(
  feishuSource,
  /只需准备同一个企业自建应用的 App ID 和 App Secret，并开通相关权限即可。/
)
assert.strictEqual(
  (feishuSource.match(/status:\s*['"]process['"]/g) || []).length,
  5,
  'Every guide item must use the same process status'
)
assert.doesNotMatch(
  feishuSource,
  /<section className=\{styles\.section\}>\s*<div className=\{styles\.sectionHeader\}>\s*<div>\s*<h3>\{getText\(['"]title['"], ['"]飞书接入['"]\)\}<\/h3>/,
  'Feishu access status must not remain a standalone card'
)
assert.match(feishuSource, /identity_snapshot_ttl_days/)
assert.match(feishuSource, /授权有效期（天）/)
assert.match(feishuSource, /min=\{1\}/)
assert.match(feishuSource, /max=\{30\}/)
assert.doesNotMatch(feishuSource, /审批规则|飞书审批记录|queryApprovalPolicies|queryFeishuApprovals/)
for (const groupFeature of [
  'im:message.group_at_msg:readonly',
  '群聊授权',
  '/enable-group',
  '企业管理员等效能力',
]) {
  assert.match(feishuSource, new RegExp(groupFeature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
}
for (const bindingFeature of [
  '生成主账号绑定码',
  '生成成员邀请码',
  '当前企业管理员',
  '目标账号',
  '主账号',
  '成员账号',
  'Rainbond 账号',
]) {
  assert.match(feishuSource, new RegExp(bindingFeature))
}
assert.match(feishuSource, /primary_account/)
assert.match(feishuSource, /<Table/)
assert.match(feishuSource, /scroll=\{\{ x: 1110 \}\}/)
assert.match(feishuSource, /KeyOutlined/)
assert.match(feishuSource, /UserAddOutlined/)
assert.match(feishuSource, /MAX_ELIGIBLE_USER_PAGES/)
assert.match(feishuSource, /new Map\(\)/)
assert.match(feishuSource, /loadEligibleUsers/)
assert.match(feishuSource, /loadGroups/)
assert.match(feishuSource, /page_size: ELIGIBLE_USER_PAGE_SIZE/)
assert.match(feishuSource, /page < MAX_ELIGIBLE_USER_PAGES/)
assert.match(feishuSource, /employeesById\.set\(String\(employee\.user_id\)/)
assert.match(feishuSource, /eligibleUsersRequestId\s*=\s*0/)
assert.match(feishuSource, /const requestId = \+\+this\.eligibleUsersRequestId/)
assert.match(
  feishuSource,
  /requestId === this\.eligibleUsersRequestId/
)
assert.match(
  feishuSource,
  /componentWillUnmount[\s\S]*?this\.eligibleUsersRequestId \+= 1/
)
assert.match(feishuSource, /options=\{memberEmployees\.map/)
assert.match(
  feishuSource,
  /String\(employee\.user_id\) !== String\(primaryUserId\)/
)
assert.doesNotMatch(
  feishuSource,
  /Promise\.all\(\[\s*queryFeishuEligibleUsers[\s\S]*?queryFeishuGroups/
)
for (const key of [
  'eligibleUsersLoadError',
  'eligibleUsersLimitReached',
  'groupsLoadError',
  'primaryBindingTitle',
  'memberBindingTitle',
  'memberBindingDescription',
  'currentEnterpriseAdmin',
  'currentEnterpriseAdminLabel',
  'primaryAccount',
  'memberAccount',
  'selectMember',
  'memberSelectionRequired',
  'generatePrimaryCode',
  'generateMemberInvitation',
  'targetAccount',
  'rainbondAccount',
  'accountType',
  'unbound',
  'action',
]) {
  assert.strictEqual(typeof zhLocale.feishu[key], 'string')
  assert.strictEqual(typeof enLocale.feishu[key], 'string')
  assert.match(feishuSource, new RegExp(`getText\\(\\s*['"]${key}['"]`))
}
const usageKeys = [
  'usagePrimaryTitle',
  'usageRegisterGroupTitle',
  'usageAddMembersTitle',
  'usageBindMembersTitle',
  'usageGroupMessageTitle',
  'usageClearContextTitle',
]
let previousUsageIndex = -1
for (const key of usageKeys) {
  assert.strictEqual(typeof zhLocale.feishu[key], 'string')
  assert.strictEqual(typeof enLocale.feishu[key], 'string')
  const keyIndex = feishuSource.indexOf(`getText('${key}'`)
  assert.ok(keyIndex > previousUsageIndex, `${key} must follow the setup order`)
  previousUsageIndex = keyIndex
}
for (const command of ['/bind CODE', '/enable-group', '@机器人 + 问题', '/clear']) {
  assert.match(feishuSource, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
}
assert.match(feishuSource, /renderUsageGuide/)
assert.match(feishuSource, /className=\{styles\.usageSteps\}/)
assert.match(feishuSource, /renderUsageGuideModal/)
assert.match(feishuSource, /usageGuideVisible/)
assert.match(feishuSource, /this\.setState\(\{ usageGuideVisible: true \}\)/)
assert.doesNotMatch(feishuSource, /\{this\.renderUsageGuide\(\)\}/)
assert.match(feishuSource, /绑定后，可在飞书中使用 AI 助手。/)
assert.doesNotMatch(
  feishuSource,
  /App Secret 只会加密保存到 Agent 数据库，不需要再配置 FEISHU_\* 环境变量。/
)
for (const key of [
  'groupTitle',
  'groupColumnName',
  'groupColumnCapability',
  'groupColumnMembers',
  'groupColumnTime',
  'groupStatusActive',
  'groupStatusPending',
  'groupStatusDisabled',
  'groupStatusRevoked',
  'groupManage',
  'groupModalTitle',
  'groupCapabilityNotice',
  'groupPrimaryAutoIncluded',
  'groupPendingBindingNotice',
  'groupMemberRequired',
]) {
  assert.strictEqual(typeof zhLocale.feishu[key], 'string')
  assert.strictEqual(typeof enLocale.feishu[key], 'string')
  assert.match(feishuSource, new RegExp(`getText\\(\\s*['"]${key}['"]`))
}
assert.doesNotMatch(feishuSource, /className=\{styles\.groupSummary\}/)
assert.match(feishuSource, /className=\{styles\.groupTable\}/)
assert.match(feishuSource, /scroll=\{\{ x: 1045 \}\}/)
assert.match(feishuSource, /<Descriptions/)
assert.match(feishuSource, /groupMemberIds\.length/)
assert.match(feishuSource, /member\.status === ['"]pending_binding['"]/)
assert.match(feishuSource, /const configurableMembers = \(group\.members \|\| \[\]\)\.filter/)
assert.match(feishuSource, /String\(userId\) !== String\(primaryUserId\)/)
assert.match(feishuSource, /const activeCount = configurableMembers\.filter/)
assert.match(feishuSource, /const pendingCount = configurableMembers\.filter/)
assert.match(feishuSource, /this\.loadGroups/)
const primaryCodeHandler = feishuSource.match(
  /handleGeneratePrimaryCode\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)handleGenerateMemberCode/
)
assert.ok(primaryCodeHandler, 'Primary binding must have an independent handler')
assert.match(primaryCodeHandler[1], /generateBindingCode\(\{\},/)
const memberCodeHandler = feishuSource.match(
  /handleGenerateMemberCode\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)openGroupModal/
)
assert.ok(memberCodeHandler, 'Member invitation must have an independent handler')
assert.match(memberCodeHandler[1], /if \(!selectedEmployeeId\)/)
assert.match(memberCodeHandler[1], /\{ user_id: selectedEmployeeId \}/)
assert.doesNotMatch(feishuSource, /选择员工；留空则绑定当前管理员/)
assert.match(apiSource, /queryFeishuEligibleUsers/)
assert.match(apiSource, /queryFeishuGroups/)
assert.match(apiSource, /updateFeishuGroup/)
assert.match(apiSource, /deleteFeishuGroup/)
assert.match(feishuSource, /const currentGroup = groups\.find\(\(group\) => group\.status !== ['"]revoked['"]\)/)
assert.match(feishuSource, /每个企业只能对接一个飞书群聊/)
assert.match(feishuSource, /暂停不会释放名额，解除后才能更换/)
assert.match(feishuSource, /定时任务只向当前唯一有效群聊发送通知/)
assert.match(feishuSource, /确认解除当前群聊/)
assert.match(feishuSource, /deleteFeishuGroup/)
assert.doesNotMatch(feishuSource, /个人定时任务通知/)
assert.doesNotMatch(apiSource, /queryFeishuApprovals|queryApprovalPolicies|deleteApprovalPolicy/)
assert.match(apiSource, /export async function deleteKubernetesCredential/)
assert.match(auditSource, /飞书对话/)
assert.match(helperSource, /feishu:\s*['"]飞书对话['"]/)

assert.match(apiSource, /queryEnterpriseLicense/)
assert.match(apiSource, /console\/enterprise\/\$\{enterpriseId\}\/licenses/)
assert.match(contentSource, /licenseStatus/)
assert.match(contentSource, /LicenseFeatureGate/)
assert.match(configurationSource, /LicenseFeatureGate/)
assert.match(configurationSource, /AgentConfigurationTab/)
assert.match(licenseSource, /loading/)
assert.match(licenseSource, /unavailable/)
assert.match(licenseRequiredSource, /获取商业授权/)
assert.match(licenseRequiredSource, /当前平台授权/)

console.log('Configuration navigation structure test passed')
