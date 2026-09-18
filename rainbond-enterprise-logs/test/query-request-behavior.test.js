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
const productionConfigSource = readFileSync(
  join(__dirname, '..', 'build', 'webpack.prod.config.js'),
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

test('running a query requires a selected component', () => {
  assert.match(contentPageSource, /const REQUIRED_QUERY_LABELS = \['service_alias'\]/)
  assert.match(contentPageSource, /请先选择团队和组件后再运行查询/)
})

test('only label changes refresh the current condition candidates', () => {
  const updateStart = contentPageSource.indexOf('updateConditionWithCascade')
  const updateEnd = contentPageSource.indexOf('handleConditionChange', updateStart)
  const updateBlock = contentPageSource.slice(updateStart, updateEnd)

  assert.match(
    updateBlock,
    /field === 'label' &&[\s\S]*this\.isRemoteValueLabel\(targetCondition\?\.label\)/
  )
})

test('production JavaScript bundle uses a hash-only filename', () => {
  assert.match(
    productionConfigSource,
    /filename:\s*'\[contenthash\]\.js'/
  )
  assert.doesNotMatch(productionConfigSource, /filename:\s*'\[name\][^']*\.js'/)
})
