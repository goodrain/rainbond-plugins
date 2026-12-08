"""Receipt preference, denial and unknown-write recovery without online calls."""
import copy
import io
import json
import unittest
from contextlib import redirect_stderr
from unittest import mock

from test_cleanup_export_guard import TARGET, CONFIG, PLUGIN, frozen_template, prepared_template, row, result
import rainbond_release as release


def receipt():
    return {"prepared_export_supported": True, "prepared_export_available": True,
            "prepared_export_status": "available", "prepared_export_version": row()}


class ReceiptVerificationTests(unittest.TestCase):
    def verify(self, response, answers=None, unknown=False):
        client = mock.Mock()
        client.call.return_value = result() if answers is None else answers
        release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                               submit_result=response, recover_unknown=unknown)
        return client

    def test_available_submit_receipt_uses_actual_row_without_parent_lookup(self):
        response = {"submitted": True, **receipt()}
        before = copy.deepcopy(response)
        client = self.verify(response)
        self.assertEqual(response, before)
        client.call.assert_not_called()

    def test_old_submit_can_use_new_owner_get_receipt(self):
        client = self.verify({"submitted": True}, receipt())
        client.call.assert_called_once_with("rainbond_get_app_share_record", {
            "team_name": TARGET["team_name"], "region_name": TARGET["region_name"],
            "app_id": 89, "record_id": 73})

    def test_only_old_server_without_any_support_fields_uses_legacy_positive_evidence(self):
        client = mock.Mock()
        client.call.side_effect = [{"record": {"ID": 73}}, result()]
        release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                               submit_result={"submitted": True})
        self.assertEqual([call.args[0] for call in client.call.call_args_list],
                         ["rainbond_get_app_share_record", "rainbond_query_app_model_versions"])

    def test_explicit_refusal_or_malformed_support_never_falls_back(self):
        answers = [{"prepared_export_supported": False}, {"prepared_export_available": False},
                   {**receipt(), "prepared_export_available": False},
                   {**receipt(), "prepared_export_status": "unavailable", "prepared_export_reason": "private-marker"},
                   {**receipt(), "prepared_export_version": None}, {**receipt(), "prepared_export_supported": "true"}]
        for answer in answers:
            with self.subTest(keys=sorted(answer)):
                client = mock.Mock()
                with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED"):
                    release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                                           submit_result={"submitted": True, **answer})
                client.call.assert_not_called()

    def test_get_explicit_denial_error_or_no_positive_evidence_stops(self):
        for answer in ({"prepared_export_supported": True, "prepared_export_available": False},
                       release.RainbondError("private-marker")):
            client = mock.Mock()
            if isinstance(answer, Exception):
                client.call.side_effect = answer
            else:
                client.call.return_value = answer
            with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED") as error:
                release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                                       submit_result={"submitted": True})
            self.assertNotIn("private-marker", str(error.exception))
            self.assertEqual(client.call.call_count, 1)

    def test_unknown_write_only_recovers_from_new_actual_owner_get_receipt(self):
        client = self.verify(None, receipt(), unknown=True)
        self.assertEqual(client.call.call_count, 1)
        client = mock.Mock()
        client.call.return_value = {"record": {"ID": 73}}
        with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED"):
            release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                                   recover_unknown=True)
        self.assertEqual(client.call.call_count, 1)

    def test_submitted_false_is_not_success(self):
        for response in (None, [], {}, {"submitted": False, **receipt()}, {"submitted": "true", **receipt()}):
            client = mock.Mock()
            with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED"):
                release.verify_cleanup_prepared_export(client, TARGET, "4.0.5", 73, frozen_template(), CONFIG,
                                                       submit_result=response, require_submit=True)
            client.call.assert_not_called()

    def test_same_row_and_template_guard_rejects_all_receipt_identity_or_runtime_mutations(self):
        for field, value in (("record_id", 72), ("version", "4.0.4"), ("enterprise_id", "other"),
                             ("share_team", "other"), ("group_id", 90), ("scope", "local"), ("source", "cloud"),
                             ("app_id", "other"), ("is_complete", True), ("arch", "arm64"),
                             ("region_name", "other")):
            with self.subTest(field=field):
                response = {"submitted": True, **receipt()}
                response["prepared_export_version"][field] = value
                with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED"):
                    self.verify(response)
        for mutate in (lambda t: t["platform_plugin"].update(cleanup_installation_protocol=0),
                       lambda t: t["annotations"].clear(),
                       lambda t: t["apps"][0].update(cmd="private-marker"),
                       lambda t: t["apps"][0]["service_env_map_list"].append({"attr_name": "CLEANUP_PRIVATE", "attr_value": "private-marker"})):
            response = {"submitted": True, **receipt()}
            template = prepared_template()
            mutate(template)
            response["prepared_export_version"]["app_template"] = json.dumps(template)
            output = io.StringIO()
            with redirect_stderr(output), self.assertRaisesRegex(release.RainbondError, "UNVERIFIED") as error:
                self.verify(response)
            self.assertNotIn("private-marker", output.getvalue() + str(error.exception))


