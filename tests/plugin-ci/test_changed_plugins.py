import json
import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "plugin-ci"))

import changed_plugins  # noqa: E402

with open(os.path.join(ROOT, "build", "plugin-catalog.json"), encoding="utf-8") as fh:
    CATALOG = json.load(fh)["plugins"]


class BuildMatrixTest(unittest.TestCase):
    def test_backend_and_frontend_changes_select_only_that_plugin(self):
        files = [
            "rainbond-observability/pkg/gateway/job.go",
            "rainbond-observability/ui/src/index.js",
        ]
        result = changed_plugins.build_matrix(files, CATALOG)
        self.assertEqual(result["plugins"], ["rainbond-observability"])
        self.assertFalse(result["infra"])
        self.assertEqual(len(result["backend"]), 1)
        backend = result["backend"][0]
        self.assertEqual(backend["directory"], "rainbond-observability")
        self.assertEqual(backend["go_files"], ["rainbond-observability/pkg/gateway/job.go"])
        self.assertEqual(result["frontend"][0]["directory"], "rainbond-observability/ui")
        self.assertEqual(result["frontend"][0]["lock_file"], "rainbond-observability/ui/yarn.lock")

    def test_deleted_go_files_are_not_format_checked(self):
        files = ["rainbond-observability/pkg/does_not_exist.go"]
        result = changed_plugins.build_matrix(files, CATALOG)
        self.assertEqual(result["backend"][0]["go_files"], [])

    def test_plugin_without_backend_entry_only_gets_frontend(self):
        result = changed_plugins.build_matrix(["rainbond-hub/ui/src/a.js"], CATALOG)
        self.assertEqual(result["plugins"], ["rainbond-hub"])
        self.assertEqual(result["backend"], [])
        self.assertEqual([f["plugin"] for f in result["frontend"]], ["rainbond-hub"])

    def test_gpu_release_selects_backend_and_frontend(self):
        result = changed_plugins.build_matrix([], CATALOG, extra_plugins={"rainbond-gpu"})
        self.assertEqual(result["plugins"], ["rainbond-gpu"])
        self.assertEqual(len(result["backend"]), 1)
        backend = result["backend"][0]
        self.assertEqual(backend["directory"], "rainbond-gpu/backend")
        self.assertEqual(backend["image_name"], "rainbond-gpu-backend")
        self.assertEqual(backend["smoke_command"], "/app/rainbond-gpu -h")
        self.assertEqual(result["frontend"][0]["directory"], "rainbond-gpu/frontend")
        self.assertTrue(CATALOG["rainbond-gpu"]["release"]["enabled"])

    def test_recovery_and_security_releases_select_backend_and_frontend(self):
        cases = [
            ("rainbond-recovery", "rainbond-recovery", "rainbond-recovery/ui",
             "/app/disaster-backup-plugin -h"),
            ("rainbond-security-center", "rainbond-security-center/backend",
             "rainbond-security-center/ui", "/bin/plugin -h"),
        ]
        for plugin, backend_dir, frontend_dir, smoke_command in cases:
            with self.subTest(plugin=plugin):
                result = changed_plugins.build_matrix([], CATALOG, extra_plugins={plugin})
                self.assertEqual(result["plugins"], [plugin])
                self.assertEqual(len(result["backend"]), 1)
                self.assertEqual(len(result["frontend"]), 1)
                backend = result["backend"][0]
                self.assertEqual(backend["directory"], backend_dir)
                self.assertEqual(backend["image_name"], f"{plugin}-backend")
                self.assertEqual(backend["smoke_command"], smoke_command)
                self.assertEqual(result["frontend"][0]["directory"], frontend_dir)
                self.assertTrue(CATALOG[plugin]["release"]["enabled"])

    def test_plugin_without_frontend(self):
        result = changed_plugins.build_matrix(["rainbond-kb/main.go"], CATALOG)
        self.assertEqual(result["plugins"], ["rainbond-kb"])
        self.assertEqual(result["frontend"], [])

    def test_infra_changes(self):
        result = changed_plugins.build_matrix([".github/workflows/x.yml", "README.md"], CATALOG)
        self.assertEqual(result["plugins"], [])
        self.assertTrue(result["infra"])
        result = changed_plugins.build_matrix(["README.md"], CATALOG)
        self.assertFalse(result["infra"])

    def test_catalog_entry_change_selects_plugin(self):
        result = changed_plugins.build_matrix(
            ["build/plugin-catalog.json"], CATALOG, extra_plugins={"rainbond-observability"}
        )
        self.assertEqual(result["plugins"], ["rainbond-observability"])
        self.assertTrue(result["infra"])

    def test_catalog_backend_directories_exist(self):
        for key, entry in CATALOG.items():
            backend = entry.get("backend") or {}
            if not backend.get("enabled"):
                continue
            directory = os.path.join(ROOT, backend["directory"])
            self.assertTrue(os.path.isfile(os.path.join(directory, "go.mod")), key)
            self.assertTrue(os.path.isfile(os.path.join(directory, backend.get("dockerfile", "Dockerfile"))), key)
            self.assertRegex(backend["image_name"], r"^[a-z0-9][a-z0-9-]*$", key)

    def test_release_requires_backend_and_frontend(self):
        for key, entry in CATALOG.items():
            if (entry.get("release") or {}).get("enabled"):
                self.assertTrue((entry.get("backend") or {}).get("enabled"), key)
                self.assertTrue((entry.get("frontend") or {}).get("enabled"), key)


if __name__ == "__main__":
    unittest.main()
