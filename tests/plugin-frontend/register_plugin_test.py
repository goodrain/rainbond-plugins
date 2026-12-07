#!/usr/bin/env python3
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT_DIR = Path(__file__).resolve().parents[2]
SCRIPT = ROOT_DIR / "scripts" / "register-plugin-frontend.py"


class RegisterPluginTest(unittest.TestCase):
    def test_updates_frontend_and_preserves_release_metadata(self):
        directory = self.create_frontend('rainbond-agent')
        data = json.loads(self.catalog.read_text())
        data['plugins']['rainbond-agent']['release'] = {'enabled': True}
        self.catalog.write_text(json.dumps(data))
        result = self.run_script('--plugin-id', 'rainbond-agent', '--display-name', 'Agent',
                                 '--distribution', 'opensource', '--directory', directory,
                                 '--type', 'plugin-js', '--update')
        self.assertEqual(result.returncode, 0, result.stderr)
        entry = json.loads(self.catalog.read_text())['plugins']['rainbond-agent']
        self.assertEqual(entry['frontend']['directory'], directory)
        self.assertEqual(entry['release'], {'enabled': True})

    def test_rejects_runtime_outside_repository_without_writing(self):
        directory = self.create_frontend()
        before = self.catalog.read_bytes(), self.workflow.read_bytes()
        result = self.run_script(*self.base_args(directory), '--runtime-directory', '../outside')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(before, (self.catalog.read_bytes(), self.workflow.read_bytes()))

    def test_rejects_bundling_existing_independent_backend_atomically(self):
        directory = self.create_frontend('rainbond-agent')
        data = json.loads(self.catalog.read_text())
        data['plugins']['rainbond-agent']['backend'] = {'enabled': True}
        self.catalog.write_text(json.dumps(data))
        before = self.catalog.read_bytes(), self.workflow.read_bytes()
        result = self.run_script('--plugin-id', 'rainbond-agent', '--display-name', 'Agent',
                                 '--distribution', 'enterprise', '--directory', directory,
                                 '--type', 'plugin-js', '--runtime-directory', 'rainbond-agent/backend', '--update')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('independent backends', result.stderr)
        self.assertEqual(before, (self.catalog.read_bytes(), self.workflow.read_bytes()))

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.repo = Path(self.temp_dir.name)
        self.catalog = self.repo / "build" / "plugin-catalog.json"
        self.workflow = self.repo / ".github" / "workflows" / "build-plugin-frontend.yml"
        self.catalog.parent.mkdir(parents=True)
        self.workflow.parent.mkdir(parents=True)

        self.catalog.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "registry": "registry.example.com/rbd-plugins",
                    "platforms": ["linux/amd64", "linux/arm64"],
                    "plugins": {
                        "rainbond-agent": {
                            "plugin_id": "rainbond-agent",
                            "display_name": "AI助手",
                            "distribution": "opensource",
                            "frontend": {
                                "enabled": True,
                                "type": "plugin-js",
                                "directory": "rainbond-agent/frontend",
                                "package_manager": "yarn",
                                "output_dir": "dist",
                                "node_version": "22",
                            },
                        },
                        "rainbond-kb": {
                            "plugin_id": "rainbond-kb",
                            "display_name": "KubeBlocks适配器",
                            "distribution": "opensource",
                            "frontend": {"enabled": False},
                        },
                    },
                },
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        self.workflow.write_text(
            """name: Build Plugin Frontend Image
on:
  workflow_dispatch:
    inputs:
      plugin:
        type: choice
        options:
          # BEGIN PLUGIN OPTIONS
          - rainbond-agent
          # END PLUGIN OPTIONS
      image_tag:
        type: string
""",
            encoding="utf-8",
        )

    def create_frontend(
        self,
        plugin_id: str = "rainbond-example",
        plugin_data_id: str | None = None,
        with_lock: bool = True,
    ) -> str:
        relative = f"plugins/{plugin_id}/frontend"
        frontend = self.repo / relative
        (frontend / "src").mkdir(parents=True)
        (frontend / "package.json").write_text(
            json.dumps({"name": plugin_id, "scripts": {"build": "webpack"}}) + "\n",
            encoding="utf-8",
        )
        (frontend / "src" / "pluginData.json").write_text(
            json.dumps({"id": plugin_data_id or plugin_id}) + "\n",
            encoding="utf-8",
        )
        if with_lock:
            (frontend / "yarn.lock").write_text("# fixture\n", encoding="utf-8")
        return relative

    def run_script(self, *extra: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--repo-root",
                str(self.repo),
                "--catalog",
                str(self.catalog),
                "--workflow",
                str(self.workflow),
                *extra,
            ],
            text=True,
            capture_output=True,
            check=False,
        )

    def base_args(self, directory: str) -> list[str]:
        return [
            "--plugin-id",
            "rainbond-example",
            "--display-name",
            "示例插件",
            "--distribution",
            "enterprise",
            "--directory",
            directory,
            "--type",
            "plugin-js",
        ]

    def test_registers_catalog_and_workflow_together(self) -> None:
        directory = self.create_frontend()
        result = self.run_script(*self.base_args(directory))
        self.assertEqual(result.returncode, 0, result.stderr)

        catalog = json.loads(self.catalog.read_text(encoding="utf-8"))
        entry = catalog["plugins"]["rainbond-example"]
        self.assertEqual(entry["display_name"], "示例插件")
        self.assertEqual(entry["distribution"], "enterprise")
        self.assertEqual(entry["frontend"]["directory"], directory)
        self.assertEqual(entry["frontend"]["package_manager"], "yarn")
        self.assertEqual(entry["frontend"]["node_version"], "22")

        workflow = self.workflow.read_text(encoding="utf-8")
        self.assertIn("          - rainbond-agent\n          - rainbond-example\n", workflow)
        self.assertEqual(workflow.count("rainbond-example"), 1)

    def test_duplicate_plugin_leaves_both_files_unchanged(self) -> None:
        catalog_before = self.catalog.read_bytes()
        workflow_before = self.workflow.read_bytes()
        result = self.run_script(
            "--plugin-id",
            "rainbond-agent",
            "--display-name",
            "重复",
            "--distribution",
            "opensource",
            "--no-frontend",
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("already exists", result.stderr)
        self.assertEqual(self.catalog.read_bytes(), catalog_before)
        self.assertEqual(self.workflow.read_bytes(), workflow_before)

    def test_plugin_data_mismatch_leaves_both_files_unchanged(self) -> None:
        directory = self.create_frontend(plugin_data_id="wrong-plugin")
        catalog_before = self.catalog.read_bytes()
        workflow_before = self.workflow.read_bytes()
        result = self.run_script(*self.base_args(directory))
        self.assertEqual(result.returncode, 1)
        self.assertIn("pluginData.json", result.stderr)
        self.assertEqual(self.catalog.read_bytes(), catalog_before)
        self.assertEqual(self.workflow.read_bytes(), workflow_before)

    def test_missing_lock_leaves_both_files_unchanged(self) -> None:
        directory = self.create_frontend(with_lock=False)
        catalog_before = self.catalog.read_bytes()
        workflow_before = self.workflow.read_bytes()
        result = self.run_script(*self.base_args(directory))
        self.assertEqual(result.returncode, 1)
        self.assertIn("lock file", result.stderr)
        self.assertEqual(self.catalog.read_bytes(), catalog_before)
        self.assertEqual(self.workflow.read_bytes(), workflow_before)

    def test_backend_only_plugin_does_not_enter_workflow_choices(self) -> None:
        result = self.run_script(
            "--plugin-id",
            "rainbond-backend-only",
            "--display-name",
            "后端插件",
            "--distribution",
            "opensource",
            "--no-frontend",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        catalog = json.loads(self.catalog.read_text(encoding="utf-8"))
        self.assertFalse(catalog["plugins"]["rainbond-backend-only"]["frontend"]["enabled"])
        self.assertNotIn("rainbond-backend-only", self.workflow.read_text(encoding="utf-8"))

    def test_spa_infers_npm_and_custom_output_directory(self) -> None:
        directory = "plugins/rainbond-spa/frontend"
        frontend = self.repo / directory
        frontend.mkdir(parents=True)
        (frontend / "package.json").write_text(
            json.dumps({"name": "rainbond-spa", "scripts": {"build": "vite build"}}) + "\n",
            encoding="utf-8",
        )
        (frontend / "package-lock.json").write_text("{}\n", encoding="utf-8")
        result = self.run_script(
            "--plugin-id",
            "rainbond-spa",
            "--display-name",
            "SPA 插件",
            "--distribution",
            "enterprise",
            "--directory",
            directory,
            "--type",
            "spa",
            "--output-dir",
            "pub",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        frontend_entry = json.loads(self.catalog.read_text(encoding="utf-8"))["plugins"][
            "rainbond-spa"
        ]["frontend"]
        self.assertEqual(frontend_entry["package_manager"], "npm")
        self.assertEqual(frontend_entry["output_dir"], "pub")

    def test_dry_run_changes_neither_configuration_file(self) -> None:
        directory = self.create_frontend()
        catalog_before = self.catalog.read_bytes()
        workflow_before = self.workflow.read_bytes()
        result = self.run_script(*self.base_args(directory), "--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["dry_run"])
        self.assertEqual(self.catalog.read_bytes(), catalog_before)
        self.assertEqual(self.workflow.read_bytes(), workflow_before)

    def test_configuration_paths_cannot_escape_repository(self) -> None:
        directory = self.create_frontend()
        outside_dir = tempfile.TemporaryDirectory()
        self.addCleanup(outside_dir.cleanup)
        outside_catalog = Path(outside_dir.name) / "catalog.json"
        result = subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--repo-root",
                str(self.repo),
                "--catalog",
                str(outside_catalog),
                "--workflow",
                str(self.workflow),
                *self.base_args(directory),
            ],
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("inside the repository", result.stderr)
        self.assertFalse(outside_catalog.exists())


if __name__ == "__main__":
    unittest.main()