class PublishReceiptGateTests(unittest.TestCase):
    def setUp(self):
        self.client = mock.Mock()
        self.submit = {"submitted": True, **receipt()}

        def call(name, args):
            if name == "rainbond_create_app_share_record":
                return {"share_record": {"record_id": 73}}
            if name == "rainbond_submit_app_share_info":
                if isinstance(self.submit, Exception):
                    raise self.submit
                return self.submit
            if name == "rainbond_get_app_share_record":
                return self.recovery
            if name == "rainbond_complete_app_share":
                return {"completed": True}
            return {}
        self.client.call.side_effect = call
        self.recovery = receipt()
        patches = {"load_target": TARGET, "find_snapshot_item": {"version_id": 42, "version": "4.0.5", "app_model_id": "private-snapshot"},
                   "verify_snapshot_architecture": None, "resolve_market_name": "market", "check_version": None,
                   "platform_plugin_config": CONFIG, "cleanup_source_snapshot": frozen_template(),
                   "verify_market_plugin": None}
        for name, value in patches.items():
            patcher = mock.patch.object(release, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(release, "wait_for_share_events")
        self.events = patcher.start()
        self.addCleanup(patcher.stop)

    def publish(self):
        return release.publish(self.client, PLUGIN, "4.0.5")

    def test_real_positive_receipt_precedes_sync_and_complete(self):
        self.assertEqual(self.publish(), {"completed": True})
        self.events.assert_called_once()
        self.assertIn("rainbond_complete_app_share", [c.args[0] for c in self.client.call.call_args_list])
        self.assertNotIn("rainbond_query_app_model_versions", [c.args[0] for c in self.client.call.call_args_list])

    def test_denial_stops_sync_and_complete(self):
        self.submit.update(prepared_export_available=False, prepared_export_status="unavailable")
        with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED"):
            self.publish()
        self.events.assert_not_called()
        self.assertNotIn("rainbond_complete_app_share", [c.args[0] for c in self.client.call.call_args_list])

    def test_unknown_submit_is_not_replayed_and_recovery_requires_new_evidence(self):
        self.submit = release.RainbondError("private-marker", retryable=True)
        self.assertEqual(self.publish(), {"completed": True})
        names = [c.args[0] for c in self.client.call.call_args_list]
        self.assertEqual(names.count("rainbond_submit_app_share_info"), 1)
        self.assertEqual(names.count("rainbond_get_app_share_record"), 1)

    def test_explicit_4xx_or_unclassified_failure_never_recovers_syncs_or_completes(self):
        errors = [release.RainbondError("private-marker", status_code=code, retryable=True)
                  for code in (400, 401, 403, 404, 408, 409, 422, 429)]
        errors.extend([release.RainbondError("private-marker"), RuntimeError("private-marker")])
        for error in errors:
            with self.subTest(status=getattr(error, "status_code", None)):
                self.client.reset_mock()
                self.events.reset_mock()
                self.submit = error
                with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED") as caught:
                    self.publish()
                self.assertNotIn("private-marker", str(caught.exception))
                names = [call.args[0] for call in self.client.call.call_args_list]
                self.assertNotIn("rainbond_get_app_share_record", names)
                self.assertNotIn("rainbond_query_app_model_versions", names)
                self.assertNotIn("rainbond_complete_app_share", names)
                self.events.assert_not_called()

    def test_explicit_5xx_can_only_recover_once_with_actual_receipt(self):
        for code in (500, 502, 503, 504):
            with self.subTest(status=code):
                self.client.reset_mock()
                self.submit = release.RainbondError("private-marker", status_code=code)
                self.assertEqual(self.publish(), {"completed": True})
                names = [call.args[0] for call in self.client.call.call_args_list]
                self.assertEqual(names.count("rainbond_submit_app_share_info"), 1)
                self.assertEqual(names.count("rainbond_get_app_share_record"), 1)

    def test_unknown_submit_with_old_get_cannot_sync_or_complete(self):
        self.submit = release.RainbondError("private-marker", retryable=True)
        self.recovery = {"record": {"ID": 73}}
        with self.assertRaisesRegex(release.RainbondError, "UNVERIFIED") as error:
            self.publish()
        self.assertNotIn("private-marker", str(error.exception))
        self.events.assert_not_called()
        self.assertNotIn("rainbond_complete_app_share", [c.args[0] for c in self.client.call.call_args_list])
