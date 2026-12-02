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


class PublicationGateTest(unittest.TestCase):
    def test_business_validation_can_hold_publication_without_changing_default_releases(self):
        condition = re.search(r"^  publish:.*?    if: >-\n(.*?)    runs-on:", WORKFLOW.read_text(), re.M | re.S).group(1)
        cases = [
            ("workflow_dispatch", "release", "false", "success", False),
            ("workflow_dispatch", "release", "true", "success", True),
            ("workflow_dispatch", "release", "", "success", True),
            ("push", "", "", "success", True),
            ("workflow_dispatch", "publish", "false", "skipped", True),
            ("workflow_dispatch", "staging", "true", "success", False),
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
              "config": {"Labels": {"org.opencontainers.image.revision": revision}}}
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

    def test_staging_skips_every_image_build_and_frontend_packaging_on_reuse(self):
        for name in ("Build and push backend image", "Build and package frontend", "Build and push frontend image"):
            with self.subTest(step=name):
                condition = re.search(r"^        if: (.*)$", workflow_step(name), re.M).group(1)
                self.assertIn("steps.image_state.outputs.reuse == 'false'", condition)

    def test_first_release_refuses_existing_images(self):
        result = self.run_step("Select new or existing image", ACTION="release")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("already exists", result.stdout)
        self.assertEqual(self.output.read_text(), "")

    def test_release_retry_reuses_existing_images_after_checking_revision(self):
        result = self.run_step("Select new or existing image", ACTION="release", RUN_ATTEMPT="2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output.read_text(), "reuse=true\n")
        self.assertEqual(self.verify().returncode, 0)

    def test_only_explicit_not_found_permits_building(self):
        for action in ("release", "staging"):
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
