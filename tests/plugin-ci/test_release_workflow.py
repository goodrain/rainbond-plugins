import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/plugin-release.yml"
IMAGE = "registry.example/plugins/api:3.0.1"
SHA = "a" * 40


def workflow_step(name):
    """Read one named step without adding a YAML dependency to the CI tests."""
    match = re.search(
        rf"^      - name: {re.escape(name)}\n(.*?)(?=^      - |^  [a-z][a-z_-]*:|\Z)",
        WORKFLOW.read_text(), re.M | re.S,
    )
    if not match:
        raise AssertionError(f"workflow step not found: {name}")
    return match.group(1)


def workflow_script(name):
    step = workflow_step(name)
    marker = "        run: |\n"
    if marker not in step:
        raise AssertionError(f"workflow step has no shell script: {name}")
    return textwrap.dedent(step.split(marker, 1)[1])


def manifest(*architectures):
    return {"manifests": [{"platform": {"os": "linux", "architecture": arch}}
                          for arch in architectures]}


class ReleaseDependenciesTest(unittest.TestCase):
    def job(self, workflow, name):
        match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [a-z][a-z_-]*:|\Z)",
                          workflow, re.M | re.S)
        self.assertIsNotNone(match, f"workflow job not found: {name}")
        return match.group(1)

    def test_yaml_parser_requirement_is_version_and_wheel_hash_locked(self):
        requirements = (ROOT / "scripts/plugin-ci/requirements.txt").read_text()
        self.assertRegex(requirements, r"(?m)^PyYAML==6\.0\.3 \\$")
        self.assertIn("--only-binary=:all:", requirements)
        hashes = re.findall(r"--hash=sha256:([0-9a-f]{64})", requirements)
        self.assertTrue(hashes, "the parser must have verified distribution hashes")
        self.assertEqual(len(hashes), len(set(hashes)))
        dependencies = re.findall(r"(?m)^([A-Za-z][A-Za-z0-9_-]*)==", requirements)
        self.assertEqual(dependencies, ["PyYAML"])

    def test_staging_and_publish_install_locked_parser_before_writes(self):
        workflow = WORKFLOW.read_text()
        install = ("python3 -m pip install --disable-pip-version-check --require-hashes "
                   "-r scripts/plugin-ci/requirements.txt")
        for job, write_step in (("staging", "Deploy to staging Rainbond and snapshot"),
                                ("publish", "Publish snapshot to the app market")):
            with self.subTest(job=job):
                block = self.job(workflow, job)
                self.assertIn(install, block)
                self.assertLess(block.index("actions/setup-python@v5"), block.index(install))
                self.assertIn('python-version: "3.12"', block)
                self.assertLess(block.index(install), block.index(write_step))
        for job in ("resolve", "audit"):
            self.assertNotIn("pip install", self.job(workflow, job))

    def test_pr_infra_tests_use_the_same_locked_parser(self):
        workflow = (ROOT / ".github/workflows/plugin-pr-check.yml").read_text()
        block = self.job(workflow, "infra")
        install = ("python3 -m pip install --disable-pip-version-check --require-hashes "
                   "-r scripts/plugin-ci/requirements.txt")
        self.assertIn(install, block)
        self.assertLess(block.index("actions/setup-python@v5"), block.index(install))
        self.assertIn('python-version: "3.12"', block)
        self.assertLess(block.index(install), block.index("python3 -m unittest discover"))


