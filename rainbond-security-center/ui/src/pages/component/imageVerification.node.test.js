const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const filename = path.join(__dirname, 'imageVerification.js')
const source = fs.readFileSync(filename, 'utf8').replace(/export\s*\{[\s\S]*?\}\s*$/, '')
const sandbox = { module: { exports: {} }, exports: {} }
new vm.Script(`${source}\nmodule.exports = { collectImageMismatches, describeIssueCounts }`, { filename }).runInNewContext(sandbox)
const { collectImageMismatches, describeIssueCounts } = sandbox.module.exports

const mismatches = collectImageMismatches([
  {
    image: 'registry.example.com/app/a:1',
    image_verification: {
      status: 'mismatch',
      runtime_image: 'registry.example.com/app/b:2'
    }
  },
  {
    image: 'registry.example.com/app/a:1',
    image_verification: {
      status: 'mismatch',
      runtime_image: 'registry.example.com/app/b:2'
    }
  },
  { image_verification: { status: 'reference_match' } }
])
assert.deepStrictEqual(JSON.parse(JSON.stringify(mismatches)), [{
  scanImage: 'registry.example.com/app/a:1',
  runtimeImage: 'registry.example.com/app/b:2'
}])

assert.strictEqual(describeIssueCounts(2, 6), '2 条去重记录 / 6 次资源命中')
assert.strictEqual(describeIssueCounts(2, 2), '2 条去重记录')
