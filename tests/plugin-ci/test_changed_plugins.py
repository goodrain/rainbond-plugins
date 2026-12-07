import json
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "plugin-ci"))

import changed_plugins  # noqa: E402

with open(os.path.join(ROOT, "build", "plugin-catalog.json"), encoding="utf-8") as fh:
    CATALOG = json.load(fh)["plugins"]

# A multi-component plugin shaped like the pipeline plugin (api, operator, and an
# executor image the operator starts as jobs), so the format is tested on its own.
MULTI = {
    "rainbond-multi": {
        "frontend": {"enabled": True, "type": "spa", "directory": "rainbond-multi/studio",
                     "package_manager": "npm", "node_version": "22"},
        "backends": [
            {"component": "api", "directory": "rainbond-multi/api", "image_name": "multi-api",
             "smoke_command": "test -x /app/api"},
            {"component": "operator", "directory": "rainbond-multi/operator", "image_name": "multi-operator",
             "smoke_command": "/manager -h"},
            {"component": "executor", "directory": "rainbond-multi/executor", "image_name": "multi-executor",
             "env": {"component": "operator", "name": "EXECUTOR_IMAGE"}},
        ],
        "release": {"enabled": True},
    }
}

RUNTIMES = {
    "rainbond-runtime": {
        "release": {"enabled": True},
        "backend": {"enabled": True, "directory": "runtime/backend", "image_name": "runtime-backend"},
        "runtime_images": [
            {"component": "scanner", "directory": "runtime/scanner", "image_name": "runtime-scanner",
             "smoke_command": "sonar-scanner --version", "env": {"component": "backend", "name": "SCANNER_IMAGE"}},
            {"component": "wrapper", "directory": "runtime/wrapper", "image_name": "runtime-wrapper",
             "version": "0.71.1-r1", "smoke_command": "trivy --version", "deploy": False},
        ],
    }
}


class BuildMatrixTest(unittest.TestCase):
    def test_bundled_runtime_is_checked_as_go_but_released_once(self):
        from copy import deepcopy
        catalog = deepcopy(CATALOG)
        entry = catalog['rainbond-enterprise-base']
        entry['frontend']['runtime_directory'] = 'rainbond-enterprise-base/backend'
        entry['release'] = {'enabled': True}
        matrix = changed_plugins.build_matrix(['rainbond-enterprise-base/ui/src/moudle.js'], catalog)
        self.assertEqual(len(matrix['backend']), 1)
        self.assertEqual(matrix['backend'][0]['directory'], 'rainbond-enterprise-base/backend')
        plan = changed_plugins.release_plan('rainbond-enterprise-base', catalog, 'registry.example.com/plugins', '1.0.0')
        self.assertEqual([c['component'] for c in plan['components']], ['frontend'])
        self.assertEqual(plan['components'][0]['runtime_directory'], 'rainbond-enterprise-base/backend')

    def test_bundled_runtime_rejects_cross_plugin_and_duplicate_backends(self):
        from copy import deepcopy
        for runtime, backend in [('other-plugin/backend', None),
                                 ('rainbond-enterprise-base/../backend', None),
                                 ('rainbond-enterprise-base/backend', {'enabled': True})]:
            entry = deepcopy(CATALOG['rainbond-enterprise-base'])
            entry['frontend']['runtime_directory'] = runtime
            if backend:
                entry['backend'] = backend
            with self.subTest(runtime=runtime, backend=backend), self.assertRaises(ValueError):
                changed_plugins.backend_entries('rainbond-enterprise-base', entry)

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
            for backend in changed_plugins.backend_entries(key, entry):
                with self.subTest(plugin=key, component=backend["component"]):
                    directory = os.path.join(ROOT, backend["directory"])
                    self.assertTrue(os.path.isfile(os.path.join(directory, "go.mod")))
                    self.assertTrue(os.path.isfile(os.path.join(directory, backend.get("dockerfile", "Dockerfile"))))
                    self.assertRegex(backend["image_name"], r"^[a-z0-9][a-z0-9-]*$")
                    self.assertRegex(backend["component"], r"^[a-z][a-z0-9-]*$")

    def test_backend_component_names_are_unique_and_env_targets_exist(self):
        for key, entry in CATALOG.items():
            names = [be["component"] for be in changed_plugins.backend_entries(key, entry)]
            self.assertEqual(len(names), len(set(names)), key)
            if (entry.get('frontend') or {}).get('runtime_directory'):
                self.assertEqual(names, ['frontend'], key)
            else:
                self.assertNotIn("frontend", names, key)
            for be in changed_plugins.backend_entries(key, entry):
                if be.get("env"):
                    self.assertIn(be["env"]["component"], names, key)
                    self.assertFalse(be["env"]["component"] == be["component"], key)

    def test_release_requires_at_least_one_component(self):
        for key, entry in CATALOG.items():
            if (entry.get("release") or {}).get("enabled"):
                self.assertTrue(changed_plugins.backend_entries(key, entry)
                                or (entry.get("frontend") or {}).get("enabled"), key)

    def test_multi_backend_plugin_selects_every_backend(self):
        files = ["rainbond-multi/operator/cmd/main.go"]
        with mock.patch.object(changed_plugins.os.path, "exists", return_value=True):
            result = changed_plugins.build_matrix(files, MULTI)
        self.assertEqual(result["plugins"], ["rainbond-multi"])
        self.assertEqual([b["component"] for b in result["backend"]], ["api", "operator", "executor"])
        self.assertEqual([b["cache_key"] for b in result["backend"]],
                         ["rainbond-multi-api", "rainbond-multi-operator", "rainbond-multi-executor"])
        operator = result["backend"][1]
        self.assertEqual(operator["go_files"], files)
        self.assertEqual(result["backend"][0]["go_files"], [])
        self.assertEqual(result["backend"][2]["env"], {"component": "operator", "name": "EXECUTOR_IMAGE"})

    def test_single_backend_keeps_its_cache_scope(self):
        result = changed_plugins.build_matrix([], CATALOG, extra_plugins={"rainbond-gpu"})
        self.assertEqual(result["backend"][0]["component"], "backend")
        self.assertEqual(result["backend"][0]["cache_key"], "rainbond-gpu")


