const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = import('data:text/javascript;base64,' + fs.readFileSync(path.join(__dirname, '../src/diskCleanup/pages/content/model.js')).toString('base64'));
test('zero days applies to node images while other node retention stays bounded', async () => {
  const { validRule, minimumRuleValue } = await model;
  const rule = { imageIdleDays: 0, cacheIdleDays: 14, dependencyIdleDays: 30, retentionDays: 30 };
  assert.equal(validRule('nodeResources', rule), true);
  assert.equal(validRule('nodeResources', { ...rule, imageIdleDays: -1 }), false);
  assert.equal(validRule('nodeResources', { ...rule, imageIdleDays: 366 }), false);
  assert.equal(validRule('nodeResources', { ...rule, cacheIdleDays: 0 }), false);
  assert.equal(validRule('uploads', { idleDays: 0 }), false);
  assert.equal(minimumRuleValue('nodeResources', 'imageIdleDays'), 0);
  assert.equal(minimumRuleValue('nodeResources', 'cacheIdleDays'), 1);
});
test('node image deletion remains an explicit per-resource selection', async () => {
  const { selectedSummary, normalizeTaskResult } = await model;
  const selected = { id: 'selected-image', size: 9, category: 'nodeResources', actions: [] };
  const retained = { id: 'retained-image', size: 2, category: 'nodeResources', actions: [] };
  assert.deepEqual(selectedSummary([selected, retained], ['selected-image']).items, [selected]);
  assert.deepEqual(selectedSummary([selected, retained], []).items, []);
  assert.equal(normalizeTaskResult({ state: 'succeeded', logicalBytes: 9 }).reclaimedSize, null);
});
