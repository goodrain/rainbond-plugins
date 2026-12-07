import io
import json
import os
import ssl
import sys
import unittest
import urllib.error
import urllib.request
import urllib.response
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
    },
    "rainbond-enterprise-pipeline": {
        "team_name": "plugins",
        "region_name": "rainbond",
        "app_id": 4,
        "components": {"api": "svc-api", "operator": "svc-operator", "frontend": "svc-ui"},
    },
    "rainbond-enterprise-logs": {
        "team_name": "plugins",
        "region_name": "rainbond",
        "app_id": 15,
        "components": {"frontend": "svc-logs-ui"},
    },
}

PIPELINE_PLAN = [
    {"component": "api", "kind": "backend", "image": "reg/rbd-pipeline-api:3.1.0", "env": None},
    {"component": "operator", "kind": "backend", "image": "reg/rbd-pipeline-operator:3.1.0", "env": None},
    {"component": "executor", "kind": "backend", "image": "reg/rbd-pipeline-executor:3.1.0",
     "env": {"component": "operator", "name": "EXECUTOR_IMAGE"}},
    {"component": "frontend", "kind": "frontend", "image": "reg/rainbond-enterprise-pipeline:3.1.0"},
]


def health(*service_ids):
    return {"components": [{"service_id": sid, "status": "running", "critical_blocker": None} for sid in service_ids]}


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


class ToolError(Exception):
    def __init__(self, status_code, retryable):
        self.data = {"status_code": status_code, "error_code": 10411,
                     "details": {"retryable": retryable, "reason": "connection_failed"}}


class FakeClock:
    def __init__(self):
        self.now = 0
        self.sleeps = []

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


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
        if isinstance(answer, (urllib.error.URLError, TimeoutError, ConnectionError)):
            raise answer
        is_error = isinstance(answer, Exception)
        if isinstance(answer, ToolError):
            data = answer.data
        else:
            data = {"msg": str(answer)} if is_error else answer
        payload = {"jsonrpc": "2.0", "id": body["id"], "result": {
            "isError": is_error,
            "content": [{"type": "text", "text": json.dumps(data)}],
            "structuredContent": data,
        }}
        return FakeResponse(json.dumps(payload).encode("utf-8"))


def happy_answers():
    return {
        "rainbond_get_component_detail": {"service_source": "docker_image", "arch": "amd64"},
        "rainbond_change_component_image": {"app_id": 12},
        "rainbond_build_component": [{"event_id": "ev-backend"}, {"event_id": "ev-frontend"}],
        "rainbond_wait_for_build_completion": [{"status": "running"}, {"status": "success"}],
        "rainbond_get_app_health_overview": {"components": [
            {"service_id": "svc-backend", "status": "running", "critical_blocker": None},
            {"service_id": "svc-frontend", "status": "running", "critical_blocker": None},
        ]},
        "rainbond_list_platform_plugins": [
            {"items": [{"plugin_id": "rainbond-observability", "installed": True, "status": "STARTING"}]},
            {"items": [{"plugin_id": "rainbond-observability", "installed": True, "status": "RUNNING"}]},
        ],
        "rainbond_list_app_version_snapshots": {"items": [{"version_id": 7, "version": "2.2.3"}]},
        "rainbond_create_app_share_record": {"share_record": {"record_id": 73}},
        "rainbond_get_app_share_info": {"share_info": {"share_k8s_resources": QUERYSET_REPR}},
        "rainbond_giveup_app_share": {"given_up": True},
        "rainbond_create_app_version_snapshot": {"snapshot": {"version_id": 99, "created": True}},
        "rainbond_query_enterprises": {"items": [{"enterprise_id": "ent-1"}]},
        "rainbond_query_cloud_markets": {"items": [{"ID": 3, "name": "other"}, {"ID": 4, "name": "enterprise"}]},
        "rainbond_query_app_model_versions": {"items": [{"version": "2.2"}, {"version": "2.2.9"}, {"version": "1.10"}]},
        "rainbond_submit_app_share_info": {"submitted": True},
        "rainbond_list_app_share_events": {"event_list": [
            {"ID": 501, "type": "service", "service_name": "插件后端", "event_status": "not_start"},
            {"ID": 502, "type": "service", "service_name": "插件前端", "event_status": "success"},
        ]},
        "rainbond_start_app_share_event": {"event": {"event_status": "start"}},
        "rainbond_get_app_share_event": [{"event": {"event_status": "start"}}, {"event": {"event_status": "success"}}],
        "rainbond_complete_app_share": {"completed": True},
        "rainbond_manage_component_envs": {"updated": True},
    }


