const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const babel = require('@babel/core');
const ReactDomServer = require('react-dom/server');
const { getEmbeddedWebVersion } = require('../build/embeddedWebVersion');
const embeddedWebVersion = getEmbeddedWebVersion();
assert.match(embeddedWebVersion, /^[0-9a-f]{16}$/);
const versionFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'alarm-web-version-'));
try {
  const fixtureFile = path.join(versionFixture, 'statik.go');
  fs.writeFileSync(fixtureFile, 'embedded fixture content');
  const firstVersion = getEmbeddedWebVersion(fixtureFile);
  fs.utimesSync(fixtureFile, new Date(0), new Date(0));
  assert.strictEqual(getEmbeddedWebVersion(fixtureFile), firstVersion, 'mtime changes do not invalidate identical web content');
  fs.appendFileSync(fixtureFile, ' updated');
  assert.notStrictEqual(getEmbeddedWebVersion(fixtureFile), firstVersion, 'changed embedded content invalidates the document');
  fs.writeFileSync(fixtureFile, '');
  assert.throws(() => getEmbeddedWebVersion(fixtureFile), /bundle is empty/);
} finally {
  fs.rmSync(versionFixture, { recursive: true, force: true });
}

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
    __ALARM_WEB_VERSION__: embeddedWebVersion,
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
assert.strictEqual(frame.props.src, `/console/regions/fixture-region/backend/plugins/rainbond-enterprise-alarm/?token=fixture-session&web_version=${embeddedWebVersion}#/alert-rules`);
assert.strictEqual(frame.props.sandbox, 'allow-same-origin allow-scripts allow-popups allow-forms allow-downloads');
assert.strictEqual(frame.props.scrolling, 'auto');

const originalFrameKey = frame.key;
const originalFrameSrc = frame.props.src;
const initialUpdates = updates;
content.props = { baseInfo: { ...content.props.baseInfo, currentLocale: 'en' } };
content.componentDidUpdate();
assert.strictEqual(updates, initialUpdates, 'ordinary host updates do not reset in-frame navigation or drafts');
assert.strictEqual(content.render().props.children.key, originalFrameKey);
assert.strictEqual(content.render().props.children.props.src, originalFrameSrc, 'host props do not invalidate the document cache key');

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
