const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const babel = require('@babel/core');

const sourcePath = path.join(__dirname, '..', 'src', 'page', 'content', 'iframeUrl.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const transformed = babel.transformSync(source, {
  presets: ['@babel/preset-env'],
  filename: sourcePath,
}).code;

const moduleContext = {
  exports: {},
};
const context = vm.createContext({
  module: moduleContext,
  exports: moduleContext.exports,
  require,
});
vm.runInContext(transformed, context, { filename: sourcePath });

const { buildIframeSrc, buildIframeStyle, formatIframeBaseUrl } = moduleContext.exports;

assert.strictEqual(
  formatIframeBaseUrl('/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm/'),
  '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm',
);

assert.strictEqual(
  buildIframeSrc(
    '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm',
    '#/alert-rules',
    'jwt.token.value',
  ),
  '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm/?token=jwt.token.value#/alert-rules',
);

assert.strictEqual(
  buildIframeSrc(
    '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm/',
    '#/alert-rules',
    'token with spaces',
  ),
  '/console/regions/rainbond/backend/plugins/rainbond-enterprise-alarm/?token=token%20with%20spaces#/alert-rules',
);

assert.strictEqual(
  JSON.stringify(buildIframeStyle()),
  JSON.stringify({
    width: '100%',
    height: '100%',
    border: 'none',
  }),
);
