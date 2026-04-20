const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '..')
const localePaths = [
  path.join(rootDir, 'src/locales/zh-CN.json'),
  path.join(rootDir, 'src/locales/en-US.json'),
]

const forbiddenPatterns = [
  /KubeVirt CR/i,
  /permittedHostDevices/,
  /^spec:\s*$/m,
  /^configuration:\s*$/m,
  /Example YAML/i,
  /示例 YAML/,
]

const failures = []

for (const localePath of localePaths) {
  const locale = JSON.parse(fs.readFileSync(localePath, 'utf8'))

  for (const [key, value] of Object.entries(locale)) {
    if (!key.startsWith('guide.') || typeof value !== 'string') {
      continue
    }

    for (const pattern of forbiddenPatterns) {
      if (pattern.test(value)) {
        failures.push(`${path.basename(localePath)}:${key} contains forbidden guide content: ${pattern}`)
      }
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('guide copy is platform-form focused')
