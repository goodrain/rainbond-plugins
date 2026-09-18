const assert = require('assert')
const fs = require('fs')
const path = require('path')

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

const source = read('src/pages/content/InspectionTab.js')
const apiSource = read('src/api/index.js')

for (const [label, value] of [
  ['仅记录', 'record_only'],
  ['总是通知到群聊', 'always'],
  ['异常或不确定时通知到群聊', 'attention_required'],
]) {
  assert.match(source, new RegExp(`label:\\s*['"]${label}['"],\\s*value:\\s*['"]${value}['"]`))
}

assert.match(source, /notifyStrategy:\s*item\.notification_policy\s*\|\|\s*['"]record_only['"]/, 'Task policy must round-trip from the API')
assert.match(source, /notification_policy:\s*values\.notifyStrategy/, 'Task save payload must persist the policy')
assert.match(source, /queryFeishuConfig/, 'New tasks must check the Feishu app configuration')
assert.match(source, /queryFeishuGroups/, 'New tasks must resolve the enterprise current group')
assert.match(source, /getScheduledTaskNotificationReadiness/, 'Existing tasks must check group readiness through the task API')
assert.match(source, /notification_ready/, 'The task form must render notification readiness')
assert.doesNotMatch(source, /handoff_ready|任务创建人|单聊通知|异常处置回调/, 'Scheduled task notification must not depend on private-chat delivery or callbacks')
assert.match(source, /去配置飞书群聊/, 'Unavailable notification settings must provide a group configuration action')
assert.match(source, /result_mode:\s*editingTaskId\s*\?/, 'Editing must preserve legacy result modes')
assert.match(source, /:\s*['"]assertion['"]/, 'New tasks must submit assertion mode explicitly')
assert.match(source, /\{editingTaskId\s*&&[\s\S]*?label=["']任务目的["']/, 'Only editing an existing task may show the task-purpose control')
assert.match(source, /SCHEDULED_TASK_DEMO_VALUES\s*=\s*\{[\s\S]*?taskName:\s*['"]集群稳定性每日巡检['"][\s\S]*?resultMode:\s*['"]assertion['"][\s\S]*?notifyStrategy:\s*['"]record_only['"]/, 'The demo must fill an assertion-mode cluster stability preset')
assert.match(source, /判断它现在是稳定、存在风险，还是已经不稳定/, 'The demo prompt must require a clear stability verdict')
assert.match(source, /CPU、内存、磁盘等资源是否长期接近上限/, 'The demo prompt must cover capacity trends in user-facing language')
assert.match(source, /Pod 是否频繁重启、长时间等待或启动失败/, 'The demo prompt must cover recurring workload failures')
assert.doesNotMatch(source, /仅执行查询类操作|只读健康巡检/, 'The demo prompt must not be limited to a read-only checklist')
assert.match(source, /fillScheduledTaskDemo\s*=\s*async[\s\S]*?setFieldsValue\(\{[\s\S]*?\.\.\.SCHEDULED_TASK_DEMO_VALUES[\s\S]*?cluster:\s*undefined[\s\S]*?team:\s*undefined[\s\S]*?app:\s*undefined[\s\S]*?component:\s*undefined/, 'The demo action must reset and refill the complete target preset')
assert.match(source, /!editingTaskId\s*&&\s*\([\s\S]*?Tooltip title=["']填充集群巡检 Demo["'][\s\S]*?ExperimentOutlined/, 'The demo icon must only appear when creating a task')
assert.doesNotMatch(source, /群聊选|目标群|notification_target|chat_id/, 'The task form must not expose a group selector or delivery target')
assert.match(apiSource, /export async function getScheduledTaskNotificationReadiness/)
assert.match(apiSource, /notification-readiness/)

console.log('Scheduled task notification contract test passed')
