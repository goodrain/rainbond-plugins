const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '..')
const featureGatesPath = path.join(rootDir, 'src/constants/featureGates.js')
const contentPagePath = path.join(rootDir, 'src/pages/content/index.js')

const featureGatesSource = fs.readFileSync(featureGatesPath, 'utf8')
const contentPageSource = fs.readFileSync(contentPagePath, 'utf8')
const failures = []

if (/module\.exports\b/.test(featureGatesSource)) {
  failures.push('featureGates.js still uses CommonJS module.exports')
}

if (/require\(['"]\.\.\/\.\.\/constants\/featureGates['"]\)/.test(contentPageSource)) {
  failures.push('content page still loads feature gates through CommonJS require()')
}

if (!/from ['"]\.\.\/\.\.\/constants\/featureGates['"]/.test(contentPageSource)) {
  failures.push('content page should import feature gates through ESM import syntax')
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('feature gate modules are ESM-compatible')