class ArchitectureTargetTest(unittest.TestCase):
    def test_snapshot_resource_allowlist_is_validated_before_remote_calls(self):
        cases = (None, [], {}, [{}], [{"kind": "Job", "name": ""}], [{"kind": 1, "name": "a"}],
                 [{"kind": "Job", "name": None}],
                 [{"kind": "Job", "name": "has whitespace"}], [{"kind": "Job/List", "name": "a"}],
                 [{"kind": "Job", "name": "a", "other": True}],
                 [{"kind": "Job", "name": "a"}, {"kind": "Job", "name": "a"}])
        for allowlist in cases:
            with self.subTest(allowlist=allowlist):
                target = {**TARGETS["rainbond-observability"], "snapshot_resource_allowlist": allowlist}
                client = mock.Mock()
                with mock.patch.dict(os.environ, {
                        "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}, clear=True):
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "snapshot_resource_allowlist"):
                        rainbond_release.deploy_staging(client, "rainbond-observability", "2.3.0", {"backend": "b"})
                client.call.assert_not_called()

    def test_existing_targets_default_to_amd64(self):
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps(TARGETS)}, clear=True):
            target = rainbond_release.load_target("rainbond-observability")
        self.assertEqual(target["app_id"], 12)

    def test_arm_requires_explicit_matching_architecture(self):
        for declared in (None, "amd64", "aarch64", "", False):
            with self.subTest(arch=declared):
                target = {**TARGETS["rainbond-observability"]}
                if declared is not None:
                    target["arch"] = declared
                with mock.patch.dict(os.environ, {
                    "RELEASE_ARCHITECTURE": "arm64",
                    "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
                }, clear=True):
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "architecture"):
                        rainbond_release.load_target("rainbond-observability")

    def test_amd64_does_not_accept_arm_target(self):
        target = {**TARGETS["rainbond-observability"], "arch": "arm64",
                  "market": {**TARGETS["rainbond-observability"]["market"], "arch": "arm64"}}
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "amd64",
            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
        }, clear=True):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "architecture"):
                rainbond_release.load_target("rainbond-observability")

    def test_unsupported_architecture_refuses_before_remote_calls(self):
        for architecture in ("", "ARM64", "aarch64", "all"):
            with self.subTest(architecture=architecture):
                with mock.patch.dict(os.environ, {
                    "RELEASE_ARCHITECTURE": architecture,
                    "PLUGIN_STAGING_TARGETS": json.dumps(TARGETS),
                }, clear=True):
                    client = mock.Mock()
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "architecture"):
                        rainbond_release.deploy_staging(client, "rainbond-observability", "2.3.0", {})
                    client.call.assert_not_called()

    def test_validate_target_needs_no_token_or_network(self):
        target = {**TARGETS["rainbond-observability"], "arch": "arm64",
                  "market": {**TARGETS["rainbond-observability"]["market"], "arch": "arm64"}}
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "arm64",
            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
        }, clear=True), mock.patch.object(rainbond_release, "McpClient") as client:
            self.assertEqual(rainbond_release.main(["validate-target", "--plugin", "rainbond-observability"]), 0)
            client.assert_not_called()

    def test_arm_market_architecture_must_match_before_any_remote_calls(self):
        for declared in (None, "amd64"):
            with self.subTest(market_arch=declared):
                market = dict(TARGETS["rainbond-observability"]["market"])
                if declared is not None:
                    market["arch"] = declared
                target = {**TARGETS["rainbond-observability"], "arch": "arm64", "market": market}
                with mock.patch.dict(os.environ, {
                    "RELEASE_ARCHITECTURE": "arm64",
                    "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
                }, clear=True):
                    client = mock.Mock()
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "market.*architecture"):
                        rainbond_release.check_version(client, "rainbond-observability", "2.3.0")
                    client.call.assert_not_called()

    def test_arm_deployment_refuses_actual_x86_component_before_mutation(self):
        target = {**TARGETS["rainbond-observability"], "arch": "arm64", "market": {"arch": "arm64"}}
        client = mock.Mock()
        client.call.return_value = {"arch": "amd64"}
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "arm64",
            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
        }, clear=True):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "component.*architecture"):
                rainbond_release.deploy_staging(client, "rainbond-observability", "2.3.0", {"backend": "image"})
        self.assertEqual([call.args[0] for call in client.call.call_args_list], ["rainbond_get_component_detail"])

    def test_arm_refuses_wrong_or_unknown_cloud_sku_architecture(self):
        market = {"store_app_id": "configured-as-arm", "app_name": "ARM plugin", "arch": "arm64"}
        for result in ({"app_model": {"arch": "amd64"}, "items": [{"version": "2.0"}]},
                       {"items": [{"version": "2.0", "arch": "amd64"}]},
                       {"items": [{"version": "2.0"}]}):
            with self.subTest(result=result):
                server = FakeServer({"rainbond_query_enterprises": {"items": [{"enterprise_id": "ent"}]},
                                     "rainbond_query_app_model_versions": result,
                                     "rainbond_query_cloud_app_models": {"items": [], "total": 0}})
                client = rainbond_release.McpClient("http://arm-staging", "unused", opener=server)
                with self.assertRaisesRegex(rainbond_release.RainbondError, "market.*architecture"):
                    rainbond_release.market_versions(client, market, "market")

    def test_new_arm_sku_ignores_empty_csv_architecture_entries(self):
        market = {"store_app_id": "new-arm-sku", "app_name": "ARM plugin", "arch": "arm64"}
        for declared in (",arm64", "arm64,", ", arm64, "):
            with self.subTest(declared=declared):
                versions = {"app_model": {"arch": declared}, "items": [{"version": "1.1.0"}]}
                server = FakeServer({"rainbond_query_enterprises": {"items": [{"enterprise_id": "ent"}]},
                                     "rainbond_query_app_model_versions": versions})
                client = rainbond_release.McpClient("http://arm-staging", "unused", opener=server)
                self.assertEqual(rainbond_release.market_versions(client, market, "market"), ["1.1.0"])
                versions["app_model"]["arch"] = ",amd64,arm64,"
                with self.assertRaisesRegex(rainbond_release.RainbondError, "market app architecture"):
                    rainbond_release.market_versions(client, market, "market")

    def test_legacy_nonplugin_arm_sku_uses_nested_model_versions(self):
        market = {"store_app_id": "74a01c36beab4fa0aa45de4925587ae7", "app_name": "流水线-ARM64", "arch": "arm64"}
        versions = {"items": [{"version": "2.0"}, {"version": "1.0"}],
                    "app_model": {"app_id": market["store_app_id"], "versions": [
                        {"app_key_id": market["store_app_id"], "app_version": "2.0", "arch": "arm64", "is_plugin": False},
                        {"app_key_id": market["store_app_id"], "app_version": "1.0", "arch": "arm64", "is_plugin": False},
                    ]}}
        server = FakeServer({"rainbond_query_enterprises": {"items": [{"enterprise_id": "ent"}]},
                             "rainbond_query_app_model_versions": versions})
        client = rainbond_release.McpClient("http://arm-staging", "unused", opener=server)
        self.assertEqual(rainbond_release.market_versions(client, market, "RainbondMarket"), ["2.0", "1.0"])
        self.assertNotIn("rainbond_query_cloud_app_models", [name for name, _ in server.calls])
        versions["app_model"]["versions"][0]["arch"] = "amd64"
        with self.assertRaisesRegex(rainbond_release.RainbondError, "market app architecture"):
            rainbond_release.market_versions(client, market, "RainbondMarket")

    def test_old_versions_dto_checks_architecture_in_exact_cloud_sku(self):
        market = {"store_app_id": "arm-sku", "app_name": "pipeline", "arch": "arm64"}
        catalog = {"items": [
            {"app_id": "x86-sku", "app_name": "pipeline", "versions": [{"arch": "amd64"}]},
            {"app_id": "arm-sku", "app_name": "pipeline", "versions": [{"arch": ["arm64"]}]},
        ]}
        server = FakeServer({"rainbond_query_enterprises": {"items": [{"enterprise_id": "ent"}]},
                             "rainbond_query_app_model_versions": {"items": [{"version": "2.0"}]},
                             "rainbond_query_cloud_app_models": catalog})
        client = rainbond_release.McpClient("http://arm-staging", "unused", opener=server)
        self.assertEqual(rainbond_release.market_versions(client, market, "RainbondMarket"), ["2.0"])
        query = next(args for name, args in server.calls if name == "rainbond_query_cloud_app_models")
        self.assertEqual(query["market_name"], "RainbondMarket")
        catalog["items"] = catalog["items"][:1]
        with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify market app architecture"):
            rainbond_release.market_versions(client, market, "RainbondMarket")

    def test_arm_refuses_x86_or_missing_architecture_in_frozen_snapshot(self):
        ctx = {"team_name": "arm-plugins", "region_name": "rainbond", "app_id": 81}
        cases = [
            ({"arch": "amd64", "version_id": 42}, None),
            ({"arch": "arm64", "version_id": 42}, {"arch": "arm64", "apps": [{"arch": "amd64"}]}),
            ({"arch": "arm64", "version_id": 42}, {"arch": "arm64", "apps": [{}]}),
            ({"version_id": 42}, {"apps": [{"arch": "arm64"}]}),
        ]
        for snapshot, template in cases:
            with self.subTest(snapshot=snapshot, template=template):
                client = mock.Mock()
                client.call.return_value = {"detail": {"template": template}}
                with self.assertRaisesRegex(rainbond_release.RainbondError, "snapshot.*architecture"):
                    rainbond_release.verify_snapshot_architecture(client, ctx, snapshot, "arm64")
                self.assertTrue(all(call.args[0] == "rainbond_get_app_version_snapshot_detail"
                                    for call in client.call.call_args_list))

    def test_invalid_mapping_fails_during_offline_preflight(self):
        cases = [{"app_id": -1}, {"app_id": True}, {"app_id": "other"},
                 {"components": ["svc-id"]}, {"components": {"frontend": None}},
                 {"components": {"frontend": " "}}, {"team_name": ["plugins"]}]
        for changes in cases:
            with self.subTest(changes=changes):
                target = {**TARGETS["rainbond-observability"], **changes}
                with mock.patch.dict(os.environ, {
                    "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
                }, clear=True), mock.patch.object(rainbond_release, "McpClient") as client, \
                        mock.patch("sys.stderr", new_callable=io.StringIO):
                    self.assertEqual(rainbond_release.main(["validate-target", "--plugin", "rainbond-observability"]), 1)
                    client.assert_not_called()

    def test_arm_deployment_uses_its_own_app_components_and_snapshot(self):
        target = {**TARGETS["rainbond-enterprise-pipeline"], "arch": "arm64",
                  "team_name": "arm-plugins", "app_id": 81,
                  "components": {"api": "arm-api", "operator": "arm-operator", "frontend": "arm-ui"},
                  "market": {"arch": "arm64"}}
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-enterprise-pipeline", "installed": True, "status": "RUNNING"}]}
        answers["rainbond_get_app_health_overview"] = health("arm-api", "arm-operator", "arm-ui")
        answers["rainbond_get_component_detail"] = {"arch": "arm64", "service_source": "docker_image"}
        answers["rainbond_create_app_version_snapshot"]["snapshot"]["arch"] = "arm64"
        answers["rainbond_get_app_version_snapshot_detail"] = {"detail": {"template": {
            "arch": "arm64", "apps": [{"arch": "arm64"}]}}}
        server = FakeServer(answers)
        client = rainbond_release.McpClient("http://arm-staging:7070/", "unused", opener=server)
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "arm64",
            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-enterprise-pipeline": target}),
        }, clear=True):
            version_id = rainbond_release.deploy_staging(
                client, "rainbond-enterprise-pipeline", "3.1.0", PIPELINE_PLAN, sleep=lambda _: None)
        self.assertEqual(version_id, 99)
        changes = [args for name, args in server.calls if name == "rainbond_change_component_image"]
        self.assertEqual({args["service_id"] for args in changes}, {"arm-api", "arm-operator", "arm-ui"})
        executor = next(args for name, args in server.calls if name == "rainbond_manage_component_envs")
        self.assertEqual(executor["service_id"], "arm-operator")
        self.assertEqual(executor["attr_value"], "reg/rbd-pipeline-executor:3.1.0")
        snapshots = [args for name, args in server.calls if name == "rainbond_list_app_version_snapshots"]
        self.assertEqual(snapshots, [{"team_name": "arm-plugins", "region_name": "rainbond", "app_id": 81}])
        details = [args["service_id"] for name, args in server.calls if name == "rainbond_get_component_detail"]
        self.assertEqual(details, ["arm-api", "arm-operator", "arm-ui"])

    def test_architecture_mismatch_blocks_version_check_and_publish(self):
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "arm64", "PLUGIN_STAGING_TARGETS": json.dumps(TARGETS),
        }, clear=True):
            for action in (rainbond_release.check_version, rainbond_release.publish):
                with self.subTest(action=action.__name__):
                    client = mock.Mock()
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "architecture"):
                        action(client, "rainbond-observability", "2.3.0")
                    client.call.assert_not_called()


@mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps(TARGETS)})
class DeployStagingTest(unittest.TestCase):
    def client(self, server):
        return rainbond_release.McpClient("http://staging:7071/", "tkn", opener=server)

    def dependency_answers(self):
        answers = happy_answers()
        initial = {"components": [
            {"service_id": "svc-backend", "status": "closed"},
            {"service_id": "svc-frontend", "status": "CLOSED"},
            {"service_id": "svc-sonar", "status": "closed"},
            {"service_id": "svc-postgres", "status": "closed"},
            {"service_id": "svc-redis", "status": "running"},
            {"service_id": "svc-active-rollout", "status": "starting"},
        ]}
        answers["rainbond_get_app_health_overview"] = [initial, health(
            "svc-backend", "svc-frontend", "svc-sonar", "svc-postgres", "svc-redis")]
        answers["rainbond_operate_app"] = {"action": "start", "event_ids": [
            {"service_id": "svc-sonar", "event_id": "ev-sonar"},
            {"service_id": "svc-postgres", "event_id": "ev-postgres"},
        ]}
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
        return answers

    def test_source_code_image_or_env_owner_blocks_before_any_write_on_both_architectures(self):
        for architecture in ("amd64", "arm64"):
            for env_owner in (False, True):
                with self.subTest(architecture=architecture, env_owner=env_owner):
                    answers = self.dependency_answers()
                    target = {**TARGETS["rainbond-observability"], "arch": architecture,
                              "market": {"arch": architecture}}
                    plan = [{"component": "frontend", "image": "frontend"},
                            {"component": "scanner", "image": "scanner",
                             "env": {"component": "backend", "name": "SCANNER_IMAGE"}}] if env_owner else {
                                 "backend": "backend", "frontend": "frontend"}
                    server = FakeServer(answers)

                    def component_source(request, timeout=None):
                        params = json.loads(request.data)["params"]
                        if params["name"] == "rainbond_get_component_detail":
                            server.answers[params["name"]] = {
                                "arch": architecture, "language": "dockerfile", "git_url": "PRIVATE_SOURCE_DATA",
                                "service_source": "source_code" if params["arguments"]["service_id"] == "svc-backend"
                                else "docker_image",
                            }
                        return server(request, timeout=timeout)

                    client = rainbond_release.McpClient("http://staging", "unused", opener=component_source)
                    with mock.patch.dict(os.environ, {"RELEASE_ARCHITECTURE": architecture,
                            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}, clear=True):
                        with self.assertRaisesRegex(rainbond_release.RainbondError, "source_code") as error:
                            rainbond_release.deploy_staging(client, "rainbond-observability", "2.3.0",
                                                            plan, sleep=lambda _: None)
                    self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                    self.assertTrue(server.calls)
                    self.assertTrue(all(name == "rainbond_get_component_detail" for name, _ in server.calls))

    def test_image_and_market_sources_pass_without_changing_the_source(self):
        for sources in (("docker_image", "market"), ("docker_run", "docker_compose")):
            with self.subTest(sources=sources):
                answers = happy_answers()
                answers["rainbond_get_component_detail"] = [
                    {"service_source": source, "language": "dockerfile"} for source in sources]
                server = FakeServer(answers)
                self.assertEqual(rainbond_release.deploy_staging(
                    self.client(server), "rainbond-observability", "2.3.0", {"backend": "b", "frontend": "f"},
                    sleep=lambda _: None), 99)
                details = [args["service_id"] for name, args in server.calls if name == "rainbond_get_component_detail"]
                self.assertEqual(details, ["svc-backend", "svc-frontend"])
                self.assertNotIn("rainbond_update_component_build_source", [name for name, _ in server.calls])

    def test_unverifiable_owner_source_stops_without_exposing_details_or_tool_errors(self):
        for detail in ({}, {"service_source": "PRIVATE_SOURCE_DATA"}, {"service_source": "package_build"}, None,
                       Exception("PRIVATE_SOURCE_DATA")):
            with self.subTest(detail=detail):
                answers = self.dependency_answers()
                answers["rainbond_get_component_detail"] = detail
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError) as error:
                    rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                    {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
                self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                self.assertTrue(all(name == "rainbond_get_component_detail" for name, _ in server.calls))

    def test_foreign_source_code_dependencies_are_not_subject_to_the_image_source_guard(self):
        answers = self.dependency_answers()
        for component in answers["rainbond_get_app_health_overview"][0]["components"]:
            if component["service_id"] in {"svc-sonar", "svc-postgres"}:
                component["service_source"] = "source_code"
        server = FakeServer(answers)
        rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                        {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        details = [args["service_id"] for name, args in server.calls if name == "rainbond_get_component_detail"]
        self.assertEqual(details, ["svc-backend", "svc-frontend"])
        starts = [args["service_ids"] for name, args in server.calls if name == "rainbond_operate_app"]
        self.assertEqual(starts, [["svc-sonar", "svc-postgres"]])

    def test_closed_foreign_dependencies_start_once_without_image_or_env_changes(self):
        server = FakeServer(self.dependency_answers())
        plan = [
            {"component": "scanner", "image": "reg/scanner:2.3.0",
             "env": {"component": "backend", "name": "SCANNER_IMAGE"}},
            {"component": "frontend", "image": "reg/frontend:2.3.0"},
            {"component": "wrapper", "image": "reg/wrapper:fixed", "deploy": False},
        ]
        self.assertEqual(rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0", plan, sleep=lambda _: None), 99)
        starts = [args for name, args in server.calls if name == "rainbond_operate_app"]
        self.assertEqual(starts, [{"team_name": "plugins", "region_name": "rainbond", "app_id": 12,
                                  "action": "start", "service_ids": ["svc-sonar", "svc-postgres"]}])
        writes = [(name, args["service_id"]) for name, args in server.calls if name in {
            "rainbond_change_component_image", "rainbond_build_component", "rainbond_manage_component_envs"}]
        self.assertEqual(writes, [("rainbond_manage_component_envs", "svc-backend"),
                                  ("rainbond_change_component_image", "svc-frontend"),
                                  ("rainbond_build_component", "svc-frontend"),
                                  ("rainbond_build_component", "svc-backend")])
        waits = {(args["service_id"], args["event_id"]) for name, args in server.calls
                 if name == "rainbond_wait_for_build_completion"}
        self.assertTrue({("svc-sonar", "ev-sonar"), ("svc-postgres", "ev-postgres")} <= waits)
        self.assertEqual(server.calls[-1][0], "rainbond_create_app_version_snapshot")

    def test_running_foreign_dependencies_are_not_restarted(self):
        answers = happy_answers()
        answers["rainbond_get_app_health_overview"] = health("svc-backend", "svc-frontend", "svc-postgres")
        server = FakeServer(answers)
        rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                        {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])

    def test_unavailable_dependency_inventory_stops_before_any_write(self):
        answers = happy_answers()
        answers["rainbond_get_app_health_overview"] = {"app_status": "closed"}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "component list"):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        self.assertEqual([name for name, _ in server.calls], [
            "rainbond_get_component_detail", "rainbond_get_component_detail", "rainbond_get_app_health_overview"])

    def test_closed_dependency_without_a_service_id_stops_before_any_write(self):
        answers = happy_answers()
        answers["rainbond_get_app_health_overview"]["components"].append({"status": "closed"})
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "no service_id"):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        self.assertEqual([name for name, _ in server.calls], [
            "rainbond_get_component_detail", "rainbond_get_component_detail", "rainbond_get_app_health_overview"])

    def test_arm_closed_dependency_architecture_is_verified_before_any_write(self):
        target = {**TARGETS["rainbond-observability"], "arch": "arm64", "market": {"arch": "arm64"}}
        answers = self.dependency_answers()
        answers["rainbond_get_component_detail"] = [
            {"arch": "arm64", "service_source": "docker_image"},
            {"arch": "arm64", "service_source": "docker_image"}, {"arch": "amd64"}]
        server = FakeServer(answers)
        with mock.patch.dict(os.environ, {"RELEASE_ARCHITECTURE": "arm64",
                "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}, clear=True):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "dependency.*architecture"):
                rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        self.assertTrue(all(name in {"rainbond_get_component_detail", "rainbond_get_app_health_overview"}
                            for name, _ in server.calls))

    def test_dependency_start_failure_prevents_snapshot_without_retry(self):
        answers = self.dependency_answers()
        answers["rainbond_operate_app"] = ToolError(503, True)
        server = FakeServer(answers)
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_operate_app"), 1)
        self.assertNotIn("rainbond_create_app_version_snapshot", names)

    def test_dependency_failed_event_prevents_snapshot(self):
        answers = self.dependency_answers()
        server = FakeServer(answers)

        def fail_dependency(request, timeout=None):
            params = json.loads(request.data)["params"]
            if (params["name"] == "rainbond_wait_for_build_completion"
                    and params["arguments"]["service_id"] == "svc-postgres"):
                server.answers["rainbond_wait_for_build_completion"] = {
                    "status": "failure", "error_summary": "dependency ImagePullBackOff"}
            return server(request, timeout=timeout)

        client = rainbond_release.McpClient("http://staging", "unused", opener=fail_dependency)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "dependency ImagePullBackOff"):
            rainbond_release.deploy_staging(client, "rainbond-observability", "2.3.0",
                                            {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
        self.assertNotIn("rainbond_create_app_version_snapshot", [name for name, _ in server.calls])

    def test_dependency_start_requires_exact_real_event_ids(self):
        for events in ([], [{"service_id": "svc-sonar", "event_id": "ev-sonar"}],
                       [{"service_id": "svc-sonar", "event_id": "ev-sonar"},
                        {"service_id": "unrelated-app-service", "event_id": "ev-other"}]):
            with self.subTest(events=events):
                answers = self.dependency_answers()
                answers["rainbond_operate_app"] = {"event_ids": events}
                server = FakeServer(answers)
                with self.assertRaisesRegex(rainbond_release.RainbondError, "event"):
                    rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                    {"backend": "b", "frontend": "f"}, sleep=lambda _: None)
                names = [name for name, _ in server.calls]
                self.assertEqual(names.count("rainbond_operate_app"), 1)
                self.assertNotIn("rainbond_create_app_version_snapshot", names)

    def test_successful_dependency_events_do_not_hide_unready_dependency(self):
        answers = self.dependency_answers()
        answers["rainbond_get_app_health_overview"][1]["components"][2]["status"] = "starting"
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "components.*not running"):
                rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_operate_app"), 1)
        self.assertNotIn("rainbond_create_app_version_snapshot", names)
        self.assertNotIn("rainbond_list_app_version_snapshots", names)

    def test_all_plan_mappings_are_validated_before_dependency_or_env_writes(self):
        server = FakeServer(self.dependency_answers())
        plan = [{"component": "scanner", "image": "scanner",
                 "env": {"component": "backend", "name": "SCANNER_IMAGE"}},
                {"component": "missing", "image": "missing"}]
        with self.assertRaisesRegex(rainbond_release.RainbondError, "has no 'missing' component"):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            plan, sleep=lambda _: None)
        self.assertEqual(server.calls, [])

    def test_runtime_image_is_injected_or_build_only_without_a_fake_service(self):
        server = FakeServer(happy_answers())
        rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0", [
            {"component": "backend", "image": "reg/backend:2.3.0"},
            {"component": "scanner", "kind": "runtime", "image": "reg/scanner:2.3.0",
             "env": {"component": "backend", "name": "SCANNER_IMAGE"}},
            {"component": "wrapper", "kind": "runtime", "image": "reg/wrapper:0.71.1-r1", "deploy": False},
            {"component": "frontend", "image": "reg/frontend:2.3.0"},
        ], sleep=lambda _: None)
        envs = [args for name, args in server.calls if name == "rainbond_manage_component_envs"]
        self.assertEqual([(item["service_id"], item["attr_name"], item["attr_value"]) for item in envs],
                         [("svc-backend", "SCANNER_IMAGE", "reg/scanner:2.3.0")])
        images = [args for name, args in server.calls if name == "rainbond_change_component_image"]
        self.assertEqual([item["service_id"] for item in images], ["svc-backend", "svc-frontend"])
        self.assertEqual(server.calls[-1][0], "rainbond_create_app_version_snapshot")

    def test_standalone_runtime_deploys_the_existing_mapped_component(self):
        target = {**TARGETS["rainbond-observability"],
                  "components": {**TARGETS["rainbond-observability"]["components"], "virtvnc": "svc-virtvnc"}}
        answers = happy_answers()
        answers["rainbond_get_app_health_overview"] = health("svc-backend", "svc-frontend", "svc-virtvnc")
        server = FakeServer(answers)
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "1.0.4", [
                {"component": "backend", "image": "reg/backend:1.0.4"},
                {"component": "virtvnc", "kind": "runtime", "image": "reg/virtvnc:1.0.4", "deploy": True},
                {"component": "frontend", "image": "reg/frontend:1.0.4"},
            ], sleep=lambda _: None)
        images = [args for name, args in server.calls if name == "rainbond_change_component_image"]
        self.assertEqual([(item["service_id"], item["image"]) for item in images], [
            ("svc-backend", "reg/backend:1.0.4"), ("svc-virtvnc", "reg/virtvnc:1.0.4"),
            ("svc-frontend", "reg/frontend:1.0.4"),
        ])
        self.assertFalse(any(name == "rainbond_manage_component_envs" for name, _ in server.calls))
        self.assertEqual(server.calls[-1][0], "rainbond_create_app_version_snapshot")

    def test_standalone_runtime_requires_a_component_mapping_before_writes(self):
        server = FakeServer(happy_answers())
        with self.assertRaisesRegex(rainbond_release.RainbondError, "virtvnc"):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "1.0.4", [
                {"component": "backend", "image": "reg/backend:1.0.4"},
                {"component": "virtvnc", "kind": "runtime", "image": "reg/virtvnc:1.0.4", "deploy": True},
            ], sleep=lambda _: None)
        self.assertEqual(server.calls, [])

    def test_backend_only_plugin_deploys_and_snapshots(self):
        target = {**TARGETS["rainbond-observability"], "components": {"backend": "svc-backend"}}
        target["platform_plugin_id"] = "rainbond-databases"
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-databases", "installed": True, "status": "RUNNING"}]}
        answers["rainbond_get_app_health_overview"] = health("svc-backend")
        server = FakeServer(answers)
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-kb": target})}):
            version_id = rainbond_release.deploy_staging(
                self.client(server), "rainbond-kb", "1.0.0",
                [{"component": "backend", "kind": "backend", "image": "reg/kb:1.0.0"}],
                timeout=0, sleep=lambda _: None,
            )
        self.assertEqual(version_id, 99)
        images = [args for name, args in server.calls if name == "rainbond_change_component_image"]
        self.assertEqual([(a["service_id"], a["image"]) for a in images], [("svc-backend", "reg/kb:1.0.0")])
        self.assertEqual(server.calls[-1][0], "rainbond_create_app_version_snapshot")

    def test_deploy_switches_images_waits_and_snapshots(self):
        server = FakeServer(happy_answers())
        version_id = rainbond_release.deploy_staging(
            self.client(server), "rainbond-observability", "2.3.0",
            {"backend": "reg/backend:2.3.0", "frontend": "reg/frontend:2.3.0"},
            sleep=lambda _: None,
        )
        self.assertEqual(version_id, 99)
        names = [name for name, _ in server.calls]
        self.assertEqual(names[:7], [
            "rainbond_get_component_detail", "rainbond_get_component_detail",
            "rainbond_get_app_health_overview",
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

    def resource_answers(self, *, frozen=None, existing=False):
        job = {"kind": "Job", "name": "bootstrap", "content": "apiVersion: batch/v1\nkind: Job\n",
               "state": 1, "error_overview": None}
        legacy = {"kind": "MutatingWebhookConfiguration", "name": "legacy-hook", "content": "LEGACY_RESOURCE_CONTENT"}
        answers = happy_answers()
        answers["rainbond_get_app_share_info"] = {"share_info": {"share_k8s_resources": [legacy, job]}}
        answers["rainbond_get_app_version_snapshot_detail"] = {"detail": {"template": {
            "k8s_resources": [job] if frozen is None else frozen}}}
        if existing:
            answers["rainbond_list_app_version_snapshots"] = {"items": [{"version_id": 42, "version": "2.3.0"}]}
        return answers, job, legacy

    def allow_resource_target(self):
        target = {**TARGETS["rainbond-observability"],
                  "snapshot_resource_allowlist": [{"kind": "Job", "name": "bootstrap"}]}
        return mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})})

    def test_resource_allowlist_filters_the_normal_draft_without_logging_content(self):
        answers, job, _ = self.resource_answers()
        answers["rainbond_get_app_share_info"]["share_info"]["share_k8s_resources"].append(
            {"name": "failed-resource", "kind": None, "content": None, "state": 0})
        server = FakeServer(answers)
        with self.allow_resource_target(), mock.patch("sys.stderr", new_callable=io.StringIO) as stderr:
            self.assertEqual(rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                            {"backend": "b"}, sleep=lambda _: None), 99)
        snapshot = next(args for name, args in server.calls if name == "rainbond_create_app_version_snapshot")
        self.assertEqual(snapshot["share_k8s_resources"], [job])
        self.assertNotIn(job["content"], stderr.getvalue())
        self.assertNotIn("LEGACY_RESOURCE_CONTENT", stderr.getvalue())
        self.assertIn("rainbond_giveup_app_share", [name for name, _ in server.calls])

    def test_resource_allowlist_matches_kind_and_name_and_keeps_all_required_resources(self):
        answers, job, _ = self.resource_answers()
        service = {"kind": "Service", "name": "bootstrap", "content": "apiVersion: v1\nkind: Service\n"}
        answers["rainbond_get_app_share_info"]["share_info"]["share_k8s_resources"].append(service)
        answers["rainbond_get_app_version_snapshot_detail"]["detail"]["template"]["k8s_resources"] = [job, service]
        target = {**TARGETS["rainbond-observability"], "snapshot_resource_allowlist": [
            {"kind": "Service", "name": "bootstrap"}, {"kind": "Job", "name": "bootstrap"}]}
        server = FakeServer(answers)
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}):
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            {"backend": "b"}, sleep=lambda _: None)
        snapshot = next(args for name, args in server.calls if name == "rainbond_create_app_version_snapshot")
        self.assertEqual(snapshot["share_k8s_resources"], [service, job])

    def test_required_resource_missing_duplicate_or_empty_stops_before_snapshot(self):
        for failure in ("missing", "duplicate", "empty"):
            with self.subTest(failure=failure):
                answers, job, legacy = self.resource_answers()
                resources = {"missing": [legacy], "duplicate": [job, job],
                             "empty": [{**job, "content": "  "}]}[failure]
                answers["rainbond_get_app_share_info"]["share_info"]["share_k8s_resources"] = resources
                server = FakeServer(answers)
                with self.allow_resource_target(), self.assertRaisesRegex(rainbond_release.RainbondError, "resource"):
                    rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                    {"backend": "b"}, sleep=lambda _: None)
                names = [name for name, _ in server.calls]
                self.assertIn("rainbond_giveup_app_share", names)
                self.assertNotIn("rainbond_create_app_version_snapshot", names)

    def test_reused_snapshot_must_match_the_resource_allowlist_and_current_selected_content(self):
        for failure in (None, "extra", "missing", "duplicate", "content"):
            with self.subTest(failure=failure):
                answers, job, legacy = self.resource_answers(existing=True)
                frozen = {None: [{**job, "state": 0, "error_overview": "old state"}],
                          "extra": [job, legacy], "missing": [], "duplicate": [job, job],
                          "content": [{**job, "content": "PREVIOUS_RESOURCE_CONTENT"}]}[failure]
                answers["rainbond_get_app_version_snapshot_detail"]["detail"]["template"]["k8s_resources"] = frozen
                server = FakeServer(answers)
                with self.allow_resource_target():
                    if failure:
                        with self.assertRaisesRegex(rainbond_release.RainbondError, "resource") as error:
                            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                            {"backend": "b"}, sleep=lambda _: None)
                        self.assertNotIn("PREVIOUS_RESOURCE_CONTENT", str(error.exception))
                    else:
                        self.assertEqual(rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                                        {"backend": "b"}, sleep=lambda _: None), 42)
                self.assertNotIn("rainbond_create_app_version_snapshot", [name for name, _ in server.calls])

    def test_snapshot_readback_and_publish_cannot_bypass_the_resource_allowlist(self):
        answers, job, legacy = self.resource_answers(frozen=[])
        answers["rainbond_get_app_version_snapshot_detail"]["detail"]["template"]["k8s_resources"] = [job, legacy]
        for action in ("create", "publish"):
            with self.subTest(action=action):
                selected = answers if action == "create" else {**self.publish_answers(),
                    "rainbond_get_app_version_snapshot_detail": answers["rainbond_get_app_version_snapshot_detail"]}
                server = FakeServer(selected)
                with self.allow_resource_target(), self.assertRaisesRegex(rainbond_release.RainbondError, "resource"):
                    if action == "create":
                        rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                                        {"backend": "b"}, sleep=lambda _: None)
                    else:
                        self.publish(server, version_id=42)
                if action == "publish":
                    self.assertEqual([name for name, _ in server.calls],
                                     ["rainbond_list_app_version_snapshots", "rainbond_get_app_version_snapshot_detail"])

    def test_unreadable_frozen_resources_stop_without_exposing_raw_error_content(self):
        answers, _, _ = self.resource_answers(existing=True)
        answers["rainbond_get_app_version_snapshot_detail"] = Exception("PRIVATE_RESOURCE_CONTENT")
        server = FakeServer(answers)
        with self.allow_resource_target(), self.assertRaisesRegex(rainbond_release.RainbondError, "resources") as error:
            rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0",
                                            {"backend": "b"}, sleep=lambda _: None)
        self.assertNotIn("PRIVATE_RESOURCE_CONTENT", str(error.exception))
        self.assertNotIn("rainbond_create_app_version_snapshot", [name for name, _ in server.calls])

    def test_matching_frozen_resource_allowlist_allows_normal_publication(self):
        resource_answers, _, _ = self.resource_answers()
        answers = {**self.publish_answers(), "rainbond_get_app_version_snapshot_detail":
                   resource_answers["rainbond_get_app_version_snapshot_detail"]}
        server = FakeServer(answers)
        with self.allow_resource_target():
            self.publish(server, version_id=42)
        names = [name for name, _ in server.calls]
        self.assertLess(names.index("rainbond_get_app_version_snapshot_detail"),
                        names.index("rainbond_create_app_share_record"))
        self.assertIn("rainbond_complete_app_share", names)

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

    def test_transient_plugin_read_does_not_replay_deployments(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"].insert(0, ToolError(503, True))
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            version_id = rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, sleep=clock.sleep,
            )
        self.assertEqual(version_id, 99)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_change_component_image"), 2)
        self.assertEqual(names.count("rainbond_build_component"), 2)
        self.assertEqual(names.count("rainbond_create_app_version_snapshot"), 1)
        self.assertEqual(names.count("rainbond_list_platform_plugins"), 3)

    def test_aggregate_running_cannot_snapshot_upgrading_target(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
        health = answers["rainbond_get_app_health_overview"]
        health["app_status"] = "running"
        health["components"][0]["status"] = "upgrade"
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "components.*not running"):
                rainbond_release.deploy_staging(
                    self.client(server), "rainbond-observability", "2.3.0",
                    {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep,
                )
        names = [name for name, _ in server.calls]
        self.assertNotIn("rainbond_create_app_version_snapshot", names)
        self.assertNotIn("rainbond_list_app_version_snapshots", names)
        self.assertEqual(names.count("rainbond_get_app_health_overview"), 4)
        self.assertEqual(clock.sleeps, [10, 10, 5])

    def test_target_health_recovers_before_snapshot_without_redeploy(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
        ready = answers["rainbond_get_app_health_overview"]
        ready["components"].append({"service_id": "unrelated", "status": "abnormal", "critical_blocker": True})
        upgrading = {"components": [
            {"service_id": "svc-backend", "status": "upgrade", "critical_blocker": None},
            {"service_id": "svc-frontend", "status": "running", "critical_blocker": None},
        ]}
        answers["rainbond_get_app_health_overview"] = [ready, upgrading, ready]
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            version_id = rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep,
            )
        self.assertEqual(version_id, 99)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_get_app_health_overview"), 3)
        self.assertEqual(names.count("rainbond_change_component_image"), 2)
        self.assertEqual(names.count("rainbond_build_component"), 2)
        self.assertEqual(names.count("rainbond_create_app_version_snapshot"), 1)
        health_calls = [args for name, args in server.calls if name == "rainbond_get_app_health_overview"]
        self.assertEqual(health_calls, [{"team_name": "plugins", "region_name": "rainbond", "app_id": 12}] * 3)
        self.assertEqual(clock.sleeps, [10])

    def test_unhealthy_missing_unknown_or_blocked_target_cannot_snapshot(self):
        for component in [None, {"service_id": "svc-backend", "status": "abnormal"},
                          {"service_id": "svc-backend", "status": "unknown"},
                          {"service_id": "svc-backend", "status": "unexpected-status"},
                          {"service_id": "svc-backend", "status": "running", "critical_blocker": {"reason": "probe_failed"}}]:
            with self.subTest(component=component):
                answers = happy_answers()
                answers["rainbond_wait_for_build_completion"] = {"status": "success"}
                answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
                answers["rainbond_get_app_health_overview"] = {"components": [
                    {"service_id": "svc-frontend", "status": "running"},
                ] + ([component] if component else [])}
                server = FakeServer(answers)
                clock = FakeClock()
                with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "components.*not running"):
                        rainbond_release.deploy_staging(
                            self.client(server), "rainbond-observability", "2.3.0",
                            {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep,
                        )
                self.assertNotIn("rainbond_create_app_version_snapshot", [name for name, _ in server.calls])
                self.assertEqual(clock.now, 25)

    def test_transient_health_read_retries_without_replaying_writes(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
        ready = answers["rainbond_get_app_health_overview"]
        answers["rainbond_get_app_health_overview"] = [ready, ToolError(503, True), ready]
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            version_id = rainbond_release.deploy_staging(
                self.client(server), "rainbond-observability", "2.3.0",
                {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep,
            )
        self.assertEqual(version_id, 99)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_get_app_health_overview"), 3)
        self.assertEqual(names.count("rainbond_change_component_image"), 2)
        self.assertEqual(names.count("rainbond_build_component"), 2)

    def test_health_http_401_is_not_retried_or_snapshotted(self):
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = PluginReadRetryTest.running
        answers["rainbond_get_app_health_overview"] = urllib.error.HTTPError(
            "http://staging", 401, "rejected", {}, io.BytesIO(b"rejected"),
        )
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            with self.assertRaises(rainbond_release.RainbondError):
                rainbond_release.deploy_staging(
                    self.client(server), "rainbond-observability", "2.3.0",
                    {"backend": "b", "frontend": "f"}, timeout=25, sleep=clock.sleep,
                )
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_get_app_health_overview"), 1)
        self.assertNotIn("rainbond_create_app_version_snapshot", names)
        self.assertEqual(clock.sleeps, [])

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

    def test_multi_component_plugin_sets_env_image_then_deploys(self):
        answers = happy_answers()
        answers["rainbond_build_component"] = [{"event_id": "ev-api"}, {"event_id": "ev-op"}, {"event_id": "ev-ui"}]
        answers["rainbond_get_app_health_overview"] = health("svc-api", "svc-operator", "svc-ui")
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-enterprise-pipeline", "installed": True, "status": "RUNNING"}]}
        server = FakeServer(answers)
        rainbond_release.deploy_staging(self.client(server), "rainbond-enterprise-pipeline", "3.1.0",
                                        PIPELINE_PLAN, sleep=lambda _: None)
        names = [n for n, _ in server.calls]
        # The executor image goes into the operator's env before any deployment starts.
        self.assertEqual(names[:5], ["rainbond_get_component_detail"] * 3 +
                         ["rainbond_get_app_health_overview", "rainbond_manage_component_envs"])
        env = next(args for name, args in server.calls if name == "rainbond_manage_component_envs")
        self.assertEqual((env["service_id"], env["operation"], env["attr_name"], env["attr_value"]),
                         ("svc-operator", "upsert", "EXECUTOR_IMAGE", "reg/rbd-pipeline-executor:3.1.0"))
        switched = [(a["service_id"], a["image"]) for n, a in server.calls if n == "rainbond_change_component_image"]
        self.assertEqual(switched, [("svc-api", "reg/rbd-pipeline-api:3.1.0"),
                                    ("svc-operator", "reg/rbd-pipeline-operator:3.1.0"),
                                    ("svc-ui", "reg/rainbond-enterprise-pipeline:3.1.0")])
        # The operator is switched anyway, so it is not deployed a second time.
        built = [a["service_id"] for n, a in server.calls if n == "rainbond_build_component"]
        self.assertEqual(built, ["svc-api", "svc-operator", "svc-ui"])
        snapshot = next(a for n, a in server.calls if n == "rainbond_create_app_version_snapshot")
        self.assertIn("reg/rbd-pipeline-executor:3.1.0", snapshot["app_version_info"])

    def test_pipeline_snapshot_fits_legacy_column_with_four_long_image_urls(self):
        plan = [{**item, "image": "registry.cn-hangzhou.aliyuncs.com/rbd-plugins/" +
                 item["image"].removeprefix("reg/").replace("3.1.0", "3.0.2")} for item in PIPELINE_PLAN]
        long_description = "rainbond-enterprise-pipeline 3.0.2: images " + ", ".join(item["image"] for item in plan)
        self.assertGreater(len(long_description), 255)
        answers = happy_answers()
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_get_app_health_overview"] = health("svc-api", "svc-operator", "svc-ui")
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-enterprise-pipeline", "installed": True, "status": "RUNNING"}]}
        server = FakeServer(answers)

        def legacy_console(request, timeout=None):
            params = json.loads(request.data)["params"]
            if params["name"] == "rainbond_create_app_version_snapshot":
                if len(params["arguments"]["app_version_info"]) > 255:
                    raise rainbond_release.RainbondError("1406 Data too long for column app_version_info")
            return server(request, timeout=timeout)

        client = rainbond_release.McpClient("http://staging", "unused", opener=legacy_console)
        version_id = rainbond_release.deploy_staging(
            client, "rainbond-enterprise-pipeline", "3.0.2", plan, sleep=lambda _: None)
        self.assertEqual(version_id, 99)
        snapshot = next(args for name, args in server.calls if name == "rainbond_create_app_version_snapshot")
        self.assertEqual(snapshot["app_version_info"], "rainbond-enterprise-pipeline 3.0.2")
        self.assertEqual([args["image"] for name, args in server.calls if name == "rainbond_change_component_image"],
                         [item["image"] for item in plan if not item.get("env")])
        executor = next(args for name, args in server.calls if name == "rainbond_manage_component_envs")
        self.assertEqual(executor["attr_value"], plan[2]["image"])

    def test_env_only_change_redeploys_the_owner(self):
        answers = happy_answers()
        answers["rainbond_build_component"] = [{"event_id": "ev-ui"}, {"event_id": "ev-op"}]
        answers["rainbond_get_app_health_overview"] = health("svc-operator", "svc-ui")
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-enterprise-pipeline", "installed": True, "status": "RUNNING"}]}
        server = FakeServer(answers)
        plan = [PIPELINE_PLAN[2], PIPELINE_PLAN[3]]
        rainbond_release.deploy_staging(self.client(server), "rainbond-enterprise-pipeline", "3.1.0",
                                        plan, sleep=lambda _: None)
        built = [a["service_id"] for n, a in server.calls if n == "rainbond_build_component"]
        self.assertEqual(built, ["svc-ui", "svc-operator"])
        self.assertNotIn("svc-operator",
                         [a["service_id"] for n, a in server.calls if n == "rainbond_change_component_image"])

    def test_frontend_only_plugin(self):
        answers = happy_answers()
        answers["rainbond_build_component"] = {"event_id": "ev-ui"}
        answers["rainbond_get_app_health_overview"] = health("svc-logs-ui")
        answers["rainbond_list_platform_plugins"] = {"items": [
            {"plugin_id": "rainbond-enterprise-logs", "installed": True, "status": "RUNNING"}]}
        server = FakeServer(answers)
        rainbond_release.deploy_staging(
            self.client(server), "rainbond-enterprise-logs", "3.3.0",
            [{"component": "frontend", "kind": "frontend", "image": "reg/rainbond-enterprise-logs:3.3.0"}],
            sleep=lambda _: None)
        switched = [(a["service_id"], a["image"]) for n, a in server.calls if n == "rainbond_change_component_image"]
        self.assertEqual(switched, [("svc-logs-ui", "reg/rainbond-enterprise-logs:3.3.0")])
        self.assertNotIn("rainbond_manage_component_envs", [n for n, _ in server.calls])

    def test_missing_component_fails_before_any_change(self):
        server = FakeServer(happy_answers())
        plan = [{"component": "frontend", "image": "x"}, {"component": "worker", "image": "y"}]
        with self.assertRaisesRegex(rainbond_release.RainbondError, "has no 'worker' component"):
            rainbond_release.deploy_staging(self.client(server), "rainbond-enterprise-pipeline", "3.1.0",
                                            plan, sleep=lambda _: None)
        self.assertEqual(server.calls, [])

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

    def publish_answers(self):
        answers = happy_answers()
        answers["rainbond_list_app_version_snapshots"] = {"items": [
            {"version_id": 42, "version": "2.3.0", "app_model_id": "hidden-tpl", "app_version_info": "images x"},
        ]}
        answers["rainbond_list_platform_plugins"] = {"items": [{
            "plugin_id": "rainbond-observability", "installed": True, "app_id": 12,
            "plugin_type": "JSInject", "plugin_views": ["Platform", "Application", "Component"],
            "latest_version": "2.3.0",
            "app_key": "store-app",
        }]}
        answers["rainbond_get_component_detail"] = {"service_cname": "监控插件"}
        return answers

    def test_multi_image_snapshot_uses_a_short_market_description(self):
        answers = self.publish_answers()
        snapshot = answers["rainbond_list_app_version_snapshots"]["items"][0]
        note = "images " + ", ".join(
            "registry.cn-hangzhou.aliyuncs.com/rbd-plugins/" + item["image"] for item in PIPELINE_PLAN
        )
        self.assertGreater(len(note), 255)
        snapshot["app_version_info"] = note
        server = FakeServer(answers)

        self.publish(server)

        submitted = next(args for name, args in server.calls if name == "rainbond_submit_app_share_info")
        self.assertEqual(submitted["app_version_info"]["describe"], "监控中心 2.3.0")
        self.assertEqual(snapshot["app_version_info"], note)
        self.assertEqual(server.calls[-1][0], "rainbond_list_platform_plugins")

    def publish(self, server, version_id=None):
        return rainbond_release.publish(
            self.client(server), "rainbond-observability", "2.3.0", version_id, sleep=lambda _: None)

    def call(self, server, name):
        return next(args for n, args in server.calls if n == name)

    def test_publish_uses_console_share_flow_as_platform_plugin(self):
        server = FakeServer(self.publish_answers())
        self.publish(server)
        names = [n for n, _ in server.calls]
        self.assertEqual(names[-1], "rainbond_list_platform_plugins")
        self.assertNotIn("rainbond_publish_snapshot_to_store", names)
        self.assertNotIn("rainbond_giveup_app_share", names)

        record = self.call(server, "rainbond_create_app_share_record")
        self.assertEqual(record["scope"], "goodrain")
        self.assertEqual(record["target"], {"store_id": "enterprise"})
        self.assertEqual(record["snapshot_app_id"], "hidden-tpl")
        self.assertEqual(record["snapshot_version"], "2.3.0")
        self.assertNotIn("snapshot_mode", record)

        info = self.call(server, "rainbond_submit_app_share_info")
        self.assertIs(info["is_plugin"], True)
        self.assertEqual(info["share_id"], 73)
        version_info = info["app_version_info"]
        self.assertEqual(version_info["app_model_id"], "store-app")
        self.assertEqual(version_info["version"], "2.3.0")
        self.assertEqual(version_info["scope_target"], {"store_id": "enterprise"})
        self.assertEqual(version_info["template_type"], "RAM")
        self.assertIs(version_info["is_platform_plugin"], True)
        self.assertEqual(version_info["plugin_id"], "rainbond-observability")
        self.assertEqual(version_info["frontend_component"], "监控插件")
        self.assertEqual(version_info["entry_path"], "/static/main.js")
        self.assertEqual(version_info["inject_position"], ["Platform", "Application", "Component"])
        self.assertEqual(version_info["route_path"], "/plugins/rainbond-observability")

        started = [a for n, a in server.calls if n == "rainbond_start_app_share_event"]
        self.assertEqual([a["event_id"] for a in started], [501])
        self.assertIs(self.call(server, "rainbond_complete_app_share")["is_plugin"], True)

    def test_arm_publish_uses_arm_app_snapshot_and_market_entry(self):
        target = {**TARGETS["rainbond-observability"], "arch": "arm64", "app_id": 81,
                  "team_name": "arm-plugins", "components": {"backend": "arm-backend", "frontend": "arm-ui"},
                  "market": {"market_id": 4, "store_app_id": "arm-store-app", "app_name": "监控中心-ARM64",
                             "arch": "arm64"}}
        answers = self.publish_answers()
        answers["rainbond_list_app_version_snapshots"]["items"][0]["app_model_id"] = "arm-template"
        installed = answers["rainbond_list_platform_plugins"]["items"][0]
        installed.update({"app_id": 81, "app_key": "arm-store-app"})
        answers["rainbond_get_app_version_snapshot_detail"] = {"detail": {"template": {
            "arch": "arm64", "apps": [{"arch": "arm64"}]}}}
        answers["rainbond_query_app_model_versions"]["app_model"] = {"arch": "arm64"}
        server = FakeServer(answers)
        client = rainbond_release.McpClient("http://arm-staging:7070/", "unused", opener=server)
        with mock.patch.dict(os.environ, {
            "RELEASE_ARCHITECTURE": "arm64",
            "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target}),
        }):
            rainbond_release.publish(client, "rainbond-observability", "2.3.0", sleep=lambda _: None)
        snapshot = self.call(server, "rainbond_list_app_version_snapshots")
        self.assertEqual(snapshot, {"team_name": "arm-plugins", "region_name": "rainbond", "app_id": 81})
        self.assertEqual(self.call(server, "rainbond_query_app_model_versions")["app_model_id"], "arm-store-app")
        record = self.call(server, "rainbond_create_app_share_record")
        self.assertEqual(record["snapshot_app_id"], "arm-template")
        self.assertEqual(record["app_id"], 81)
        info = self.call(server, "rainbond_submit_app_share_info")
        self.assertEqual(info["team_name"], "arm-plugins")
        self.assertEqual(info["app_version_info"]["app_model_id"], "arm-store-app")
        self.assertTrue(info["app_version_info"]["is_platform_plugin"])

    def test_publish_by_snapshot_id(self):
        server = FakeServer(self.publish_answers())
        self.publish(server, "42")
        self.assertEqual(self.call(server, "rainbond_create_app_share_record")["snapshot_app_id"], "hidden-tpl")

    def test_missing_installed_plugin_refuses_before_creating_a_draft(self):
        answers = self.publish_answers()
        answers["rainbond_list_platform_plugins"] = {"items": []}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot resolve installed platform plugin"):
            self.publish(server)
        self.assertNotIn("rainbond_create_app_share_record", [n for n, _ in server.calls])

    def test_backend_only_plugin_keeps_its_identity_and_has_no_injection(self):
        target = {**TARGETS["rainbond-observability"], "platform_plugin_id": "rainbond-databases",
                  "components": {"backend": "svc-backend"}}
        server = FakeServer({"rainbond_list_platform_plugins": {"items": [{
            "plugin_id": "rainbond-databases", "installed": True, "app_id": 12,
            "plugin_type": "Iframe", "plugin_views": [],
        }]}})
        config = rainbond_release.platform_plugin_config(
            self.client(server), "rainbond-kb", target, rainbond_release.staging_context(target),
        )
        self.assertEqual(config["plugin_id"], "rainbond-databases")
        for key in ("frontend_component", "entry_path", "menu_title", "route_path"):
            self.assertEqual(config[key], "")
        self.assertEqual(config["inject_position"], [])
        self.assertEqual(len(server.calls), 1)

    def test_explicit_target_views_can_align_an_older_architecture_registration(self):
        target = {**TARGETS["rainbond-observability"], "plugin_views": ["Platform", "Component"]}
        answers = self.publish_answers()
        installed = answers["rainbond_list_platform_plugins"]["items"][0]
        installed["plugin_views"] = ["Platform"]
        server = FakeServer(answers)
        config = rainbond_release.platform_plugin_config(
            self.client(server), "rainbond-observability", target, rainbond_release.staging_context(target))
        self.assertEqual(config["inject_position"], ["Platform", "Component"])
        self.assertEqual(installed["plugin_views"], ["Platform"])
        self.assertEqual(config["frontend_component"], "监控插件")

    def test_backend_only_metadata_does_not_keep_a_legacy_page_entry(self):
        target = {**TARGETS["rainbond-observability"], "platform_plugin_id": "rainbond-databases",
                  "plugin_views": [], "components": {"backend": "svc-backend"}}
        server = FakeServer({"rainbond_list_platform_plugins": {"items": [{
            "plugin_id": "rainbond-databases", "installed": True, "app_id": 12,
            "plugin_type": "Iframe", "plugin_views": None, "entry_path": "/static/main.js",
            "route_path": "/plugins/legacy", "menu_title": "legacy",
        }]}})
        config = rainbond_release.platform_plugin_config(
            self.client(server), "rainbond-kb", target, rainbond_release.staging_context(target))
        for key in ("frontend_component", "entry_path", "menu_title", "route_path"):
            self.assertEqual(config[key], "")
        self.assertEqual(config["inject_position"], [])

    def test_invalid_target_views_are_rejected_before_deployment(self):
        for views in (None, "Platform", ["Unknown"], ["Platform", "Platform"], [1], [{}]):
            target = {**TARGETS["rainbond-observability"], "plugin_views": views}
            with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}):
                with self.assertRaisesRegex(rainbond_release.RainbondError, "plugin_views"):
                    rainbond_release.load_target("rainbond-observability")

    def test_backend_only_views_fail_before_any_deployment_call(self):
        target = {**TARGETS["rainbond-observability"], "plugin_views": ["Platform"],
                  "components": {"backend": "svc-backend"}}
        server = FakeServer({})
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "plugin_views"):
                rainbond_release.deploy_staging(self.client(server), "rainbond-observability", "2.3.0", {"backend": "b"})
        self.assertEqual(server.calls, [])

    def test_explicit_views_preserve_a_frontend_embedded_in_the_backend(self):
        target = {**TARGETS["rainbond-observability"], "plugin_views": ["Team"],
                  "components": {"backend": "svc-backend", "frontend": "svc-backend"}}
        answers = self.publish_answers()
        installed = answers["rainbond_list_platform_plugins"]["items"][0]
        installed.update({"plugin_views": None, "entry_path": "/ui/main.js",
                          "menu_title": "Embedded plugin", "route_path": "/plugins/embedded"})
        server = FakeServer(answers)
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-observability": target})}):
            loaded = rainbond_release.load_target("rainbond-observability")
        config = rainbond_release.platform_plugin_config(
            self.client(server), "rainbond-observability", loaded, rainbond_release.staging_context(loaded))
        self.assertEqual(config["inject_position"], ["Team"])
        self.assertEqual(config["frontend_component"], "监控插件")
        self.assertEqual(config["entry_path"], "/ui/main.js")
        self.assertEqual(config["menu_title"], "Embedded plugin")
        self.assertEqual(config["route_path"], "/plugins/embedded")
        self.assertEqual(server.calls[-1][1]["service_id"], "svc-backend")

    def test_directory_verification_failure_does_not_give_up_completed_share(self):
        answers = self.publish_answers()
        installed = answers["rainbond_list_platform_plugins"]["items"][0]
        installed["catalog_available"] = False
        server = FakeServer(answers)
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
                rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0",
                                         timeout=25, sleep=clock.sleep)
        self.assertIn("rainbond_complete_app_share", [n for n, _ in server.calls])
        self.assertNotIn("rainbond_giveup_app_share", [n for n, _ in server.calls])
        self.assertEqual(clock.now, 25)

    def test_directory_verification_rejects_a_different_market_app(self):
        server = FakeServer({"rainbond_list_platform_plugins": {"items": [{
            "plugin_id": "rainbond-observability", "latest_version": "2.3.0", "app_key": "different-sku",
        }]}})
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
                rainbond_release.verify_market_plugin(
                    self.client(server), {"region_name": "rainbond"}, "rainbond-observability", "2.3.0",
                    deadline=0, sleep=clock.sleep, store_app_id="store-app",
                )

    def test_metadata_repair_only_republishes_matching_latest_snapshot(self):
        answers = self.publish_answers()
        answers["rainbond_query_app_model_versions"] = {"items": [{"version": "2.3.0"}]}
        server = FakeServer(answers)
        rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0",
                                 repair_metadata=True, sleep=lambda _: None)
        info = self.call(server, "rainbond_submit_app_share_info")["app_version_info"]
        self.assertEqual(info["version"], "2.3.0")
        self.assertTrue(info["is_platform_plugin"])
        answers = self.publish_answers()
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "matching staging snapshot"):
            rainbond_release.publish(self.client(server), "rainbond-observability", "2.3.0",
                                     repair_metadata=True)
        self.assertNotIn("rainbond_create_app_share_record", [n for n, _ in server.calls])

    def test_publish_prefers_configured_market_name(self):
        targets = json.loads(json.dumps(TARGETS))
        targets["rainbond-observability"]["market"]["market_name"] = "RainbondMarket"
        server = FakeServer(self.publish_answers())
        with mock.patch.dict(os.environ, {"PLUGIN_STAGING_TARGETS": json.dumps(targets)}):
            self.publish(server)
        self.assertNotIn("rainbond_query_cloud_markets", [n for n, _ in server.calls])
        self.assertEqual(self.call(server, "rainbond_create_app_share_record")["target"], {"store_id": "RainbondMarket"})

    def test_failed_sync_gives_up_share_record(self):
        answers = self.publish_answers()
        answers["rainbond_get_app_share_event"] = {"event": {"event_status": "failure"}}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "share sync of service 插件后端 failed"):
            self.publish(server)
        names = [n for n, _ in server.calls]
        self.assertNotIn("rainbond_complete_app_share", names)
        self.assertEqual(names[-1], "rainbond_giveup_app_share")

    def test_publish_refuses_version_never_staged(self):
        server = FakeServer(happy_answers())
        with self.assertRaisesRegex(rainbond_release.RainbondError, "no staging snapshot named 2.3.0"):
            self.publish(server)
        self.assertNotIn("rainbond_create_app_share_record", [n for n, _ in server.calls])

    def test_publish_refuses_version_not_above_market(self):
        answers = self.publish_answers()
        answers["rainbond_query_app_model_versions"] = {"items": [{"version": "3.2"}, {"version": "3.1"}]}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not newer than market version 3.2"):
            self.publish(server)
        self.assertNotIn("rainbond_create_app_share_record", [n for n, _ in server.calls])
        versions = self.call(server, "rainbond_query_app_model_versions")
        self.assertEqual(versions["app_model_id"], "store-app")
        self.assertEqual(versions["market_name"], "enterprise")

    def test_check_version_compares_numerically(self):
        answers = happy_answers()
        answers["rainbond_query_app_model_versions"] = {"items": [{"version": "3.2"}, {"version": "3.10"}, {"version": "beta"}]}
        client = self.client(FakeServer(answers))
        self.assertEqual(rainbond_release.check_version(client, "rainbond-observability", "3.10.1"), "3.10")
        for version in ("3.10", "3.10.0", "3.9.9", "1.0.1"):
            with self.assertRaises(rainbond_release.RainbondError):
                rainbond_release.check_version(client, "rainbond-observability", version)

    def test_check_version_allows_first_market_version(self):
        answers = happy_answers()
        answers["rainbond_query_app_model_versions"] = {"items": []}
        client = self.client(FakeServer(answers))
        self.assertIsNone(rainbond_release.check_version(client, "rainbond-observability", "1.0.0"))

    def test_unknown_market_id_is_reported(self):
        answers = self.publish_answers()
        answers["rainbond_query_cloud_markets"] = {"items": [{"ID": 3, "name": "other"}]}
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "market 4 is not configured"):
            self.publish(server)


