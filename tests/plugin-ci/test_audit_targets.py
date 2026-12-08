import importlib.util
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[2] / "scripts/plugin-ci"
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("audit_targets", SCRIPTS / "audit_targets.py")
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


def target(arch="arm64"):
    return {"arch": arch, "team_name": "plugins", "region_name": "rainbond", "app_id": 12,
            "components": {"backend": "backend-id", "frontend": "ui-id"},
            "platform_plugin_id": "platform-example", "market": {"arch": arch, "market_id": 1,
            "market_name": "Market", "store_app_id": "model-id", "app_name": "Example"}}


class Client:
    def __init__(self):
        self.calls = []
        self.platform = [{"plugin_id": "platform-example", "installed": True, "status": "RUNNING",
                          "app_id": 12, "team_name": "plugins", "plugin_type": "JSInject",
                          "installed_version": "1.0", "latest_version": "2.0.1",
                          "unrequested_secret": "secret-sentinel"}]
        self.health = {"app_status": "running", "components": [
            {"service_id": "backend-id", "service_cname": "API", "status": "running"},
            {"service_id": "ui-id", "service_cname": "UI", "status": "running"},
            {"service_id": "mysql-id", "service_cname": "MySQL", "status": "running"}]}
        self.fail = set()

    def call(self, name, args):
        self.calls.append((name, args))
        if name in self.fail:
            raise audit.RainbondError("temporarily unavailable")
        if name == "rainbond_list_platform_plugins":
            return {"items": self.platform}
        if name == "rainbond_get_app_health_overview":
            return self.health
        if name == "rainbond_get_component_build_source":
            return {"build_source": {"image": "registry.example/plugin:2.0.1", "arch": "arm64",
                    "service_source": "docker_image", "app_version": "1.0",
                    "username": "secret-sentinel", "build_env_dict": {"PASSWORD": "secret-sentinel"}}}
        raise AssertionError(f"unexpected or mutable tool: {name}")


