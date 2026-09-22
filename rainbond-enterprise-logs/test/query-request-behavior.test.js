const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')

const contentPagePath = join(
  __dirname,
  '..',
  'src',
  'pages',
  'content',
  'index.js'
)
const contentPageSource = readFileSync(contentPagePath, 'utf8')
const scopePathSource = readFileSync(
  join(
    __dirname,
    '..',
    'src',
    'pages',
    'content',
    'components',
    'QueryScopePath.js'
  ),
  'utf8'
)
const lokiFilterRowSource = readFileSync(
  join(
    __dirname,
    '..',
    'src',
    'pages',
    'content',
    'components',
    'LokiFilterRow.js'
  ),
  'utf8'
)
const logqlQueryPanelSource = readFileSync(
  join(
    __dirname,
    '..',
    'src',
    'pages',
    'content',
    'components',
    'LogQLQueryPanel.js'
  ),
  'utf8'
)
const productionConfigSource = readFileSync(
  join(__dirname, '..', 'build', 'webpack.prod.config.js'),
  'utf8'
)
const rootModuleSource = readFileSync(
  join(__dirname, '..', 'src', 'modules', 'root.js'),
  'utf8'
)

test('page mount does not preload components for every enterprise team', () => {
  const mountStart = contentPageSource.indexOf('componentDidMount()')
  const mountEnd = contentPageSource.indexOf('componentWillUnmount()', mountStart)
  const mountBlock = contentPageSource.slice(mountStart, mountEnd)

  assert.doesNotMatch(contentPageSource, /loadAllTeamComponents/)
  assert.doesNotMatch(mountBlock, /loadSelectedTeamComponents|fetchTeamComponents/)
})