class MarketCatalogProjectionTest(unittest.TestCase):
    def setUp(self):
        self.ctx = {"team_name": "arm-plugins", "region_name": "rainbond", "app_id": 27}
        self.market = {"market_id": 4, "store_app_id": "arm-store-app", "arch": "arm64"}
        self.market_config = {"ID": 4, "name": "enterprise", "url": "https://market.example",
                              "domain": "enterprise", "access_key": "market-auth-fixture"}
        self.projection = {
            "plugin_id": "rainbond-databases", "app_key": "arm-store-app", "installed": True,
            "team_name": "arm-plugins", "app_id": 27, "selected_arch": "arm64", "installed_arch": None,
            "latest_version": "1.1.0", "installed_version": "1.1.0",
        }
        self.fresh = {"appKeyID": "arm-store-app", "plugin_id": "rainbond-databases",
                      "latest_version": "1.1.1", "arch": "arm64"}
        self.server = FakeServer({
            "rainbond_list_platform_plugins": {"items": [self.projection]},
            "rainbond_query_enterprises": {"items": [{"enterprise_id": "ent"}]},
            "rainbond_query_cloud_markets": {"items": [self.market_config]},
        })
        self.client = rainbond_release.McpClient("http://staging", "console-auth-fixture", opener=self.server)

    def verify(self, payload=None, error=None):
        response = FakeResponse(json.dumps({"plugins": [self.fresh]}).encode() if payload is None else payload)
        response.status = 200
        with mock.patch.object(rainbond_release.urllib.request, "build_opener") as build_opener:
            opener = build_opener.return_value
            opener.open.side_effect = error
            opener.open.return_value = response
            rainbond_release.verify_market_plugin(
                self.client, self.ctx, "rainbond-databases", "1.1.1", deadline=0,
                store_app_id="arm-store-app", market=self.market, market_name="enterprise")
        return build_opener, opener

    def test_source_mismatch_requires_fresh_exact_platform_catalog_evidence(self):
        build_opener, opener = self.verify()
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, "https://market.example/app-server/openapi/apps/platform-plugins"
                         "?marketDomain=enterprise&page=1&pageSize=-1")
        self.assertEqual(request.get_header("Authorization"), self.market_config["access_key"])
        self.assertNotEqual(request.get_header("Authorization"), self.client.token)
        self.assertEqual(opener.open.call_args.kwargs["timeout"], 15)
        self.assertIsNone(build_opener.call_args.args[0].redirect_request(None, None, 302, "", {}, "https://other"))
        self.assertIn(("rainbond_query_cloud_markets", {"enterprise_id": "ent", "extend": False}), self.server.calls)

    def test_ordinary_fast_path_makes_no_additional_requests(self):
        self.projection["latest_version"] = "1.1.1"
        build_opener, _ = self.verify()
        build_opener.assert_not_called()
        self.assertEqual([name for name, _ in self.server.calls], ["rainbond_list_platform_plugins"])

    def test_publish_uses_fresh_catalog_after_completing_the_share_once(self):
        target = {**self.ctx, "arch": "arm64", "platform_plugin_id": "rainbond-databases",
                  "components": {"backend": "svc-backend"}, "plugin_views": [],
                  "market": {**self.market, "app_name": "数据库-ARM64", "market_name": "enterprise"}}
        answers = happy_answers()
        answers["rainbond_list_app_version_snapshots"] = {"items": [
            {"version_id": 105, "version": "1.1.1", "app_model_id": "staging-snapshot"}]}
        answers["rainbond_get_app_version_snapshot_detail"] = {"detail": {"template": {
            "arch": "arm64", "apps": [{"arch": "arm64"}]}}}
        answers["rainbond_query_app_model_versions"] = {"app_model": {"arch": "arm64"},
                                                       "items": [{"version": "1.1.0"}]}
        self.projection.update({"plugin_type": "Iframe", "plugin_views": []})
        answers["rainbond_list_platform_plugins"] = {"items": [self.projection]}
        answers["rainbond_query_cloud_markets"] = {"items": [self.market_config]}
        server = FakeServer(answers)
        client = rainbond_release.McpClient("https://staging", "console-auth-fixture", opener=server)
        response = FakeResponse(json.dumps({"plugins": [self.fresh]}).encode())
        response.status = 200
        with mock.patch.dict(os.environ, {"RELEASE_ARCHITECTURE": "arm64",
                                         "PLUGIN_STAGING_TARGETS": json.dumps({"rainbond-kb": target})}), \
                mock.patch.object(rainbond_release.urllib.request, "build_opener") as build_opener:
            build_opener.return_value.open.return_value = response
            self.assertEqual(rainbond_release.publish(client, "rainbond-kb", "1.1.1", sleep=lambda _: None),
                             {"completed": True})
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count("rainbond_create_app_share_record"), 1)
        self.assertEqual(names.count("rainbond_complete_app_share"), 1)
        self.assertNotIn("rainbond_giveup_app_share", names)
        self.assertGreater(names.index("rainbond_query_cloud_markets"), names.index("rainbond_complete_app_share"))

    def test_missing_catalog_never_uses_direct_market_as_a_substitute(self):
        self.server.answers["rainbond_list_platform_plugins"] = {"items": []}
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
            self.verify()
        self.assertEqual(len(self.server.calls), 1)

    def test_only_explicit_source_mismatch_projection_can_use_fallback(self):
        cases = [
            {"catalog_available": False}, {"installed": False}, {"installed": "true"},
            {"installed_arch": "arm64"}, {"installed_arch": ""}, {"selected_arch": "amd64"},
            {"selected_arch": None}, {"app_key": "other-sku"}, {"plugin_id": "other-plugin"},
            {"app_id": 28}, {"team_name": "other-team"}, {"installed_version": ""},
            {"latest_version": "1.0.0"}, {"installed_version": "2.0.0", "latest_version": "2.0.0"},
        ]
        original = dict(self.projection)
        for changes in cases:
            with self.subTest(changes=changes):
                self.projection.clear()
                self.projection.update({**original, **changes})
                self.server.calls.clear()
                with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
                    self.verify()
                self.assertEqual(len(self.server.calls), 1)
        self.projection.clear()
        self.projection.update(original)
        del self.projection["installed_arch"]
        self.server.calls.clear()
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
            self.verify()
        self.assertEqual(len(self.server.calls), 1)

    def test_fresh_catalog_rejects_wrong_identity_architecture_or_version(self):
        original = dict(self.fresh)
        for changes in ({"appKeyID": "other-sku"}, {"plugin_id": "other-plugin"}, {"arch": "amd64"},
                        {"arch": None}, {"latest_version": "1.1.0"}, {"latest_version": "1.1.2"}):
            with self.subTest(changes=changes):
                self.fresh.clear()
                self.fresh.update({**original, **changes})
                with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
                    self.verify()

    def test_cached_platform_row_cannot_validate_an_ordinary_new_market_version(self):
        # The fresh platform endpoint omits a SKU whose newest RAM template
        # lacks platform metadata, even when the Console still caches its old row.
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not discoverable"):
            self.verify(payload=b'{"plugins": []}')
        self.assertNotIn("rainbond_query_app_model_versions", [name for name, _ in self.server.calls])

    def test_projection_waits_for_the_requested_version_in_the_fresh_directory(self):
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now), \
                mock.patch.object(rainbond_release, "read_market_platform_catalog",
                                  side_effect=[[], [self.fresh]]) as read_catalog:
            rainbond_release.verify_market_plugin(
                self.client, self.ctx, "rainbond-databases", "1.1.1", deadline=25, sleep=clock.sleep,
                store_app_id="arm-store-app", market=self.market, market_name="enterprise")
        self.assertEqual(clock.sleeps, [10])
        self.assertEqual(read_catalog.call_count, 2)

    def test_market_configuration_must_match_both_id_and_name(self):
        for changes in ({"ID": 9}, {"name": "other-market"}):
            with self.subTest(changes=changes):
                self.server.answers["rainbond_query_cloud_markets"] = {"items": [{**self.market_config, **changes}]}
                with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                    self.verify()

    def test_missing_market_credential_never_uses_the_console_token(self):
        del self.market_config["access_key"]
        error = urllib.error.HTTPError("https://market.example", 403, "rejected", {}, io.BytesIO())
        with mock.patch.object(rainbond_release.urllib.request, "build_opener") as build_opener:
            opener = build_opener.return_value
            opener.open.side_effect = error
            with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                rainbond_release.read_market_platform_catalog(self.client, self.market, "enterprise")
        self.assertIsNone(opener.open.call_args.args[0].get_header("Authorization"))

    def test_invalid_market_credentials_are_rejected_before_network_access(self):
        for access_key in ("invalid\nheader", "invalid\rheader", ["invalid-header"]):
            with self.subTest(access_key_type=type(access_key).__name__):
                self.market_config["access_key"] = access_key
                with mock.patch.object(rainbond_release.urllib.request, "build_opener") as build_opener:
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                        rainbond_release.read_market_platform_catalog(self.client, self.market, "enterprise")
                build_opener.assert_not_called()

    def test_invalid_market_urls_are_rejected_before_network_access(self):
        for url in ("http://market.example", "ftp://market.example", "https:///missing-host",
                    "https://user:password@market.example", "https://market.example?query=value",
                    "https://market.example#fragment", "https://market.example:invalid", "https://market.example\n"):
            with self.subTest(url=url):
                self.market_config["url"] = url
                with mock.patch.object(rainbond_release.urllib.request, "build_opener") as build_opener:
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                        rainbond_release.read_market_platform_catalog(self.client, self.market, "enterprise")
                build_opener.assert_not_called()

    def test_catalog_read_errors_never_echo_credentials_or_remote_details(self):
        sensitive_detail = "market-auth-fixture private-body https://market.example"
        errors = [urllib.error.HTTPError("https://market.example", 403, sensitive_detail, {},
                                        io.BytesIO(sensitive_detail.encode())),
                  urllib.error.HTTPError("https://market.example", 302, sensitive_detail,
                                        {"Location": "https://other"}, io.BytesIO()),
                  urllib.error.URLError(sensitive_detail), TimeoutError(sensitive_detail)]
        for error in errors:
            with self.subTest(error_type=type(error).__name__):
                with self.assertRaises(rainbond_release.RainbondError) as caught:
                    self.verify(error=error)
                self.assertEqual(str(caught.exception), "cannot verify fresh market platform plugin catalog")
                self.assertTrue(caught.exception.__suppress_context__)

    def test_every_redirect_is_refused_without_another_request(self):
        for status in (301, 302, 303, 307, 308):
            with self.subTest(status=status):
                response = urllib.response.addinfourl(
                    FakeResponse(b""), {"location": "https://other"}, "https://market.example", status)
                response.msg = "redirect"
                # Exercise the real opener's error/redirect processing, replacing
                # only the HTTPS transport so no network connection is made.
                with mock.patch.object(urllib.request.HTTPSHandler, "https_open", return_value=response) as transport:
                    with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                        rainbond_release.read_market_platform_catalog(self.client, self.market, "enterprise")
                transport.assert_called_once()

    def test_catalog_json_is_bounded_and_validated(self):
        for payload in (b"x" * (2 * 1024 * 1024 + 1), b"not-json", b"\xff", b"[]", b"{}",
                        b'{"plugins": {}}', b'{"plugins": [null]}'):
            with self.subTest(size=len(payload), prefix=payload[:20]):
                with self.assertRaisesRegex(rainbond_release.RainbondError, "cannot verify fresh market"):
                    self.verify(payload=payload)


