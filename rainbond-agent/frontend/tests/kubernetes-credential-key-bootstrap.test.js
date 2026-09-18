const assert = require('assert')
const fs = require('fs')
const path = require('path')

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const apiSource = read('src/api/index.js')
const tabSource = read('src/pages/content/KubernetesCredentialsTab.js')

assert.match(apiSource, /credentials\/encryption\/status/)
assert.match(apiSource, /agent-kubernetes\/encryption-key/)
assert.match(apiSource, /confirm_create/)
assert.doesNotMatch(apiSource, /encryption[_A-Za-z]*key\s*:/i)

assert.match(tabSource, /ensureCredentialEncryptionReady/)
assert.match(tabSource, /initializeCredentialEncryptionKey/)
assert.match(tabSource, /pollCredentialEncryptionStatus/)
assert.match(tabSource, /credential_key_recovery_required|recovery_required/)
assert.match(tabSource, /初始化凭据加密密钥/)
assert.match(tabSource, /自动生成并启用/)
assert.match(tabSource, /Agent API.*重启/)
assert.match(tabSource, /componentWillUnmount/)
assert.match(tabSource, /clearTimeout/)

const bootstrapMethod = tabSource.match(
  /handleBootstrapRegionCredential\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)\n\s*\}\n\n\s*handleValidateCredential/
)
assert.ok(bootstrapMethod, 'bootstrap handler must exist')
assert.match(bootstrapMethod[1], /ensureCredentialEncryptionReady/)

const importMethod = tabSource.match(
  /handleImportCredential\s*=\s*\(\)\s*=>\s*\{([\s\S]*?)\n\s*\}\n\n\s*handleBootstrapRegionCredential/
)
assert.ok(importMethod, 'import handler must exist')
assert.match(importMethod[1], /ensureCredentialEncryptionReady/)

assert.doesNotMatch(tabSource, /COPILOT_CREDENTIAL_ENCRYPTION_KEY/)
assert.doesNotMatch(tabSource, /COPILOT_KUBE_CREDENTIAL_KEY/)

console.log('Kubernetes credential encryption bootstrap contract test passed')