class AuditTargetsTests(unittest.TestCase):
    def run_audit(self, client=None, targets=None, architecture="arm64"):
        client = client or Client()
        targets = {"example": target()} if targets is None else targets
        with patch.object(audit, "resolve_market_name", return_value="Market"), \
                patch.object(audit, "market_versions", return_value=["1.0", "2.0", "2.0.1"]):
            return audit.audit_targets(client, targets, ["example"], architecture)

    def test_reads_real_components_including_dependencies_without_retaining_secrets(self):
        client = Client()
        result = self.run_audit(client)
        row = result["plugins"][0]
        self.assertTrue(result["read_only"])
        self.assertEqual(row["status"], "checked")
        self.assertEqual(row["market"]["highest_version"], "2.0.1")
        self.assertEqual(row["platform_plugin_id"], "platform-example")
        self.assertEqual(row["components"][0]["roles"], ["backend"])
        self.assertEqual(row["components"][2]["roles"], [])
        self.assertEqual(row["components"][2]["name"], "MySQL")
        self.assertNotIn("secret-sentinel", json.dumps(result))
        self.assertNotIn("build_env_dict", json.dumps(result))
        self.assertEqual(len([name for name, _ in client.calls if name == "rainbond_get_component_build_source"]), 3)

    def test_missing_arm_mapping_is_not_inferred_from_x86(self):
        client = Client()
        self.assertEqual(self.run_audit(client, {})["plugins"][0]["status"], "not_configured")
        self.assertEqual(client.calls, [])
        self.assertEqual(self.run_audit(client, {"example": target("amd64")})["plugins"][0]["status"], "architecture_mismatch")
        self.assertEqual(client.calls, [])

    def test_unavailable_inventory_is_not_absence(self):
        client = Client()
        client.fail.add("rainbond_list_platform_plugins")
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["platform_inventory"], "unavailable")
        self.assertNotIn("platform_binding", row["checks"])
        self.assertEqual(row["status"], "review_required")

    def test_unavailable_health_does_not_claim_a_missing_component(self):
        client = Client()
        client.fail.add("rainbond_get_app_health_overview")
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["component_mapping"], "unverified")
        self.assertEqual(row["components"], [])

    def test_unavailable_image_sources_cannot_be_checked(self):
        client = Client()
        client.fail.add("rainbond_get_component_build_source")
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["image_sources"], "unavailable")
        self.assertEqual(row["status"], "review_required")

    def test_platform_must_be_installed_and_running(self):
        for installed, status in ((False, "RUNNING"), (True, "UPDATING")):
            client = Client()
            client.platform[0].update(installed=installed, status=status)
            row = self.run_audit(client)["plugins"][0]
            self.assertNotEqual(row["checks"]["platform_state"], "ready")
            self.assertEqual(row["status"], "review_required")

    def test_wrong_application_binding_is_reported(self):
        client = Client()
        client.platform[0]["app_id"] = 99
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["platform_binding"], "mismatch")
        self.assertEqual(row["status"], "review_required")

    def test_stopped_provider_is_reported_even_when_own_images_are_running(self):
        client = Client()
        client.health["components"][2]["status"] = "closed"
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["runtime_state"], "not_running")
        self.assertEqual(row["status"], "review_required")

    def test_malformed_provider_response_is_unavailable(self):
        client = Client()
        client.health["components"] = ["invalid"]
        client.platform = ["invalid"]
        row = self.run_audit(client)["plugins"][0]
        self.assertEqual(row["checks"]["platform_inventory"], "unavailable")
        self.assertEqual(row["checks"]["app_health"], "unavailable")

    def test_image_field_rejects_credentials_and_nested_objects(self):
        for image in ("https://name:secret@registry.example/image", "name:secret@registry.example/image", {"password": "secret"}):
            self.assertIsNone(audit.source_summary({"build_source": {"image": image}}).get("image"))
        digest = "registry.example/image@sha256:" + "a" * 64
        self.assertEqual(audit.source_summary({"build_source": {"image": digest}})["image"], digest)

    def test_version_comparison_accepts_legacy_two_part_versions(self):
        self.assertEqual(audit.highest_version(["3.2.1", "3.3", "bad", None]), "3.3")
        self.assertIsNone(audit.highest_version([None, "bad"]))

    def test_vm_bootstrap_reads_the_console_snapshot_port_map_list(self):
        ports = [{"container_port": 8001, "protocol": "http",
                  "is_inner_service": True, "is_outer_service": True}]

        class SnapshotClient:
            def call(self, name, args):
                if name == "rainbond_list_app_version_snapshots":
                    return {"items": [{"version": "1.0.4", "version_id": 4}]}
                if name == "rainbond_get_app_version_snapshot_detail":
                    return {"detail": {"template": {"apps": [{
                        "service_cname": "virtvnc", "port_map_list": ports, "ports": [],
                    }]}}}
                raise AssertionError(name)

        result = audit.vm_bootstrap_contract(SnapshotClient(), {"app_id": 52}, "1.0.4")
        self.assertEqual(result["components"][0]["ports"], ports)

    def test_vm_bootstrap_uses_matching_snapshot_and_exports_only_public_contract(self):
        class SnapshotClient:
            def call(self, name, args):
                if name == "rainbond_list_app_version_snapshots":
                    return {"items": [{"version": "1.0.2", "version_id": 2}, {"version": "1.0.3", "version_id": 3}]}
                if name == "rainbond_get_app_version_snapshot_detail":
                    self.requested = args["version_id"]
                    role = {"apiVersion": "rbac.authorization.k8s.io/v1", "kind": "ClusterRole", "metadata": {"name": "vm-role", "annotations": {"private": "secret-sentinel"}}, "rules": [{"apiGroups": ["kubevirt.io"], "resources": ["virtualmachines"], "verbs": ["get"]}], "data": {"private": "secret-sentinel"}}
                    return {"detail": {"template": {"arch": ["amd64"], "apps": [{"service_cname": "backend", "deploy_image": "registry.example/vm:1.0.3", "envs": [{"name": "PASSWORD", "value": "secret-sentinel"}], "ports": [{"container_port": 8080, "protocol": "http"}], "k8s_attributes": {"serviceAccountName": "vm-account"}}], "k8s_resources": [{"content": json.dumps(role)}, {"content": {"kind": "Secret", "data": {"private": "secret-sentinel"}}}]}}}
                raise AssertionError(name)
        client = SnapshotClient()
        result = audit.vm_bootstrap_contract(client, {"app_id": 12}, "1.0.3")
        self.assertEqual(client.requested, 3)
        self.assertEqual(result["components"][0]["service_accounts"], ["vm-account"])
        self.assertEqual(result["components"][0]["ports"][0]["container_port"], 8080)
        self.assertEqual(len(result["rbac_resources"]), 1)
        self.assertNotIn("secret-sentinel", json.dumps(result))
        self.assertEqual(audit.vm_bootstrap_contract(client, {}, "9.0")["reason"], "matching_snapshot_missing")