class ClientTest(unittest.TestCase):
    def test_requires_url_and_token(self):
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.McpClient("", "x")
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.McpClient("http://x", "")

    def test_large_snapshot_preserves_unicode_without_expanding_the_payload(self):
        tool = "rainbond_create_app_version_snapshot"
        content = "数据库集群的配置说明。" * 10000
        arguments = {"share_k8s_resources": [{"kind": "CustomResourceDefinition", "content": content}]}
        opener = mock.Mock(side_effect=FakeServer({tool: {"created": True}}))
        client = rainbond_release.McpClient("http://staging:7071", "unused", opener=opener)

        client.call(tool, arguments)

        request = opener.call_args.args[0]
        self.assertEqual(json.loads(request.data)["params"]["arguments"], arguments)
        self.assertLess(len(request.data), len(content.encode("utf-8")) + 1024)
        self.assertEqual(opener.call_args.kwargs["timeout"], 1500)

    def test_snapshot_timeout_does_not_shorten_explicit_timeouts_or_slow_reads(self):
        for tool, configured, expected in [
            ("rainbond_create_app_version_snapshot", 1800, 1800),
            ("rainbond_list_app_version_snapshots", 150, 150),
        ]:
            with self.subTest(tool=tool):
                opener = mock.Mock(side_effect=FakeServer({tool: {}}))
                client = rainbond_release.McpClient(
                    "http://staging:7071", "unused", opener=opener, timeout=configured,
                )
                client.call(tool, {})
                self.assertEqual(opener.call_args.kwargs["timeout"], expected)