class PublicationGateTest(unittest.TestCase):
    def test_build_runs_image_gates_but_skips_staging_and_publication(self):
        workflow = WORKFLOW.read_text()
        self.assertIn("          - build\n", workflow)
        staging = re.search(r"^  staging:\n.*?^    if: (.*?)\n", workflow, re.M | re.S).group(1)
        for action, result, expected in (("build", "success", False), ("release", "success", True),
                                         ("staging", "success", True), ("", "success", True),
                                         ("release", "failure", False)):
            with self.subTest(action=action, images=result):
                expression = staging.removeprefix("${{").removesuffix("}}")
                expression = expression.replace("github.event.inputs.action", repr(action))
                expression = expression.replace("needs.images.result", repr(result))
                expression = expression.replace("!cancelled()", "True").replace("&&", "and").replace("||", "or")
                self.assertEqual(eval(expression.strip(), {"__builtins__": {}}), expected)
        for job in ("verify", "images"):
            block = workflow.split(f"  {job}:\n", 1)[1].split("  staging:\n", 1)[0]
            self.assertIn("github.event.inputs.action != 'publish'", block)
            self.assertNotIn("github.event.inputs.action != 'build'", block)

    def test_same_image_builds_are_serialized_across_release_versions(self):
        images = WORKFLOW.read_text().split("  images:\n", 1)[1].split("  staging:\n", 1)[0]
        self.assertRegex(images, r"concurrency:\n      group: plugin-image-\$\{\{ matrix.image \}\}\n      cancel-in-progress: false")

    def test_audit_does_not_enter_tag_build_or_publication_resolution(self):
        workflow = WORKFLOW.read_text()
        self.assertRegex(workflow, r"resolve:\n    if: github.event.inputs.action != 'audit'")
        audit = workflow.split("  audit:\n", 1)[1].split("  resolve:\n", 1)[0]
        self.assertIn("if: github.event.inputs.action == 'audit'", audit)
        self.assertIn("audit_targets.py", audit)
        self.assertIn("--output plugin-audit.json", audit)
        self.assertIn("actions/upload-artifact@v4", audit)
        self.assertNotIn("contents: write", audit)
        self.assertNotIn("git tag", audit)
        self.assertNotIn("build-push-action", audit)
        denied = subprocess.run(["bash", "-c", workflow_script("Validate audit environment")],
                                env={**os.environ, "GITHUB_REF": "refs/heads/topic"},
                                capture_output=True, text=True)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn("run audit from main", denied.stdout)

    def test_business_validation_can_hold_publication_without_changing_default_releases(self):
        condition = re.search(r"^  publish:.*?    if: >-\n(.*?)    runs-on:", WORKFLOW.read_text(), re.M | re.S).group(1)
        cases = [
            ("workflow_dispatch", "release", "false", "success", False),
            ("workflow_dispatch", "release", "true", "success", True),
            ("workflow_dispatch", "release", "", "success", True),
            ("push", "", "", "success", True),
            ("workflow_dispatch", "publish", "false", "skipped", True),
            ("workflow_dispatch", "staging", "true", "success", False),
            ("workflow_dispatch", "build", "true", "success", False),
            ("workflow_dispatch", "build", "true", "skipped", False),
            ("workflow_dispatch", "release", "true", "failure", False),
        ]
        for event, action, auto_publish, staging, expected in cases:
            with self.subTest(event=event, action=action, auto_publish=auto_publish, staging=staging):
                expression = condition
                for key, value in {
                    "github.event_name": event,
                    "github.event.inputs.action": action,
                    "github.event.inputs.auto_publish": auto_publish,
                    "needs.resolve.result": "success",
                    "needs.staging.result": staging,
                }.items():
                    expression = expression.replace(key, repr(value))
                expression = " ".join(expression.replace("!cancelled()", "True").replace("&&", "and").replace("||", "or").split())
                self.assertEqual(eval(expression, {"__builtins__": {}}), expected)


@unittest.skipUnless(all(shutil.which(cmd) for cmd in ("bash", "git", "jq")),
                     "bash, git and jq are required")
class LegacyTagPlanningTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="plugin-legacy-release-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.repo = self.root / "repository"
        self.repo.mkdir()
        self.runner = self.root / "runner"
        self.runner.mkdir()
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Release Test")
        self.git("config", "user.email", "release@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.git("config", "core.hooksPath", "/dev/null")
        self.plugin = "rainbond-legacy"
        self.tag = self.plugin + "/v1.0.0"
        self.catalog = {
            "schema_version": 1,
            "registry": "registry.example/legacy",
            "plugins": {self.plugin: {
                "release": {"enabled": True},
                "backend": {"enabled": True, "directory": "legacy/backend",
                            "image_name": "legacy-backend", "smoke_command": "/plugin -h"},
                "frontend": {"enabled": True, "type": "plugin-js", "directory": "legacy/ui",
                             "package_manager": "yarn", "node_version": "22"},
            }},
        }
        (self.repo / "build").mkdir()
        self.catalog_path = self.repo / "build/plugin-catalog.json"
        self.catalog_path.write_text(json.dumps(self.catalog))
        scripts = self.repo / "scripts/plugin-ci"
        scripts.mkdir(parents=True)
        self.planner = scripts / "changed_plugins.py"
        # Reproduce the parser in standard plugin tags made before multi-component
        # releases. Running this tagged tool with --release-plan must fail.
        self.planner.write_text("import argparse\np = argparse.ArgumentParser()\n"
                                "p.add_argument('--all', action='store_true')\np.parse_args()\n")
        (scripts / "rainbond_release.py").write_text("raise SystemExit('tagged release tool executed')\n")
        self.commit("test: tagged plugin source")
        self.source_sha = self.git("rev-parse", "HEAD").strip()
        self.git("tag", self.tag)
        self.planner.write_text((ROOT / "scripts/plugin-ci/changed_plugins.py").read_text())
        (scripts / "rainbond_release.py").write_text(
            "import json, os, pathlib, sys\n"
            "with (pathlib.Path(os.environ['RUNNER_TEMP']) / 'release-tool-calls.jsonl').open('a') as f:\n"
            "    f.write(json.dumps(sys.argv[1:]) + '\\n')\n"
            "if os.environ.get('FAIL_RELEASE_STEP') == sys.argv[1]:\n"
            "    raise SystemExit('preflight rejected')\n"
            "print('current target validated')\n")
        current = json.loads(json.dumps(self.catalog))
        current["registry"] = "registry.example/current"
        current["plugins"][self.plugin]["release"]["enabled"] = False
        current["plugins"][self.plugin]["backend"]["directory"] = "current/backend"
        self.catalog_path.write_text(json.dumps(current))
        self.commit("test: current release tooling")
        self.tooling_sha = self.git("rev-parse", "HEAD").strip()
        self.git("remote", "add", "origin", str(self.repo))
        self.git("fetch", "-q", "origin", "main")
        self.environment = {
            **os.environ, "PLUGIN": self.plugin, "TAG": self.tag, "BUMP": "patch",
            "GITHUB_REF": "refs/heads/main", "RELEASE_ARCHITECTURE": "arm64",
            "RUNNER_TEMP": str(self.runner),
            "GITHUB_ENV": str(self.runner / "environment"),
            "GITHUB_OUTPUT": str(self.runner / "outputs"),
            "GITHUB_STEP_SUMMARY": str(self.runner / "summary"),
        }

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.repo, check=True,
                              capture_output=True, text=True).stdout

    def commit(self, message):
        self.git("add", ".")
        self.git("commit", "-qm", message)

    def run_step(self, name, action):
        return subprocess.run(["bash", "-c", workflow_script(name)], cwd=self.repo,
                              env={**self.environment, "ACTION": action},
                              capture_output=True, text=True)

    def test_existing_tag_actions_use_current_tooling_with_the_tagged_catalog(self):
        for action in ("build", "staging", "publish"):
            with self.subTest(action=action):
                self.git("checkout", "-q", "main")
                Path(self.environment["GITHUB_OUTPUT"]).write_text("")
                picked = self.run_step("Pick or create the tag", action)
                self.assertEqual(picked.returncode, 0, picked.stdout + picked.stderr)
                resolved = self.run_step("Resolve release", action)
                self.assertEqual(resolved.returncode, 0, resolved.stdout + resolved.stderr)
                outputs = dict(line.split("=", 1) for line in
                               Path(self.environment["GITHUB_OUTPUT"]).read_text().splitlines())
                self.assertEqual(outputs["sha"], self.source_sha)
                self.assertEqual(outputs["architecture"], "arm64")
                components = json.loads(outputs["components"])
                self.assertEqual([item["component"] for item in components], ["backend", "frontend"])
                self.assertEqual(components[0]["directory"], "legacy/backend")
                self.assertEqual(components[0]["image"], "registry.example/legacy/legacy-backend:1.0.0")
                self.assertEqual(components[1]["directory"], "legacy/ui")
                self.assertEqual(components[1]["entry_path"], "/static/main.js")
                self.assertEqual(self.git("rev-parse", "HEAD").strip(), self.tooling_sha)
                self.assertEqual(self.git("rev-parse", self.tag).strip(), self.source_sha)

    def test_build_creates_a_new_tag_on_main_after_both_read_only_preflights(self):
        self.environment["TAG"] = self.plugin + "/v1.0.1"
        result = self.run_step("Pick or create the tag", "build")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.git("rev-parse", self.environment["TAG"]).strip(), self.tooling_sha)
        calls = [json.loads(line) for line in (self.runner / "release-tool-calls.jsonl").read_text().splitlines()]
        self.assertEqual(calls, [["validate-target", "--plugin", self.plugin],
                                 ["check-version", "--plugin", self.plugin, "--version", "1.0.1"]])

    def test_build_without_an_explicit_tag_bumps_instead_of_retagging_the_latest(self):
        self.environment["TAG"] = ""
        result = self.run_step("Pick or create the tag", "build")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.git("rev-parse", self.plugin + "/v1.0.1").strip(), self.tooling_sha)
        self.assertEqual(self.git("rev-parse", self.tag).strip(), self.source_sha)

    def test_new_build_tag_is_never_created_after_failed_preflight_or_from_another_branch(self):
        tag = self.plugin + "/v1.0.1"
        self.environment["TAG"] = tag
        for step in ("validate-target", "check-version", "off-main"):
            with self.subTest(step=step):
                self.environment["FAIL_RELEASE_STEP"] = step
                self.environment["GITHUB_REF"] = "refs/heads/topic" if step == "off-main" else "refs/heads/main"
                result = self.run_step("Pick or create the tag", "build")
                self.assertNotEqual(result.returncode, 0)
                exists = subprocess.run(["git", "rev-parse", "--verify", "refs/tags/" + tag], cwd=self.repo,
                                        capture_output=True)
                self.assertNotEqual(exists.returncode, 0)

    def test_build_of_an_existing_tag_never_retags_or_checks_a_new_market_version(self):
        self.environment["FAIL_RELEASE_STEP"] = "check-version"
        result = self.run_step("Pick or create the tag", "build")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.git("rev-parse", self.tag).strip(), self.source_sha)
        self.assertEqual(self.git("tag", "--list").splitlines(), [self.tag])
        calls = [json.loads(line) for line in (self.runner / "release-tool-calls.jsonl").read_text().splitlines()]
        self.assertEqual(calls, [["validate-target", "--plugin", self.plugin]])


