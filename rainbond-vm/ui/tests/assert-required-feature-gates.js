const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '..')
const constantsPath = path.join(rootDir, 'src/constants/featureGates.js')
const contentPagePath = path.join(rootDir, 'src/pages/content/index.js')

const constantsSource = fs.readFileSync(constantsPath, 'utf8')
const contentPageSource = fs.readFileSync(contentPagePath, 'utf8')
const failures = []

if (!constantsSource.includes("const defaultFeatureGates = ['VMExport', 'HostDevices']")) {
  failures.push('default displayed feature gates should only include VMExport and HostDevices')
}

if (constantsSource.includes('function mergeRequiredFeatureGates')) {
  failures.push('featureGates.js should no longer merge required feature gates into saved config')
}

if (contentPageSource.includes('mergeRequiredFeatureGates')) {
  failures.push('content page should keep raw featureGates instead of merging defaults into saved config')
}

if (contentPageSource.includes('getEditableFeatureGates = featureGates =>')) {
  failures.push('content page should not expose editable feature gate helpers anymore')
}

if (contentPageSource.includes('<Select')) {
  failures.push('feature gates should not render an editable Select anymore')
}

if (!contentPageSource.includes('featureGates: config?.featureGates || []')) {
  failures.push('config normalization should preserve the raw featureGates array')
}

if (!contentPageSource.includes('featureGates: this.state.config.featureGates')) {
  failures.push('save payload should forward the raw featureGates value unchanged')
}

if (contentPageSource.includes("intl.get('featureGates.selected')")) {
  failures.push('feature gates should not show a summary of all enabled gates')
}

if (!contentPageSource.includes('defaultFeatureGates.map(gate => {')) {
  failures.push('feature gate section should still render the fixed displayed gate list')
}

if (!contentPageSource.includes("intl.get('featureGates.readonlyTitle')")) {
  failures.push('feature gates should have a dedicated read-only title')
}

if (!contentPageSource.includes("intl.get('featureGates.readonlyHint')")) {
  failures.push('feature gates should explain that the section is display-only')
}

if (failures.length > 0) {
  console.error(failures.join('\n'))
  process.exit(1)
}

console.log('required feature gate protections are in place')
