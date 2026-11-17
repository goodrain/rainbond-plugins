const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '..')
const helperPath = path.join(rootDir, 'src/pages/other/diskUsageHelpers.js')
const pagePath = path.join(rootDir, 'src/pages/other/DiskUsageBars.js')

const helperSource = fs.readFileSync(helperPath, 'utf8')
const pageSource = fs.readFileSync(pagePath, 'utf8')
const failures = []

if (/module\.exports\b/.test(helperSource)) {
  failures.push('diskUsageHelpers.js still uses CommonJS module.exports')
}

if (!/export\s*\{[\s\S]*buildDiskUsageRows/.test(helperSource)) {
  failures.push('diskUsageHelpers.js should export buildDiskUsageRows through ESM syntax')
}

if (/require\(['"]\.\/diskUsageHelpers['"]\)/.test(pageSource)) {
  failures.push('DiskUsageBars.js still loads diskUsageHelpers through CommonJS require()')
}

if (!/from ['"]\.\/diskUsageHelpers['"]/.test(pageSource)) {
  failures.push('DiskUsageBars.js should import diskUsageHelpers through ESM import syntax')
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('disk usage helpers are ESM-compatible')