class ReleasePlanTest(unittest.TestCase):
    REGISTRY = "registry.example/rbd-plugins"

    def plan(self, plugin, version="1.2.3", catalog=CATALOG):
        return changed_plugins.release_plan(plugin, catalog, self.REGISTRY, version)

    def test_standard_plugin(self):
        plan = self.plan("rainbond-observability")
        self.assertEqual([(c["component"], c["kind"], c["image"]) for c in plan["components"]], [
            ("backend", "backend", "registry.example/rbd-plugins/rainbond-observability-backend:1.2.3"),
            ("frontend", "frontend", "registry.example/rbd-plugins/rainbond-observability:1.2.3"),
        ])

    def test_frontend_only_plugins(self):
        for plugin, entry_path in (("rainbond-enterprise-logs", "/static/main.js"),):
            with self.subTest(plugin=plugin):
                components = self.plan(plugin)["components"]
                self.assertEqual([c["component"] for c in components], ["frontend"])
                self.assertEqual(components[0]["image"], f"{self.REGISTRY}/{plugin}:1.2.3")
                self.assertEqual(components[0]["entry_path"], entry_path)

    def test_sourcescan_has_backend_scanner_and_frontend(self):
        components = self.plan("rainbond-sourcescan")["components"]
        self.assertEqual([c["component"] for c in components], ["backend", "scanner", "frontend"])
        self.assertEqual(components[0]["directory"], "rainbond-sourcescan")
        self.assertEqual(components[0]["image"], f"{self.REGISTRY}/rainbond-sourcescan-backend:1.2.3")
        self.assertEqual(components[1]["env"], {"component": "backend", "name": "SCANNER_IMAGE"})

    def test_security_runtime_version_is_independent_and_not_deployed_as_a_service(self):
        components = self.plan("rainbond-security-center")["components"]
        self.assertEqual([c["component"] for c in components], ["backend", "trivy-wrapper", "frontend"])
        self.assertEqual(components[1]["image"], f"{self.REGISTRY}/rainbond-security-center-trivy:0.71.1-r1")
        self.assertFalse(components[1]["deploy"])
        self.assertEqual(components[1]["smoke_command"], "trivy --version")

    def test_gpu_tls_bootstrap_is_fixed_version_build_only_without_an_extra_go_backend(self):
        components = self.plan("rainbond-gpu", version="2.0.2")["components"]
        self.assertEqual([c["component"] for c in components], ["backend", "webhook-bootstrap", "frontend"])
        runtime = components[1]
        self.assertEqual(runtime["kind"], "runtime")
        self.assertEqual(runtime["directory"], "rainbond-gpu/runtime/webhook-bootstrap")
        self.assertEqual(runtime["dockerfile"], "Dockerfile")
        self.assertEqual(runtime["fixed_version"], "1.0.1")
        self.assertEqual(runtime["image"], f"{self.REGISTRY}/rainbond-gpu-webhook-bootstrap:1.0.1")
        self.assertEqual(runtime["smoke_command"], "/usr/local/bin/bootstrap --self-check")
        self.assertFalse(runtime["deploy"])
        self.assertIsNone(runtime["env"])
        self.assertEqual(self.plan("rainbond-gpu", version="9.0.0")["components"][1]["image"], runtime["image"])
        matrix = changed_plugins.build_matrix(["rainbond-gpu/runtime/webhook-bootstrap/bootstrap"], CATALOG)
        self.assertEqual([c["component"] for c in matrix["runtime"]], ["webhook-bootstrap"])
        self.assertEqual(len(matrix["backend"]), 1)
        self.assertEqual(len(matrix["frontend"]), 1)
        self.assertNotIn("go_files", matrix["runtime"][0])

    def test_vm_builds_and_maps_its_standalone_virtvnc_runtime(self):
        components = self.plan("rainbond-vm", version="1.0.4")["components"]
        self.assertEqual([c["component"] for c in components], ["backend", "virtvnc", "frontend"])
        runtime = components[1]
        self.assertEqual(runtime["kind"], "runtime")
        self.assertEqual(runtime["directory"], "rainbond-vm/runtime/virtvnc")
        self.assertEqual(runtime["image"], f"{self.REGISTRY}/rainbond-vm-virtvnc:1.0.4")
        self.assertEqual(runtime["smoke_command"], "kubectl version --client=true --short=true")
        self.assertTrue(runtime["deploy"])
        self.assertIsNone(runtime["env"])
        self.assertEqual(runtime["fixed_version"], "")
        matrix = changed_plugins.build_matrix(["rainbond-vm/runtime/virtvnc/Dockerfile"], CATALOG)
        self.assertEqual([c["component"] for c in matrix["runtime"]], ["virtvnc"])
        self.assertEqual(len(matrix["backend"]), 1)
        self.assertEqual(len(matrix["frontend"]), 1)
        self.assertNotIn("go_files", matrix["runtime"][0])

    def test_standalone_runtime_deployment_is_explicit(self):
        from copy import deepcopy
        catalog = deepcopy(RUNTIMES)
        catalog["rainbond-runtime"]["runtime_images"][0].update({"env": None, "deploy": True})
        runtime = self.plan("rainbond-runtime", catalog=catalog)["components"][1]
        self.assertTrue(runtime["deploy"])
        self.assertIsNone(runtime["env"])

    def test_runtime_images_have_docker_checks_without_extra_go_backends(self):
        matrix = changed_plugins.build_matrix([], RUNTIMES, extra_plugins=RUNTIMES)
        self.assertEqual([c["component"] for c in matrix["backend"]], ["backend"])
        self.assertEqual([c["component"] for c in matrix["runtime"]], ["scanner", "wrapper"])
        self.assertTrue(all("go_files" not in component for component in matrix["runtime"]))
        components = self.plan("rainbond-runtime", catalog=RUNTIMES)["components"]
        self.assertEqual([c["kind"] for c in components], ["backend", "runtime", "runtime"])
        self.assertEqual(components[1]["image"], f"{self.REGISTRY}/runtime-scanner:1.2.3")
        self.assertEqual(components[1]["env"], {"component": "backend", "name": "SCANNER_IMAGE"})
        self.assertEqual(components[2]["image"], f"{self.REGISTRY}/runtime-wrapper:0.71.1-r1")
        self.assertEqual(components[2]["fixed_version"], "0.71.1-r1")
        self.assertFalse(components[2]["deploy"])
        self.assertEqual(self.plan("rainbond-runtime", version="9.0.0", catalog=RUNTIMES)["components"][2]["image"],
                         components[2]["image"])

    def test_runtime_images_need_an_environment_target_or_explicit_build_only_mode(self):
        from copy import deepcopy
        for updates in ({"env": None}, {"deploy": False}, {"env": {"component": "missing", "name": "SCANNER_IMAGE"}},
                        {"env": None, "deploy": None}, {"env": None, "deploy": "true"}, {"env": None, "deploy": 1}):
            catalog = deepcopy(RUNTIMES)
            catalog["rainbond-runtime"]["runtime_images"][0].update(updates)
            with self.subTest(updates=updates), self.assertRaises(ValueError):
                self.plan("rainbond-runtime", catalog=catalog)

    def test_multi_component_plugin(self):
        components = self.plan("rainbond-multi", catalog=MULTI)["components"]
        self.assertEqual([c["component"] for c in components], ["api", "operator", "executor", "frontend"])
        self.assertEqual(components[2]["image"], f"{self.REGISTRY}/multi-executor:1.2.3")
        self.assertEqual(components[3]["image"], f"{self.REGISTRY}/rainbond-multi:1.2.3")
        self.assertEqual(components[3]["entry_path"], "/")
        self.assertEqual(components[2]["env"], {"component": "operator", "name": "EXECUTOR_IMAGE"})
        self.assertIsNone(components[0]["env"])

    def test_refuses_plugins_that_are_not_release_enabled(self):
        for plugin in ("rainbond-hub",
                       "rainbond-unknown"):
            with self.subTest(plugin=plugin):
                with self.assertRaises(ValueError):
                    self.plan(plugin)

    def test_alarm_builds_n9e_and_plugin_frontend(self):
        components = self.plan("rainbond-enterprise-alarm")["components"]
        self.assertEqual([c["component"] for c in components], ["n9e", "frontend"])
        self.assertEqual(components[0]["directory"], "rainbond-enterprise-alarm/n9e")
        self.assertEqual(components[1]["directory"], "rainbond-enterprise-alarm/plugin")
        self.assertEqual(components[1]["type"], "plugin-js")

    def test_cli_prints_plan_and_fails_for_unknown_plugin(self):
        import contextlib, io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(changed_plugins.main(["--release-plan", "rainbond-enterprise-logs", "--version", "3.3.0"]), 0)
        self.assertEqual(json.loads(out.getvalue())["components"][0]["component"], "frontend")
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(changed_plugins.main(["--release-plan", "rainbond-unknown", "--version", "1.0.0"]), 1)

    def test_backend_only_plugin_has_no_frontend_image(self):
        components = self.plan("rainbond-kb")["components"]
        self.assertEqual([c["component"] for c in components], ["backend"])
        self.assertEqual(components[0]["dockerfile"], "deploy/docker/Dockerfile")

    def test_pipeline_executor_image_is_passed_to_operator(self):
        components = self.plan("rainbond-enterprise-pipeline")["components"]
        self.assertEqual([c["component"] for c in components],
                         ["api", "operator", "executor", "frontend"])
        self.assertEqual(components[2]["env"],
                         {"component": "operator", "name": "EXECUTOR_IMAGE"})
        self.assertEqual(components[3]["type"], "plugin-js")
        self.assertEqual(components[3]["entry_path"], "/static/main.js")

    def test_refuses_release_with_no_components(self):
        catalog = {"rainbond-empty": {"release": {"enabled": True}}}
        with self.assertRaisesRegex(ValueError, "no buildable components"):
            self.plan("rainbond-empty", catalog=catalog)


if __name__ == "__main__":
    unittest.main()