class PluginReadRetryTest(unittest.TestCase):
    tool = "rainbond_list_platform_plugins"
    running = {"items": [{"plugin_id": "rainbond-observability", "installed": True, "status": "RUNNING"}]}

    def client(self, server):
        return rainbond_release.McpClient("http://staging:7071", "unused", opener=server)

    def wait(self, server, clock, deadline=25):
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            return rainbond_release.wait_for_plugin(
                self.client(server), "rainbond", "rainbond-observability", deadline, sleep=clock.sleep,
            )

    def test_persistent_retryable_503_stops_at_deadline(self):
        server = FakeServer({self.tool: ToolError(503, True)})
        clock = FakeClock()
        with self.assertRaisesRegex(rainbond_release.RainbondError, "not RUNNING"):
            self.wait(server, clock)
        self.assertEqual(len(server.calls), 3)
        self.assertEqual(clock.sleeps, [10, 10, 5])
        self.assertEqual(clock.now, 25)

    def test_nonretryable_tool_errors_stop_immediately(self):
        for status, retryable in [(400, True), (401, True), (403, True), (404, True),
                                  (503, False), (503, None)]:
            with self.subTest(status=status, retryable=retryable):
                server = FakeServer({self.tool: [ToolError(status, retryable), self.running]})
                clock = FakeClock()
                with self.assertRaises(rainbond_release.RainbondError):
                    self.wait(server, clock)
                self.assertEqual(len(server.calls), 1)
                self.assertEqual(clock.sleeps, [])

    def test_clear_transport_failures_can_recover(self):
        errors = [urllib.error.URLError(TimeoutError()), urllib.error.URLError(ConnectionResetError()),
                  TimeoutError(), ConnectionResetError()]
        for error in errors:
            with self.subTest(error=type(error).__name__):
                server = FakeServer({self.tool: [error, self.running]})
                clock = FakeClock()
                self.assertEqual(self.wait(server, clock)["status"], "RUNNING")
                self.assertEqual(len(server.calls), 2)
                self.assertEqual(clock.sleeps, [10])

    def test_tls_and_unclassified_transport_errors_are_not_retried(self):
        errors = [urllib.error.URLError(ssl.SSLCertVerificationError()),
                  urllib.error.URLError("unclassified transport failure")]
        for error in errors:
            with self.subTest(error=type(error.reason).__name__):
                server = FakeServer({self.tool: [error, self.running]})
                clock = FakeClock()
                with self.assertRaises(rainbond_release.RainbondError):
                    self.wait(server, clock)
                self.assertEqual(len(server.calls), 1)
                self.assertEqual(clock.sleeps, [])

    def test_retryable_tool_error_in_text_content_can_recover(self):
        payload = {"result": {"isError": True, "content": [
            {"type": "text", "text": json.dumps(ToolError(503, True).data)}]}}
        opener = mock.Mock(side_effect=[FakeResponse(json.dumps(payload).encode()),
                                       FakeResponse(json.dumps({"result": {"structuredContent": self.running}}).encode())])
        clock = FakeClock()
        with mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            item = rainbond_release.wait_for_plugin(
                self.client(opener), "rainbond", "rainbond-observability", 25, sleep=clock.sleep,
            )
        self.assertEqual(item["status"], "RUNNING")
        self.assertEqual(opener.call_count, 2)

    def test_unstructured_error_content_is_not_retried(self):
        payload = {"result": {"isError": True, "content": [{"type": "text", "text": "unclassified failure"}]}}
        opener = mock.Mock(return_value=FakeResponse(json.dumps(payload).encode()))
        clock = FakeClock()
        with self.assertRaises(rainbond_release.RainbondError):
            rainbond_release.wait_for_plugin(
                self.client(opener), "rainbond", "rainbond-observability", 25, sleep=clock.sleep,
            )
        self.assertEqual(opener.call_count, 1)
        self.assertEqual(clock.sleeps, [])

    def test_transient_http_read_can_recover(self):
        for status in (502, 503, 504):
            with self.subTest(status=status):
                error = urllib.error.HTTPError("http://staging", status, "unavailable", {}, io.BytesIO(b"unavailable"))
                server = FakeServer({self.tool: [error, self.running]})
                clock = FakeClock()
                self.assertEqual(self.wait(server, clock)["status"], "RUNNING")
                self.assertEqual(len(server.calls), 2)

    def test_http_client_errors_are_not_retried(self):
        for status in (400, 401, 403):
            with self.subTest(status=status):
                error = urllib.error.HTTPError("http://staging", status, "rejected", {}, io.BytesIO(b"rejected"))
                server = FakeServer({self.tool: [error, self.running]})
                clock = FakeClock()
                with self.assertRaises(rainbond_release.RainbondError):
                    self.wait(server, clock)
                self.assertEqual(len(server.calls), 1)
                self.assertEqual(clock.sleeps, [])

    def test_client_never_replays_snapshot_or_publish_writes(self):
        for tool in ("rainbond_create_app_version_snapshot", "rainbond_complete_app_share"):
            with self.subTest(tool=tool):
                server = FakeServer({tool: [ToolError(503, True), {"created": True}]})
                with self.assertRaises(rainbond_release.RainbondError):
                    self.client(server).call(tool, {})
                self.assertEqual(len(server.calls), 1)


if __name__ == "__main__":
    unittest.main()
