const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.resolve(__dirname, '..')

function collectTests(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(directory, entry.name)
    return entry.isDirectory()
      ? collectTests(filename)
      : entry.name.endsWith('.node.test.js') ? [filename] : []
  })
}

const tests = collectTests(path.join(root, 'src')).sort()
for (const filename of tests) {
  const result = spawnSync(process.execPath, [filename], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status || 1)
}
console.log(`Passed ${tests.length} Node test suites`)
