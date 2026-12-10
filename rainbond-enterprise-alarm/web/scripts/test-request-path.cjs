const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const webRoot = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const ts = require(path.join(webRoot, 'node_modules', 'typescript'));
const sourcePath = path.join(webRoot, 'src', 'utils', 'request.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const tree = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
assert.equal(tree.parseDiagnostics.length, 0, 'the actual request source must parse');

// Execute the real private URL helpers and request interceptor, without loading
// authentication, UI dependencies, response handlers or any network transport.
const declarationNames = new Set(['getRegionID', 'getBasePath', 'request']);
const selected = [];
const found = new Set();
let interceptors = 0;
for (const node of tree.statements) {
  if (ts.isVariableStatement(node)) {
    const names = node.declarationList.declarations
      .filter((item) => ts.isIdentifier(item.name))
      .map((item) => item.name.text);
    if (names.some((name) => declarationNames.has(name))) {
      assert(names.every((name) => declarationNames.has(name)), 'URL declarations must remain independently testable');
      names.forEach((name) => found.add(name));
      selected.push(node.getText(tree));
    }
  }
  if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
      && node.expression.expression.getText(tree) === 'request.interceptors.request.use') {
    interceptors += 1;
    selected.push(node.getText(tree));
  }
}
assert.equal(found.size, declarationNames.size, 'actual URL declarations must be present');
assert.equal(interceptors, 1, 'exactly one actual request interceptor must be tested');
const compiled = ts.transpileModule(
  selected.join('\n') + '\nglobalThis.requestPathHelpers = { getRegionID, getBasePath };\n',
  { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } },
).outputText;

function load(pathname, hash) {
  let interceptor;
  let defaults;
  const context = vm.createContext({
    window: { location: { pathname, hash } },
    URLSearchParams,
    i18next: { language: 'test-language' },
    errorHandler() { throw new Error('response error handler must not execute'); },
    extend(options) {
      defaults = options;
      return { interceptors: { request: { use(callback) { interceptor = callback; } } } };
    },
  });
  vm.runInContext(compiled, context, { filename: sourcePath });
  assert.equal(typeof interceptor, 'function');
  return { ...context.requestPathHelpers, interceptor, defaults };
}

test('Console pathname region takes precedence over a stale hash region', () => {
  const actual = load(
    '/console/regions/current-region/backend/plugins/rainbond-enterprise-alarm/',
    '#/alert-rules?regionName=older-region',
  );
  assert.equal(actual.getRegionID(), 'current-region');
  assert.equal(actual.getBasePath(), '/console/regions/current-region/backend/plugins/rainbond-enterprise-alarm');
});

test('legacy hash region remains supported outside the Console proxy pathname', () => {
  const actual = load('/standalone/', '#/alert-rules?other=value&regionName=legacy-region');
  assert.equal(actual.getRegionID(), 'legacy-region');
  assert.equal(actual.getBasePath(), '/console/regions/legacy-region/backend/plugins/rainbond-enterprise-alarm');
});

test('hash region parsing uses URLSearchParams and an absent region stays empty', () => {
  assert.equal(load('/standalone/', '#/alert-rules?regionName=region%2Dthree').getRegionID(), 'region-three');
  assert.equal(load('/standalone/', '#/alert-rules').getRegionID(), '');
});

test('actual interceptor sends API paths and query strings through the region proxy', () => {
  const actual = load('/console/regions/arm-region/backend/plugins/rainbond-enterprise-alarm/', '#/alert-rules');
  const result = actual.interceptor('/api/n9e/self/profile?page=2', { method: 'GET', headers: {} });
  assert.equal(result.url,
    '/console/regions/arm-region/backend/plugins/rainbond-enterprise-alarm/api/n9e/self/profile?page=2');
});

test('actual request setup retains credentials, options and caller headers', () => {
  const actual = load('/standalone/', '#/alert-rules?regionName=legacy-region');
  const options = { method: 'POST', data: { selected: true }, headers: { Accept: 'application/json' } };
  const result = actual.interceptor('/api/n9e/query', options);
  assert.equal(actual.defaults.credentials, 'include');
  assert.equal(result.options.method, options.method);
  assert.equal(result.options.data, options.data);
  assert.deepEqual({ ...result.options.headers }, { Accept: 'application/json', 'X-Language': 'test-language' });
  assert.deepEqual(options.headers, { Accept: 'application/json' });
  assert.equal(result.url, '/console/regions/legacy-region/backend/plugins/rainbond-enterprise-alarm/api/n9e/query');
});
