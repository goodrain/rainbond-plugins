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
vm.runInNewContext(fs.readFileSync(path.join(output, 'main.js'), 'utf8'), {
  define(dependencies, factory) {
    assert.deepEqual(Array.from(dependencies), ['exports', 'react', 'xu-demo-data']);
    const exports = {};
    factory(exports, { createElement: (type, props) => ({ type, props }) }, { RainbondRootPagePlugin });
    plugin = exports.plugin;
  },
});
assert.ok(plugin instanceof RainbondRootPagePlugin, 'named plugin export is required');
assert.equal(plugin.viewPages.Platform, plugin.root);
const page = plugin.root();
assert.equal(page.type, 'iframe');
assert.match(page.props.srcDoc, /id="root"/);
assert.match(page.props.srcDoc, /<script>/);
assert.match(page.props.srcDoc, /流水线管理/);
assert.doesNotMatch(page.props.srcDoc, /<script[^>]+src=/i, 'plugin proxy serves a single file');
console.log('pipeline plugin bundle contract: passed');
