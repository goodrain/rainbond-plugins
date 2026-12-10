const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const React = require('react');
const ReactDomServer = require('react-dom/server');

let status = 200;
let checks = 0;
let deferResponses = false;
const pending = [];
const ui = Object.fromEntries(['Spin', 'Alert', 'Button'].map((name) => [name, (props) => (
  React.createElement('div', { 'data-ui': name }, props.message || props.tip, props.action, props.children)
)]));
const transport = async (url, options) => {
  checks += 1;
  assert(!url.includes('?'), 'credentials never enter a URL');
  const region = url.match(/\/regions\/([^/]+)/)[1];
  const app = JSON.parse(options.body).region_app_id;
  const response = { status, json: async () => ({ bean: { protocol: 1, user_id: 17, username: 'Fixture User',
    enterprise_id: 'fixture-enterprise', region_name: region, plugin_id: 'rainbond-enterprise-alarm',
    region_app_id: app, access: true, role: 'Admin' } }) };
  return deferResponses ? new Promise((resolve) => pending.push(() => resolve(response))) : response;
};

function loadSource(relativePath) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const source = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, presets: ['@babel/preset-env', '@babel/preset-react'],
  }).code;
  const loaded = { exports: {} };
  vm.runInNewContext(source, {
    module: loaded, exports: loaded.exports,
    require(name) {
      if (name === 'js-cookie') throw new Error('the shell must not read browser credentials');
      if (name === 'antd') return ui;
      if (name === './index.less') return { container: 'alarm-shell' };
      if (name === './iframeUrl') return loadSource('src/page/content/iframeUrl.js');
      if (name === './sessionContext') return loadSource('src/page/content/sessionContext.js');
      return require(name);
    },
    window: { location: { hash: '#/plugins/alarm?regionName=fixture-region' } },
    fetch: transport, AbortController, setTimeout, clearTimeout, Date, URLSearchParams,
  }, { filename });
  return loaded.exports;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const render = (component) => ReactDomServer.renderToStaticMarkup(component.render());
async function run() {
  const Content = loadSource('src/page/content/index.js').default;
  const content = new Content({ baseInfo: {} });
  content.setState = (patch) => {
    const update = typeof patch === 'function' ? patch(content.state) : patch;
    content.state = { ...content.state, ...update };
  };
  content.componentDidMount();
  assert(!render(content).includes('<iframe'), 'wait for the installed plugin identity');

  content.props = { baseInfo: { pluginsList: [{ name: 'rainbond-enterprise-alarm', region_app_id: 'first-app' }] } };
  content.componentDidUpdate();
  await tick();
  let html = render(content);
  assert.equal((html.match(/<iframe/g) || []).length, 1);
  assert(html.includes('/console/regions/fixture-region/backend/plugins/rainbond-enterprise-alarm/#/alert-rules'));
  assert(!html.includes('?token=') && !html.includes('<nav') && !html.includes('<ul'));
  assert(html.includes('allow-same-origin allow-scripts allow-popups allow-forms allow-downloads'));
  const initialChecks = checks;
  content.componentDidUpdate();
  await tick();
  assert.equal(checks, initialChecks, 'host updates preserve in-frame navigation and pending drafts');

  for (const nextStatus of [401, 403, 404, 503]) {
    status = nextStatus;
    content.props = { baseInfo: { region_name: 'region-' + nextStatus,
      pluginsList: [{ name: 'rainbond-enterprise-alarm', region_app_id: 'app-' + nextStatus }] } };
    content.componentDidUpdate();
    await tick();
    html = render(content);
    assert(!html.includes('<iframe'), 'unavailable authentication must never open a frame');
    assert(html.includes('data-ui="Alert"'), 'every error is visible');
    assert(!html.includes('密码') && !html.includes('password'), 'there is no second password prompt');
  }
  status = 200;
  deferResponses = true;
  for (const region of ['older-region', 'newer-region']) {
    content.props = { baseInfo: { region_name: region,
      pluginsList: [{ name: 'rainbond-enterprise-alarm', region_app_id: region + '-app' }] } };
    content.componentDidUpdate();
  }
  pending.shift()();
  await tick();
  assert(!render(content).includes('<iframe'), 'a delayed older permission response cannot open another installation');
  pending.shift()();
  await tick();
  assert(render(content).includes('/console/regions/newer-region/backend/plugins/'));
  content.componentWillUnmount();
  console.log('Managed alarm shell contract passed.');
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