FAKE_DOCKER = r'''
import json
import os
from pathlib import Path
import re
import sys

args = sys.argv[1:]
with open(Path(os.environ["RUNNER_TEMP"]) / "docker-calls.jsonl", "a") as stream:
    stream.write(json.dumps(args) + "\n")
if args[:4] == ["buildx", "imagetools", "inspect", "--raw"]:
    state = os.environ.get("IMAGE_STATE", "exists")
    if state == "absent":
        print("ERROR: " + os.environ["IMAGE"] + ": not found", file=sys.stderr)
        sys.exit(1)
    if state != "exists":
        print(state, file=sys.stderr)
        sys.exit(1)
    print(os.environ["IMAGE_MANIFEST"])
elif args[:4] == ["buildx", "imagetools", "inspect", "--format"]:
    arch = re.search(r'linux/(amd64|arm64)', args[4]).group(1)
    if os.environ.get("CONFIG_ERROR") == arch:
        print("registry read failed", file=sys.stderr)
        sys.exit(1)
    revision = os.environ.get("REVISION_" + arch, os.environ["SHA"])
    config = {"os": "linux", "architecture": arch,
              "config": {"Labels": {"org.opencontainers.image.revision": revision,
                                     "org.opencontainers.image.version": os.environ.get("VERSION_" + arch, os.environ.get("FIXED_VERSION", "")),
                                     "io.rainbond.plugin.context": os.environ.get("CONTEXT_" + arch, os.environ.get("CONTEXT_DIGEST", ""))}}}
    print(json.dumps(config))
else:
    print("unexpected docker operation", file=sys.stderr)
    sys.exit(2)
'''