class CleanupReadbackAuditTests(unittest.TestCase):
    enterprise = '9611b20f6780f84365835b79d61edc5a'
    sku = 'faf8ec89d0084572805070961a3a16eb'

    def base_target(self):
        return {**target('amd64'), 'enterprise_id': self.enterprise,
                'require_cleanup_export_validation': True,
                'market': {**target('amd64')['market'], 'store_app_id': self.sku}}

    def probe(self, response=None, error=None):
        from unittest.mock import Mock
        client = Mock()
        if error is not None:
            client.call.side_effect = error
        else:
            client.call.return_value = response
        report = audit.cleanup_export_readback_audit(client, self.base_target())
        client.call.assert_called_once_with('rainbond_query_app_model_versions', {
            'enterprise_id': self.enterprise, 'source': 'local', 'app_model_id': self.sku,
            'page': 1, 'page_size': 100})
        return report

    def test_success_exposes_only_parent_and_row_count_not_prepared_evidence(self):
        response = {'enterprise_id': self.enterprise, 'source': 'local',
                    'app_model': {'app_id': self.sku, 'private': 'secret-marker'},
                    'items': [{'app_template': 'secret-marker', 'version': 'secret-marker'}]}
        self.assertEqual(self.probe(response), {'read_available': True, 'parent_exists': True, 'row_count': 1})
        response['items'] = []
        self.assertEqual(self.probe(response)['row_count'], 0)

    def test_exact_known_domain_messages_are_classified_without_exposing_bodies(self):
        cases = [('未找到该应用', 'parent_model_missing'), ('invalid enterprise_id', 'invalid_enterprise_id'),
                 ('invalid app_model_id', 'invalid_app_model_id'), ('invalid source', 'invalid_source'),
                 ('invalid pagination', 'invalid_pagination')]
        for message, expected in cases:
            error = audit.RainbondError('rainbond_query_app_model_versions: ' + json.dumps({
                'status_code': 400, 'error_code': 400, 'msg': message, 'details': 'secret-marker'}), status_code=400)
            with self.subTest(expected=expected):
                report = self.probe(error=error)
                self.assertEqual(report['classification'], expected)
                self.assertEqual(report['status_code'], 400)
                self.assertEqual(report['domain_error_code'], 400)
                self.assertEqual(report['status_source'], 'tool')
                self.assertNotIn('secret-marker', json.dumps(report))

    def test_transport_and_jsonrpc_failures_keep_only_safe_codes(self):
        for body, status, classification, domain in (
                ({'code': 400, 'msg': '未找到该应用', 'private': 'secret-marker'}, 400, 'parent_model_missing', 400),
                ({'detail': 'Invalid JSON-RPC payload.', 'private': 'secret-marker'}, 400, 'rpc_payload_invalid', None),
                ({'detail': 'Mcp-Session-Id header is required.'}, 400, 'mcp_session_required', None),
                ({'code': 403, 'msg': 'secret-marker'}, 403, 'permission_denied', 403)):
            error = audit.RainbondError('rainbond_query_app_model_versions: HTTP ' + str(status) + ': ' + json.dumps(body), status_code=status)
            report = self.probe(error=error)
            self.assertEqual(report['classification'], classification)
            self.assertEqual(report['status_source'], 'http')
            self.assertEqual(report['domain_error_code'], domain)
            self.assertNotIn('secret-marker', json.dumps(report))
        error = audit.RainbondError("rainbond_query_app_model_versions: {'code': -32602, 'message': 'secret-marker'}")
        report = self.probe(error=error)
        self.assertEqual(report['classification'], 'rpc_parameters_invalid')
        self.assertEqual(report['rpc_error_code'], -32602)
        self.assertNotIn('secret-marker', json.dumps(report))

    def test_actual_mcp_error_bodies_do_not_escape_the_audit(self):
        import contextlib
        import io
        import urllib.error
        from unittest.mock import Mock
        from test_rainbond_release import FakeServer, ToolError
        tool_error = ToolError(400, False)
        tool_error.data.update(error_code=400, msg='未找到该应用', private='secret-marker')
        http_error = urllib.error.HTTPError('http://publisher', 400, 'secret-marker', {}, io.BytesIO(
            json.dumps({'code': 400, 'msg': '未找到该应用', 'private': 'secret-marker'}).encode()))
        for opener, origin in ((FakeServer({'rainbond_query_app_model_versions': tool_error}), 'tool'),
                               (Mock(side_effect=http_error), 'http')):
            client = audit.McpClient('http://publisher', 'unused', opener=opener)
            output = io.StringIO()
            with contextlib.redirect_stderr(output), contextlib.redirect_stdout(output):
                report = audit.cleanup_export_readback_audit(client, self.base_target())
            self.assertEqual(report['classification'], 'parent_model_missing')
            self.assertEqual(report['status_source'], origin)
            self.assertNotIn('secret-marker', json.dumps(report) + output.getvalue())
        http_error.close()

    def test_unknown_malformed_or_truncated_errors_never_guess_missing_parent(self):
        for text in ('secret-marker',
                     'rainbond_query_app_model_versions: {"status_code":400,"error_code":400,"msg":"secret-marker"}',
                     'rainbond_query_app_model_versions: {"status_code":400,"msg":"未找到该应用 secret-marker"}',
                     'rainbond_query_app_model_versions: {"error_code":400,"msg":"未找到该应用",',
                     'rainbond_query_app_model_versions: HTTP 400: secret-marker',
                     'rainbond_query_app_model_versions: {"error_code":"secret-marker"}',
                     'rainbond_query_app_model_versions: HTTP 400: {"detail":{"private":"secret-marker"}}',
                     'rainbond_query_app_model_versions: {"status_code":400,"error_code":400,"msg":"secret-marker","msg":"未找到该应用"}'):
            report = self.probe(error=audit.RainbondError(text, status_code=400))
            self.assertEqual(report['classification'], 'unknown')
            self.assertNotIn('secret-marker', json.dumps(report))

    def test_conflicting_or_unrecognized_domain_codes_are_unknown(self):
        for prefix, body in (
                ('HTTP 400: ', {'status_code': 403, 'error_code': 400, 'msg': '未找到该应用'}),
                ('', {'status_code': 400, 'error_code': 400, 'code': 403, 'msg': '未找到该应用'}),
                ('', {'status_code': 400, 'error_code': 10411, 'msg': '未找到该应用'})):
            error = audit.RainbondError('rainbond_query_app_model_versions: ' + prefix + json.dumps(body), status_code=400)
            self.assertEqual(self.probe(error=error)['classification'], 'unknown')

    def test_malformed_success_remains_unavailable_without_retaining_data(self):
        for response in (None, {}, {'items': []}, {'app_model': None, 'items': []},
                         {'enterprise_id': self.enterprise, 'source': 'local',
                          'app_model': {'app_id': 'secret-marker'}, 'items': []}):
            report = self.probe(response)
            self.assertFalse(report['read_available'])
            self.assertEqual(report['classification'], 'response_invalid')
            self.assertNotIn('secret-marker', json.dumps(report))

    def test_probe_is_base_opt_in_only_and_audit_never_logs_private_error(self):
        import contextlib
        import io
        for plugin, enabled, expected_calls in (('rainbond-enterprise-base', True, 1),
                                                ('rainbond-enterprise-base', False, 0),
                                                ('rainbond-enterprise-logs', True, 0)):
            config = {**self.base_target(), 'require_cleanup_export_validation': enabled}
            client = Client()
            error = audit.RainbondError('rainbond_query_app_model_versions: ' + json.dumps({
                'status_code': 400, 'error_code': 400, 'msg': '未找到该应用', 'details': 'secret-marker'}), status_code=400)
            original_call = client.call
            def call(name, args):
                if name == 'rainbond_query_app_model_versions':
                    client.calls.append((name, args))
                    raise error
                return original_call(name, args)
            client.call = call
            output = io.StringIO()
            with patch.object(audit, 'resolve_market_name', return_value='Market'), \
                    patch.object(audit, 'market_versions', return_value=['4.0.4']), \
                    contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                report = audit.audit_targets(client, {plugin: config}, [plugin], 'amd64')
            self.assertEqual(len([name for name, _ in client.calls if name == 'rainbond_query_app_model_versions']), expected_calls)
            self.assertNotIn('secret-marker', json.dumps(report) + output.getvalue())
            self.assertTrue(all(name in {'rainbond_query_app_model_versions', 'rainbond_list_platform_plugins',
                                        'rainbond_get_app_health_overview', 'rainbond_get_component_build_source'}
                                for name, _ in client.calls))
            if expected_calls:
                self.assertEqual(report['plugins'][0]['cleanup_export_readback']['classification'], 'parent_model_missing')
                self.assertEqual(report['plugins'][0]['status'], 'review_required')


if __name__ == "__main__":
    unittest.main()
