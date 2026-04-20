const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '..')
const constantsPath = path.join(rootDir, 'src/constants/featureGates.js')
const contentPagePath = path.join(rootDir, 'src/pages/content/index.js')

const constantsSource = fs.readFileSync(constantsPath, 'utf8')
const contentPageSource = fs.readFileSync(contentPagePath, 'utf8')
const failures = []

if (!constantsSource.includes("const defaultFeatureGates = ['VMExport', 'Snapshot', 'HostDevices']")) {
  failures.push('default required feature gates are missing or changed unexpectedly')
}

if (!constantsSource.includes('function mergeRequiredFeatureGates')) {
  failures.push('featureGates.js should expose mergeRequiredFeatureGates()')
}

if (!contentPageSource.includes('mergeRequiredFeatureGates')) {
  failures.push('content page should use mergeRequiredFeatureGates()')
}

if (!contentPageSource.includes('getEditableFeatureGates = featureGates =>')) {
  failures.push('content page should expose getEditableFeatureGates()')
}

if (!contentPageSource.includes('tagRender={this.renderFeatureGateTag}')) {
  failures.push('feature gate select should use a custom tag renderer')
}

if (!contentPageSource.includes('closable={!isRequired}')) {
  failures.push('required feature gate tags should not be closable')
}

if (!contentPageSource.includes('featureGates: mergeRequiredFeatureGates(featureGates)')) {
  failures.push('feature gate changes should merge required defaults back in')
}

if (!contentPageSource.includes('value={this.getEditableFeatureGates(config.featureGates)}')) {
  failures.push('feature gate select should only edit optional gates')
}

if (!contentPageSource.includes('featureGates: mergeRequiredFeatureGates([])')) {
  failures.push('initial feature gate state should start with required defaults')
}

if (!contentPageSource.includes("intl.get('featureGates.requiredTitle')")) {
  failures.push('required feature gates should have a dedicated read-only section')
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('required feature gate protections are in place')
