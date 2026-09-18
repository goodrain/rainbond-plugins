const assert = require('assert')
const path = require('path')
const Module = require('module')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { transformFileSync } = require('@babel/core')
const filename = path.resolve(__dirname, '../src/pages/content/helpers.js')
const { code } = transformFileSync(filename, { babelrc: false, configFile: false,
  presets: [['@babel/preset-env', { targets: { node: 'current' } }], '@babel/preset-react'] })
const loaded = new Module(filename, module)
loaded.paths = module.paths
loaded.require = (name) => {
  if (name.endsWith('.less')) return {}
  if (name === 'antd') return { Tooltip: ({ children }) => React.createElement('span', null, children), Badge: () => null, Tag: () => null }
  return require(name)
}
loaded._compile(code, filename)
const render = (record) => renderToStaticMarkup(loaded.exports.renderOperationContent(record))
const base = { operationType: '团队级操作', operationContent: '创建 qwen3-1.7b-gpu 模型实例', targetContext: {team_name: 'default', team_display_name: 'admin 工作空间'} }
for (const extra of [
  {}, // Historical agent records lost their AI fields.
  {instance_name: 'qwen3-1.7b-gpu'},
  {operation_descriptor: {resource_type: 'ai_engine_instance'}},
  {model_key: 'modelscope:Qwen/Qwen3-1.7B'},
]) {
  const html = render({...base, targetContext: {...base.targetContext, ...extra}})
  assert.ok(html.includes('qwen3-1.7b-gpu'), html)
  assert.ok(html.includes('模型实例'), html)
  assert.ok(!html.includes('admin 工作空间'), html)
}
const unknown = render({...base, operationContent: '修改 未知资源配置'})
assert.ok(!unknown.includes('admin 工作空间'), unknown)
console.log('audit rendering tests passed')
