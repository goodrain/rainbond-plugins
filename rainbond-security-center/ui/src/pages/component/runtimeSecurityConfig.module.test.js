const assert = require('assert')
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, 'runtimeSecurityConfig.js'), 'utf8')

assert.doesNotMatch(source, /module\.exports|exports\./)
