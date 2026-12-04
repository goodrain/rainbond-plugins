const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const babel = require('@babel/core');
const ReactDomServer = require('react-dom/server');

function loadSource(relativePath) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    babelrc: false,
    configFile: false,
    presets: ['@babel/preset-env', '@babel/preset-react'],
  }).code;
  const loaded = { exports: {} };
  vm.runInNewContext(source, {
    module: loaded,
    exports: loaded.exports,
    require(name) {
      if (name === 'js-cookie') return { get: () => 'fixture-session' };
      if (name === './index.less') return { container: 'alarm-shell' };
      if (name === './iframeUrl') return loadSource('src/page/content/iframeUrl.js');
      return require(name);
    },
    window: { location: { hash: '#/plugins/alarm?regionName=fixture-region' } },
    Date,
    URLSearchParams,
  }, { filename });
  return loaded.exports;
}

const Content = loadSource('src/page/content/index.js').default;
const content = new Content({ baseInfo: {} });
let updates = 0;
content.setState = (patch) => {
  updates += 1;
  content.state = { ...content.state, ...patch };
};
content.componentDidMount();
assert.strictEqual(Boolean(content.render().props.children), false, 'wait for plugin identity');

content.props = { baseInfo: { pluginsList: [{ name: 'rainbond-enterprise-alarm' }] } };
content.componentDidUpdate();
let frame = content.render().props.children;
assert.strictEqual(frame.type, 'iframe', 'the production shell directly contains one iframe');
assert.strictEqual(frame.props.title, '告警中心');
assert.strictEqual(frame.props.src, '/console/regions/fixture-region/backend/plugins/rainbond-enterprise-alarm/?token=fixture-session#/alert-rules');
assert.strictEqual(frame.props.sandbox, 'allow-same-origin allow-scripts allow-popups allow-forms allow-downloads');
assert.strictEqual(frame.props.scrolling, 'auto');

const originalFrameKey = frame.key;
const initialUpdates = updates;
content.componentDidUpdate();
assert.strictEqual(updates, initialUpdates, 'ordinary host updates do not reset in-frame navigation or drafts');
assert.strictEqual(content.render().props.children.key, originalFrameKey);

const html = ReactDomServer.renderToStaticMarkup(content.render());
assert.strictEqual((html.match(/<iframe/g) || []).length, 1);
assert(!html.includes('<nav') && !html.includes('<ul'), 'the shell must not add another navigation');
assert(!html.includes('告警用户') && !html.includes('联系方式'), 'legacy sidebar labels must not shadow web navigation');

content.props = { baseInfo: { region_name: 'another-region', pluginsList: [{ name: 'rainbond-enterprise-alarm' }] } };
content.componentDidUpdate();
frame = content.render().props.children;
assert(frame.props.src.startsWith('/console/regions/another-region/backend/plugins/'));
assert(frame.props.src.endsWith('#/alert-rules'));
console.log('Production alarm shell contract passed.');
