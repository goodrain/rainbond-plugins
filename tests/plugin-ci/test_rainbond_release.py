import io
import json
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "plugin-ci"))

import rainbond_release  # noqa: E402

TARGETS = {
    "rainbond-observability": {
        "team_name": "plugins",
        "region_name": "rainbond",
        "app_id": 12,
        "components": {"backend": "svc-backend", "frontend": "svc-frontend"},
        "market": {"market_id": 4, "store_app_id": "store-app", "app_name": "监控中心"},
    }
}


QUERYSET_REPR = (
    "<QuerySet [{'ID': 30, 'create_time': datetime.datetime(2026, 7, 22, 17, 22, 6, 756589), "
    "'update_time': datetime.datetime(2026, 7, 22, 17, 22, 6, 756623), 'app_id': '17', "
    "'name': 'demo-sa', 'kind': 'ServiceAccount', 'content': 'apiVersion: v1\\nkind: ServiceAccount\\n', "
    "'state': 1, 'error_overview': None}]>"
)


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeServer:
    """Records tools/call requests and answers from a per-tool script."""

    def __init__(self, answers):
        self.answers = {k: list(v) if isinstance(v, list) else v for k, v in answers.items()}
        self.calls = []
        self.headers = []

    def __call__(self, request, timeout=None):
        body = json.loads(request.data.decode("utf-8"))
        name = body["params"]["name"]
        self.calls.append((name, body["params"]["arguments"]))
        self.headers.append(dict(request.header_items()))
        answer = self.answers[name]
        if isinstance(answer, list):
            answer = answer.pop(0) if len(answer) > 1 else answer[0]
        is_error = isinstance(answer, Exception)
        data = {"msg": str(answer)} if is_error else answer
        payload = {"jsonrpc": "2.0", "id": body["id"], "result": {
            "isError": is_error,
            "content": [{"type": "text", "text": json.dumps(data)}],
            "structuredContent": data,
        }}
        return FakeResponse(json.dumps(payload).encode("utf-8"))


def happy_answers():
    return {
        "rainbond_change_component_image": {"app_id": 12},
        "rainbond_build_component": [{"event_id": "ev-backend"}, {"event_id": "ev-frontend"}],
        "rainbond_wait_for_build_completion": [{"status": "running"}, {"status": "success"}],
        "rainbond_list_platform_plugins": [
            {"items": [{"plugin_id": "rainbond-observability", "installed": True, "status": "STARTING"}]},
            {"items": [{"plugin_id": "rainbond-observability", "installed": True, "status": "RUNNING"}]},
        ],
        "rainbond_list_app_version_snapshots": {"items": [{"version_id": 7, "version": "2.2.3"}]},
        "rainbond_create_app_share_record": {"share_record": {"record_id": 73}},
        "rainbond_get_app_share_info": {"share_info": {"share_k8s_resources": QUERYSET_REPR}},
        "rainbond_giveup_app_share": {"given_up": True},
        "rainbond_create_app_version_snapshot": {"snapshot": {"version_id": 99, "created": True}},
        "rainbond_publish_snapshot_to_store": {"store_app_id": "store-app", "version": "2.3.0"},
    }


@mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps(TARGETS)})
class DeployStagingTest(unittest.TestCase):
    def client(self, server):
        return rainbond_release.McpClient("http://staging:7071/", "tkn", opener=server)

    def test_deploy_switches_images_waits_and_snapshots(self):
        server = FakeServer(happy_answers())
        version_id = rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0",
            {"backend": "reg/backend:2.3.0", "frontend": "reg/frontend:2.3.0"},
            sleep=lambda _: None,
        )
        self.assertEqual(version_id, 99)
        names = [name for name, _ in server.calls]
        self.assertEqual(names[:4], [
            "rainbond_change_component_image", "rainbond_build_component",
            "rainbond_change_component_image", "rainbond_build_component",
        ])
        self.assertEqual(names[-1], "rainbond_create_app_version_snapshot")
        image_calls = [args for name, args in server.calls if name == "rainbond_change_component_image"]
        self.assertEqual(
            [(a["service_id"], a["image"]) for a in image_calls],
            [("svc-backend", "reg/backend:2.3.0"), ("svc-frontend", "reg/frontend:2.3.0")],
        )
        self.assertTrue(all(a["app_id"] == 12 and a["team_name"] == "plugins" for a in image_calls))
        build_calls = [args for name, args in server.calls if name == "rainbond_build_component"]
        self.assertTrue(all(a["is_deploy"] for a in build_calls))
        snapshot_args = server.calls[-1][1]
        self.assertEqual(snapshot_args["version"], "2.3.0")
        self.assertEqual(server.headers[0]["Authorization"], "Bearer tkn")

    def test_snapshot_passes_k8s_resources_and_gives_up_draft(self):
        server = FakeServer(happy_answers())
        rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0",
            {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
        )
        names = [n for n, _ in server.calls]
        self.assertLess(names.index("rainbond_giveup_app_share"), names.index("rainbond_create_app_version_snapshot"))
        snapshot_args = server.calls[-1][1]
        self.assertEqual(snapshot_args["share_k8s_resources"], [{
            "name": "demo-sa", "kind": "ServiceAccount",
            "content": "apiVersion: v1\nkind: ServiceAccount\n", "state": 1, "error_overview": None,
        }])

    def test_app_without_k8s_resources_uses_default_snapshot(self):
        answers = happy_answers()
        answers["rainbond_get_app_share_info"] = {"share_info": {"share_k8s_resources": []}}
        server = FakeServer(answers)
        rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0",
            {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
        )
        self.assertNotIn("share_k8s_resources", server.calls[-1][1])

    def test_draft_is_given_up_when_reading_fails(self):
        answers = happy_answers()
        answers["rainbond_get_app_share_info"] = RuntimeError("boom")
        server = FakeServer(answers)
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
            )
        names = [n for n, _ in server.calls]
        self.assertIn("rainbond_giveup_app_share", names)
        self.assertNotIn("rainbond_create_app_version_snapshot", names)

    def test_parse_k8s_resources_accepts_list(self):
        self.assertEqual(
            rainbond_release.parse_k8s_resources([{"name": "a", "kind": "Role", "content": "x", "ID": 1}]),
            [{"name": "a", "kind": "Role", "content": "x"}],
        )

    def test_failed_deployment_stops_before_snapshot(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "failure", "error_summary": "ImagePullBackOff"}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "ImagePullBackOff"):
            rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
            )
        self.assertNotIn("rainbond_create_app_version_snapshot", [n for n, _ in server.calls])

    def test_plugin_never_running_times_out(self):
        answers = happy_answers()
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-observability", "installed": True, "status": "ABNORMAL"}]}
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not RUNNING"):
            rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, timeout=0, sleep=lambda _: None,
            )

    def test_tool_error_is_reported(self):
        answers = happy_answers()
        answers["rainbond_change_component_image"] = RuntimeError("组件不是镜像来源")
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "rainbond_change_component_image"):
            rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
            )

    def test_unknown_plugin(self):
        with self.assertRaisesRegex(rainbond_release.RainbondError, "no entry for rainbond-vm"):
            rainbond_release.deploy_staging(
                self.client(FakeServer({})), "rainbond-vm", "1.0.0",
                {"backend": "b", "frontend": "f"},
            )

    def test_rerun_reuses_existing_snapshot(self):
        answers = happy_answers()
        answers["rainbond_list_app_version_snapshots"] = {"items": [{"version_id": 42, "version": "2.3.0"}]}
        server = FakeServer(answers)
        version_id = rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0",
            {"backend": "b", "frontend": "f"}, sleep=lambda _: None,
        )
        self.assertEqual(version_id, 42)
        self.assertNotIn("rainbond_create_app_version_snapshot", [n for n, _ in server.calls])

    def test_publish_finds_snapshot_by_version(self):
        answers = happy_answers()
        answers["rainbond_list_app_version_snapshots"] = {"items": [{"version_id": 42, "version": "2.3.0"}]}
        server = FakeServer(answers)
        rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0")
        name, args = server.calls[-1]
        self.assertEqual(name, "rainbond_publish_snapshot_to_store")
        self.assertEqual(args["version_id"], 42)

    def test_publish_refuses_version_never_staged(self):
        server = FakeServer(happy_answers())
        with self.assertRaisesRegex(rainbond_release.RainbondError, "no staging snapshot named 2.3.0"):
            rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0")
        self.assertNotIn("rainbond_publish_snapshot_to_store", [n for n, _ in server.calls])

    def test_publish_uses_market_config(self):
        server = FakeServer(happy_answers())
        rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0", "99")
        name, args = server.calls[0]
        self.assertEqual(name, "rainbond_publish_snapshot_to_store")
        self.assertEqual(args["version_id"], 99)
        self.assertEqual(args["market_id"], 4)
        self.assertEqual(args["store_app_id"], "store-app")
        self.assertEqual(args["version"], "2.3.0")


class ClientTest(unittest.TestCase):
    def test_requires_url_and_token(self):
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.McpClient("", "x")
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.McpClient("http://x", "")


if __name__ == "__main__":
    unittest.main()
