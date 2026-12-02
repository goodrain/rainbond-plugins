const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const output = path.resolve(__dirname, '../dist');
assert.deepEqual(fs.readdirSync(output), ['main.js'], 'plugin must ship as one JavaScript file');
let plugin;
class RainbondRootPagePlugin {
  setRootPage(page) { this.root = page; return this; }
  addOtherPage(page) { this.other = page; return this; }
}
const sandbox = {
  define(dependencies, factory) {
    assert.deepEqual(Array.from(dependencies), ['exports', 'react', 'xu-demo-data']);
    const exports = {};
    factory(exports, { createElement: (type, props) => ({ type, props }) }, { RainbondRootPagePlugin });
    plugin = exports.plugin;
  },
};
vm.runInNewContext(fs.readFileSync(path.join(output, 'main.js'), 'utf8'), sandbox);
assert.ok(plugin instanceof RainbondRootPagePlugin, 'named plugin export is required');
assert.equal(plugin.viewPages.Platform, plugin.root);
const page = plugin.root();
assert.equal(page.type, 'iframe');
assert.match(page.props.srcDoc, /id="root"/);
assert.match(page.props.srcDoc, /<script>/);
assert.match(page.props.srcDoc, /流水线管理/);
assert.doesNotMatch(page.props.srcDoc, /<script[^>]+src=/i, 'plugin proxy serves a single file');
const regionPage = plugin.root({ baseInfo: { region_name: 'arm-test', token: 'synthetic-host-session' } });
assert.equal(regionPage.props['data-region-name'], 'arm-test', 'use the host plugin region');
assert.equal(regionPage.props.key, ':arm-test', 'switching regions must remount the embedded app');
assert.doesNotMatch(regionPage.props.srcDoc, /synthetic-host-session/, 'host credentials must not be serialized');
assert.equal(plugin.root({ globalUtile: { getCurrRegionName: () => 'legacy-region' } }).props['data-region-name'], 'legacy-region');
sandbox.location = { hash: '#/enterprise/test/plugins/rainbond-enterprise-pipeline?regionName=legacy-arm', search: '' };
sandbox.URLSearchParams = URLSearchParams;
assert.equal(plugin.root().props['data-region-name'], 'legacy-arm', 'legacy hosts can provide an explicit route region');
assert.equal(plugin.root({ baseInfo: { region_name: 'host-region' } }).props['data-region-name'], 'host-region', 'loader metadata takes priority over the route');
const enterprisePage = plugin.root({ baseInfo: { region_name: 'arm-test', currentUser: { enterprise_id: 'enterprise-one' } } });
assert.equal(enterprisePage.props['data-enterprise-id'], 'enterprise-one');
assert.equal(enterprisePage.props.key, 'enterprise-one:arm-test');
assert.equal(plugin.root().props['data-enterprise-id'], 'test', 'older hosts use the explicit enterprise route');
console.log('pipeline plugin bundle contract: passed');
