"""N9e image builds must consume the current sibling web source and verify its embedding."""
import copy
import fnmatch
import json
from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts/plugin-ci'))
import changed_plugins  # noqa: E402

CATALOG = json.loads((ROOT / 'build/plugin-catalog.json').read_text())['plugins']
PLUGIN = 'rainbond-enterprise-alarm'


class N9eWebBuildTests(unittest.TestCase):
    def test_context_excludes_local_env_overrides_and_keeps_public_production_env(self):
        patterns = (ROOT / PLUGIN / '.dockerignore').read_text().splitlines()
        for name in ('web/.env.local', 'web/.env.production.local', 'web/.env.development.local'):
            with self.subTest(name=name):
                self.assertTrue(any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns))
        self.assertFalse(any(fnmatch.fnmatchcase('web/.env.production', pattern) for pattern in patterns))

    def test_release_and_pr_keep_go_module_but_include_sibling_web_context(self):
        plan = changed_plugins.release_plan(PLUGIN, CATALOG, 'registry.example/plugins', '2.5.3')
        backend = next(item for item in plan['components'] if item['component'] == 'n9e')
        self.assertEqual(backend['directory'], PLUGIN + '/n9e')
        self.assertEqual(backend.get('context'), PLUGIN)
        matrix = changed_plugins.build_matrix([PLUGIN + '/web/src/utils/request.ts'], CATALOG)
        self.assertEqual(matrix['backend'][0].get('context'), PLUGIN)
        self.assertEqual(matrix['backend'][0]['directory'], PLUGIN + '/n9e')
        for plugin, entry in CATALOG.items():
            if plugin != PLUGIN:
                self.assertTrue(all('context' not in item for item in changed_plugins.backend_entries(plugin, entry)))

    def test_context_cannot_escape_plugin_or_exclude_go_source(self):
        for context in ('../other', '/tmp/private', '.', '', PLUGIN + '/../other', 'other-plugin', PLUGIN + '/web'):
            with self.subTest(context=context):
                entry = copy.deepcopy(CATALOG[PLUGIN])
                entry['backends'][0]['context'] = context
                with self.assertRaises(ValueError):
                    changed_plugins.backend_entries(PLUGIN, entry)

    def test_image_jobs_use_context_without_moving_go_validation_directory(self):
        release = (ROOT / '.github/workflows/plugin-release.yml').read_text()
        pr = (ROOT / '.github/workflows/plugin-pr-check.yml').read_text()
        self.assertIn('context: ${{ matrix.context || matrix.directory }}', release)
        self.assertIn('context: ${{ matrix.target.context || matrix.target.directory }}', pr)
        self.assertIn('go-version-file: ${{ matrix.directory }}/go.mod', release)
        self.assertIn('file: ${{ matrix.directory }}/${{ matrix.dockerfile }}', release)

    def test_production_recipe_has_native_locked_web_generation_and_artifact_gate(self):
        recipe = (ROOT / PLUGIN / 'n9e/Dockerfile').read_text()
        self.assertRegex(recipe, r'FROM --platform=\$BUILDPLATFORM node:22\.[0-9]+\.[0-9]+-alpine AS web')
        self.assertIn('COPY web/package.json web/package-lock.json', recipe)
        self.assertIn('npm ci', recipe)
        self.assertIn('npm run build', recipe)
        self.assertIn('github.com/rakyll/statik@v0.1.7', recipe)
        self.assertIn('rm -rf front/statik', recipe)
        self.assertIn('go run ./cmd/verify-web-assets', recipe)
        self.assertLess(recipe.index('go run ./cmd/verify-web-assets'), recipe.index('GOARCH=${TARGETARCH} go build'))
        self.assertIn('CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH}', recipe)
        self.assertIn('FROM python:3-slim', recipe)
        self.assertIn('CMD ["sh", "-c", "/app/n9e"]', recipe)
        ignored = (ROOT / PLUGIN / '.dockerignore').read_text().splitlines()
        self.assertIn('n9e/front/statik', ignored)
        self.assertIn('web/pub', ignored)
        self.assertIn('web/node_modules', ignored)


if __name__ == '__main__':
    unittest.main()