@unittest.skipUnless(shutil.which("bash") and shutil.which("jq"), "bash and jq are required")
class ReleasedImageReuseTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="plugin-release-workflow-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        fake_docker = self.root / "docker"
        fake_docker.write_text(f"#!{sys.executable}\n" + FAKE_DOCKER)
        fake_docker.chmod(0o755)
        self.output = self.root / "outputs"
        self.environment = {
            **os.environ,
            "PATH": str(self.root) + os.pathsep + os.environ["PATH"],
            "RUNNER_TEMP": str(self.root),
            "GITHUB_OUTPUT": str(self.output),
            "IMAGE": IMAGE,
            "SHA": SHA,
            "ACTION": "staging",
            "RUN_ATTEMPT": "1",
            "IMAGE_STATE": "exists",
            "IMAGE_MANIFEST": json.dumps(manifest("amd64", "arm64")),
        }

    def run_step(self, name, **environment):
        self.output.write_text("")
        return subprocess.run(["bash", "-c", workflow_script(name)],
                              env={**self.environment, **environment},
                              capture_output=True, text=True, cwd=ROOT)

    def verify(self, image_manifest=None, **environment):
        value = image_manifest if image_manifest is not None else manifest("amd64", "arm64")
        (self.root / "image-manifest.json").write_text(json.dumps(value))
        return self.run_step("Verify existing image revision", **environment)

    def test_staging_reuses_existing_images_and_checks_both_revisions(self):
        selected = self.run_step("Select new or existing image")
        self.assertEqual(selected.returncode, 0, selected.stderr)
        self.assertEqual(self.output.read_text(), "reuse=true\n")
        checked = self.verify()
        self.assertEqual(checked.returncode, 0, checked.stderr)
        calls = [json.loads(line) for line in (self.root / "docker-calls.jsonl").read_text().splitlines()]
        configs = [call for call in calls if "--format" in call]
        self.assertEqual(len(configs), 2)
        self.assertIn("linux/amd64", configs[0][4])
        self.assertIn("linux/arm64", configs[1][4])
        self.assertTrue(all(call[:3] == ["buildx", "imagetools", "inspect"] for call in calls))

    def test_build_reuses_existing_images_only_after_matching_the_tagged_revision(self):
        selected = self.run_step("Select new or existing image", ACTION="build")
        self.assertEqual(selected.returncode, 0, selected.stdout + selected.stderr)
        self.assertEqual(self.output.read_text(), "reuse=true\n")
        self.assertEqual(self.verify().returncode, 0)
        self.assertNotEqual(self.verify(REVISION_arm64="b" * 40).returncode, 0)

    def test_staging_skips_every_image_build_and_frontend_packaging_on_reuse(self):
        for name in ("Build and push backend image", "Build and push runtime image", "Build and package frontend", "Build and push frontend image"):
            with self.subTest(step=name):
                condition = re.search(r"^        if: (.*)$", workflow_step(name), re.M).group(1)
                self.assertIn("steps.image_state.outputs.reuse == 'false'", condition)

    def test_first_release_refuses_existing_images(self):
        result = self.run_step("Select new or existing image", ACTION="release")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("already exists", result.stdout)
        self.assertEqual(self.output.read_text(), "")

    def test_fixed_runtime_reuses_matching_context_across_unrelated_app_commits(self):
        runtime = {"KIND": "runtime", "FIXED_VERSION": "0.71.1-r1", "CONTEXT_DIGEST": "d" * 64}
        selected = self.run_step("Select new or existing image", ACTION="release", **runtime)
        self.assertEqual(selected.returncode, 0, selected.stdout + selected.stderr)
        self.assertEqual(self.output.read_text(), "reuse=true\n")
        checked = self.verify(REVISION_amd64="b" * 40, REVISION_arm64="b" * 40, **runtime)
        self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)

    def test_fixed_runtime_refuses_changed_context_version_or_missing_source_record(self):
        runtime = {"KIND": "runtime", "FIXED_VERSION": "0.71.1-r1", "CONTEXT_DIGEST": "d" * 64}
        for arch in ("amd64", "arm64"):
            for mismatch in ({"CONTEXT_" + arch: "e" * 64}, {"CONTEXT_" + arch: ""},
                             {"VERSION_" + arch: "0.71.1-r0"}, {"REVISION_" + arch: ""}):
                with self.subTest(architecture=arch, mismatch=mismatch):
                    self.assertNotEqual(self.verify(**runtime, **mismatch).returncode, 0)

    def test_runtime_context_digest_tracks_its_git_tree_and_dockerfile_not_the_app_commit(self):
        repo = self.root / "context-repository"
        repo.mkdir()

        def git(*args):
            return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True)

        git("init", "-q")
        git("config", "user.name", "Runtime Test")
        git("config", "user.email", "runtime@example.invalid")
        git("config", "commit.gpgsign", "false")
        git("config", "core.hooksPath", "/dev/null")
        context = repo / "runtime"
        context.mkdir()
        (context / "Dockerfile").write_text("FROM scratch\n")
        (context / "alternate.Dockerfile").write_text("FROM scratch\n")

        def commit():
            git("add", ".")
            git("commit", "-qm", "test: runtime build context")

        def fingerprint(dockerfile="Dockerfile"):
            self.output.write_text("")
            result = subprocess.run(["bash", "-c", workflow_script("Fingerprint runtime build context")],
                                    cwd=repo, env={**self.environment, "DIRECTORY": "runtime", "DOCKERFILE": dockerfile},
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return self.output.read_text().strip().removeprefix("digest=")

        commit()
        initial = fingerprint()
        self.assertRegex(initial, r"^[0-9a-f]{64}$")
        (repo / "application.go").write_text("package application\n")
        commit()
        self.assertEqual(fingerprint(), initial)
        self.assertNotEqual(fingerprint("alternate.Dockerfile"), initial)
        (context / "Dockerfile").write_text("FROM scratch\nENV TEST=value\n")
        commit()
        self.assertNotEqual(fingerprint(), initial)

    def test_runtime_build_and_smoke_gate_staging_and_pr_result(self):
        release = WORKFLOW.read_text()
        runtime_step = workflow_step("Build and push runtime image")
        self.assertIn("platforms: linux/amd64,linux/arm64", runtime_step)
        self.assertIn("org.opencontainers.image.revision=", runtime_step)
        self.assertIn("io.rainbond.plugin.context=", runtime_step)
        self.assertIn("needs: [resolve, images]", release)
        pr = (ROOT / ".github/workflows/plugin-pr-check.yml").read_text()
        self.assertIn("runtime-image:", pr)
        self.assertIn("fromJSON(needs.detect.outputs.runtime)", pr)
        self.assertIn("needs: [detect, infra, backend, backend-image, runtime-image, frontend]", pr)

    def test_release_retry_reuses_existing_images_after_checking_revision(self):
        result = self.run_step("Select new or existing image", ACTION="release", RUN_ATTEMPT="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output.read_text(), "reuse=true\n")
        self.assertEqual(self.verify().returncode, 0)

    def test_only_explicit_not_found_permits_building(self):
        for action in ("release", "build", "staging"):
            with self.subTest(action=action):
                result = self.run_step("Select new or existing image", ACTION=action, IMAGE_STATE="absent")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.output.read_text(), "reuse=false\n")

    def test_registry_errors_never_permit_building(self):
        for error in ("ERROR: unauthorized: authentication required", "ERROR: connection timed out",
                      "ERROR: registry host not found", "ERROR: unexpected HTTP status 503"):
            with self.subTest(error=error):
                result = self.run_step("Select new or existing image", IMAGE_STATE=error)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.output.read_text(), "")

    def test_either_architecture_with_wrong_revision_refuses_reuse(self):
        for arch in ("amd64", "arm64"):
            for revision in ("b" * 40, ""):
                with self.subTest(architecture=arch, revision=revision):
                    result = self.verify(**{"REVISION_" + arch: revision})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("does not match release commit", result.stdout)

    def test_incomplete_or_duplicate_architectures_refuse_reuse(self):
        for architectures in (("amd64",), ("arm64",), ("amd64", "amd64", "arm64")):
            with self.subTest(architectures=architectures):
                self.assertNotEqual(self.verify(manifest(*architectures)).returncode, 0)

    def test_invalid_manifest_or_config_read_failure_refuses_reuse(self):
        self.assertNotEqual(self.verify({"schemaVersion": 2}).returncode, 0)
        for arch in ("amd64", "arm64"):
            with self.subTest(architecture=arch):
                self.assertNotEqual(self.verify(CONFIG_ERROR=arch).returncode, 0)


if __name__ == "__main__":
    unittest.main()