test('component metadata is fetched once for the selected team and cached', () => {
  assert.match(contentPageSource, /loadSelectedTeamComponents/)
  assert.match(contentPageSource, /type:\s*'index\/fetchTeamComponents'/)
  assert.match(contentPageSource, /componentDisplayByTeamKey/)
  assert.match(contentPageSource, /teamComponentRequestKeys/)
  assert.doesNotMatch(contentPageSource, /Promise\.all\([\s\S]*fetchTeamComponents/)
})

test('component candidates keep Loki aliases as values and render readable names', () => {
  assert.match(
    contentPageSource,
    /condition\.label === 'service_alias'[\s\S]*componentDisplayByTeamKey[\s\S]*label:/
  )
  assert.match(contentPageSource, /value,\s*label:/)
})

test('filter order requires team before component and component before descendants', () => {
  assert.match(contentPageSource, /canUseLabelAtIndex/)
  assert.match(contentPageSource, /case 'service_alias':[\s\S]*'namespace'/)
  assert.match(contentPageSource, /case 'container':[\s\S]*case 'stream':[\s\S]*'service_alias'/)
})

test('query scope uses one simple fixed row without add, delete, or operator controls', () => {
  assert.match(
    contentPageSource,
    /const CONDITION_DEFINITIONS = \[[\s\S]*'namespace'[\s\S]*'service_alias'[\s\S]*'container'[\s\S]*'stream'/
  )
  assert.match(contentPageSource, /QueryScopePath/)
  assert.doesNotMatch(contentPageSource, /QueryConditionCard/)
  assert.doesNotMatch(contentPageSource, /AddConditionCard/)
  assert.doesNotMatch(contentPageSource, /handleAddCondition|handleRemoveCondition/)
  assert.doesNotMatch(scopePathSource, /DeleteOutlined|condition\.operator|operatorOptions/)
  assert.match(scopePathSource, /simpleConditionRow/)
  assert.match(scopePathSource, /团队/)
  assert.match(scopePathSource, /组件/)
  assert.match(scopePathSource, /容器/)
  assert.match(scopePathSource, /日志级别/)
})

test('team selection enables component without forcing a popup', () => {
  assert.doesNotMatch(scopePathSource, /useEffect|setComponentOpen|componentOpen/)
  assert.doesNotMatch(scopePathSource, /RightOutlined|TeamOutlined|AppstoreOutlined|FilterOutlined/)
  assert.match(scopePathSource, /showSearch/)
})

test('run query action lives in the scope path instead of the secondary filters', () => {
  assert.match(scopePathSource, /运行查询/)
  assert.match(scopePathSource, /queryDisabled/)
  assert.doesNotMatch(lokiFilterRowSource, /运行查询|CaretRightOutlined|onStartQuery/)
})

test('all structured conditions use equality and hide operator selection', () => {
  assert.doesNotMatch(contentPageSource, /const OPERATOR_OPTIONS/)
  assert.match(contentPageSource, /operator:\s*'='/)
  assert.match(contentPageSource, /`\$\{item\.label\}="\$\{this\.escapeQueryValue\(item\.value\)\}"`/)
})

test('running a query requires a selected component', () => {
  assert.match(contentPageSource, /const REQUIRED_QUERY_LABELS = \['service_alias'\]/)
  assert.match(contentPageSource, /请先选择团队和组件后再运行查询/)
})

test('upstream value changes automatically load the next condition candidates', () => {
  const updateStart = contentPageSource.indexOf('handleConditionValueChange')
  const updateEnd = contentPageSource.indexOf('handleLokiFilterTypeChange', updateStart)
  const updateBlock = contentPageSource.slice(updateStart, updateEnd)

  assert.match(updateBlock, /label === 'namespace'[\s\S]*loadSelectedTeamComponents/)
  assert.match(updateBlock, /label === 'service_alias'[\s\S]*'container'[\s\S]*'stream'/)
})

test('production JavaScript bundle uses a hash-only filename', () => {
  assert.match(
    productionConfigSource,
    /filename:\s*'\[contenthash\]\.js'/
  )
  assert.doesNotMatch(productionConfigSource, /filename:\s*'\[name\][^']*\.js'/)
})

test('plugin root imports the content page with its Git-tracked path casing', () => {
  assert.match(rootModuleSource, /\.\.\/pages\/content\/index/)
  assert.doesNotMatch(rootModuleSource, /\.\.\/pages\/Content\/index/)
})

test('log line count keeps Loki requests at or below five thousand rows', () => {
  assert.match(
    contentPageSource,
    /展示5000 行'[\s\S]*value:\s*5000/
  )
  assert.doesNotMatch(contentPageSource, /展示10000 行|展示20000 行/)
  assert.match(contentPageSource, /LOG_QUERY_LIMIT/)
})

test('query mode switch keeps visual query and LogQL query as separate inputs', () => {
  assert.match(contentPageSource, /queryMode:\s*'visual'/)
  assert.match(contentPageSource, /logqlQuery:\s*''/)
  assert.match(contentPageSource, /handleQueryModeChange/)
  assert.match(contentPageSource, /可视化查询/)
  assert.match(contentPageSource, /LogQL 查询/)
  assert.match(contentPageSource, /queryMode === 'visual'/)
  assert.match(contentPageSource, /LogQLQueryPanel/)
})

test('visual query previews its generated LogQL and can open it in the editor', () => {
  assert.match(lokiFilterRowSource, /当前 LogQL/)
  assert.match(lokiFilterRowSource, /在 LogQL 中编辑/)
  assert.match(lokiFilterRowSource, /logqlExpression/)
  assert.match(lokiFilterRowSource, /onEditLogql/)
  assert.match(contentPageSource, /visualLogqlExpression/)
  assert.match(contentPageSource, /handleEditGeneratedLogql/)
  assert.match(contentPageSource, /logqlQuery:\s*visualLogqlExpression/)
})

test('LogQL panel exposes team scope, editor actions, shared controls, and keyboard execution', () => {
  assert.match(logqlQueryPanelSource, /团队范围/)
  assert.match(logqlQueryPanelSource, /LogQL 查询语句/)
  assert.match(logqlQueryPanelSource, /使用示例/)
  assert.match(logqlQueryPanelSource, /清空/)
  assert.match(logqlQueryPanelSource, /event\.(ctrlKey|metaKey)/)
  assert.match(logqlQueryPanelSource, /onStartQuery/)
  assert.match(logqlQueryPanelSource, /lineCountOptions/)
  assert.match(logqlQueryPanelSource, /timeRangePresetOptions/)
  assert.match(logqlQueryPanelSource, /autoRefreshOptions/)
})

test('query execution uses the selected mode expression for logs and volume', () => {
  assert.match(contentPageSource, /getEffectiveQueryExpression/)
  assert.match(contentPageSource, /validateLogqlQuery/)
  assert.match(contentPageSource, /buildLogVolumeExpression\(expr,/)
  assert.match(contentPageSource, /queryMode:\s*this\.state\.queryMode/)
  assert.match(contentPageSource, /logqlQuery:\s*this\.state\.logqlQuery/)
})
