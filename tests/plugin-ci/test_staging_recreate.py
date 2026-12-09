import json
import os
import unittest
from unittest import mock

from test_rainbond_release import FakeClock, FakeServer, TARGETS, happy_answers, health, rainbond_release


class StagingRecreateTest(unittest.TestCase):
    plugin = "rainbond-observability"
    plan = {"backend": "reg/backend:2.3.0", "frontend": "reg/frontend:2.3.0"}

    def target(self, **updates):
        return {**TARGETS[self.plugin], "staging_recreate_components": ["backend"], **updates}

    def run_stage(self, server, target=None, plan=None, clock=None, timeout=25, architecture="amd64"):
        target = target if target is not None else self.target()
        clock = clock or FakeClock()
        with mock.patch.dict(os.environ, {
                "RELEASE_ARCHITECTURE": architecture,
                "PLUGIN_STAGING_TARGETS": json.dumps({self.plugin: target}),
        }, clear=True), mock.patch.object(rainbond_release.time, "monotonic", side_effect=lambda: clock.now):
            return rainbond_release.deploy_staging(
                rainbond_release.McpClient("http://staging", "unused", opener=server),
                self.plugin, "2.3.0", self.plan if plan is None else plan,
                timeout=timeout, sleep=clock.sleep)

    def answers(self):
        answers = happy_answers()
        detail = {"service_id": "svc-backend", "app_id": 12, "arch": "amd64",
                  "service_source": "docker_image", "build_upgrade": True, "status": "running"}
        answers["rainbond_get_component_detail"] = [
            detail, {**detail, "service_id": "svc-frontend"}, detail, {**detail, "status": "closed"}]
        answers["rainbond_get_app_health_overview"] = [
            health("svc-backend", "svc-frontend"),
            {"components": [{"service_id": "svc-backend", "status": "closed"}]},
            health("svc-backend", "svc-frontend"),
        ]
        answers["rainbond_operate_app"] = {"event_ids": [{"service_id": "svc-backend", "event_id": "stop-backend"}]}
        answers["rainbond_get_component_pods"] = {"total": 0, "items": []}
        answers["rainbond_wait_for_build_completion"] = {"status": "success"}
        answers["rainbond_list_platform_plugins"] = {"items": [{
            "plugin_id": self.plugin, "installed": True, "status": "RUNNING"}]}
        return answers

    def assert_no_deploy(self, server):
        self.assertFalse({"rainbond_change_component_image", "rainbond_manage_component_envs",
                          "rainbond_build_component", "rainbond_create_app_version_snapshot"}
                         & {name for name, _ in server.calls})

    def test_invalid_opt_in_is_rejected_without_remote_calls(self):
        for roles in (None, False, "backend", {}, [], [None], [{}], [""], ["unknown"], ["backend", "backend"]):
            with self.subTest(roles=roles):
                server = FakeServer({})
                with self.assertRaisesRegex(rainbond_release.RainbondError, "staging_recreate_components"):
                    self.run_stage(server, self.target(staging_recreate_components=roles))
                self.assertEqual(server.calls, [])

    def test_absent_opt_in_preserves_existing_flow(self):
        server = FakeServer(happy_answers())
        self.assertEqual(self.run_stage(server, TARGETS[self.plugin]), 99)
        self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])
        self.assertNotIn("rainbond_get_component_pods", [name for name, _ in server.calls])

    def test_non_direct_roles_are_rejected_before_remote_calls(self):
        cases = [
            (self.target(), {"frontend": "f"}),
            (self.target(), [{"component": "backend", "image": "b", "deploy": False},
                             {"component": "frontend", "image": "f"}]),
            (self.target(), [{"component": "scanner", "image": "s",
                              "env": {"component": "backend", "name": "SCANNER_IMAGE"}}]),
            (self.target(staging_build_only_components=["backend"]), self.plan),
            (self.target(components={"backend": "svc-backend", "frontend": "svc-backend"}), self.plan),
            (self.target(), [{"component": "backend", "image": "b"}, {"component": "backend", "image": "b2"}]),
        ]
        for target, plan in cases:
            with self.subTest(target=target, plan=plan):
                server = FakeServer({})
                with self.assertRaisesRegex(rainbond_release.RainbondError, "recreate"):
                    self.run_stage(server, target, plan)
                self.assertEqual(server.calls, [])

    def test_selected_component_stops_once_and_proves_closed_before_any_deploy(self):
        server = FakeServer(self.answers())
        self.assertEqual(self.run_stage(server), 99)
        operations = [args for name, args in server.calls if name == "rainbond_operate_app"]
        self.assertEqual(operations, [{"team_name": "plugins", "region_name": "rainbond", "app_id": 12,
                                       "action": "stop", "service_ids": ["svc-backend"]}])
        names = [name for name, _ in server.calls]
        self.assertLess(names.index("rainbond_operate_app"), names.index("rainbond_get_component_pods"))
        self.assertLess(names.index("rainbond_get_component_pods"), names.index("rainbond_change_component_image"))
        self.assertEqual([args["service_id"] for name, args in server.calls if name == "rainbond_build_component"],
                         ["svc-backend", "svc-frontend"])
        self.assertEqual(names[-1], "rainbond_create_app_version_snapshot")

    def test_two_selected_components_stop_in_one_batch_before_both_builds(self):
        answers = self.answers()
        details = answers["rainbond_get_component_detail"]
        details.insert(3, {**details[2], "service_id": "svc-frontend"})
        details.append({**details[-1], "service_id": "svc-frontend"})
        answers["rainbond_get_app_health_overview"][1]["components"].append({
            "service_id": "svc-frontend", "status": "closed"})
        answers["rainbond_operate_app"]["event_ids"].append({
            "service_id": "svc-frontend", "event_id": "stop-frontend"})
        server = FakeServer(answers)
        target = self.target(staging_recreate_components=["backend", "frontend"])
        self.assertEqual(self.run_stage(server, target), 99)
        operations = [args for name, args in server.calls if name == "rainbond_operate_app"]
        self.assertEqual(len(operations), 1)
        self.assertEqual(operations[0]["service_ids"], ["svc-backend", "svc-frontend"])
        names = [name for name, _ in server.calls]
        pod_indices = [i for i, name in enumerate(names) if name == "rainbond_get_component_pods"]
        self.assertEqual(len(pod_indices), 2)
        self.assertLess(max(pod_indices), names.index("rainbond_build_component"))

    def test_health_read_errors_and_unknown_post_stop_state_fail_safely(self):
        for proof in (None, {}, Exception("PRIVATE_SOURCE_DATA"),
                      {"components": [{"service_id": "svc-backend", "status": "unknown"}]},
                      {"components": [{"service_id": "svc-backend"}]}):
            with self.subTest(proof=proof):
                answers = self.answers()
                answers["rainbond_get_app_health_overview"][1] = proof
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError) as error:
                    self.run_stage(server)
                self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)
                self.assert_no_deploy(server)

    def test_pre_stop_state_disagreement_is_rejected(self):
        answers = self.answers()
        answers["rainbond_get_component_detail"][2]["status"] = "stopping"
        server = FakeServer(answers)
        with self.assertRaisesRegex(rainbond_release.RainbondError, "disagree"):
            self.run_stage(server)
        self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])
        self.assert_no_deploy(server)

    def test_proof_that_arrives_after_original_deadline_does_not_allow_deploy(self):
        clock = FakeClock()
        server = FakeServer(self.answers())

        def late_proof(request, timeout=None):
            result = server(request, timeout=timeout)
            if json.loads(request.data)["params"]["name"] == "rainbond_get_component_pods":
                clock.now = 26
            return result

        with self.assertRaisesRegex(rainbond_release.RainbondError, "time"):
            self.run_stage(late_proof, clock=clock)
        self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)
        self.assert_no_deploy(server)

    def test_arm_keeps_architecture_checks_and_snapshot_flow(self):
        answers = self.answers()
        answers["rainbond_get_component_detail"] = [
            {**detail, "arch": "arm64"} for detail in answers["rainbond_get_component_detail"]]
        answers["rainbond_get_app_version_snapshot_detail"] = {"detail": {"template": {
            "arch": "arm64", "apps": [{"arch": "arm64"}]}}}
        server = FakeServer(answers)
        target = self.target(arch="arm64", market={"arch": "arm64"})
        self.assertEqual(self.run_stage(server, target, architecture="arm64"), 99)

    def test_missing_membership_or_identity_blocks_stop(self):
        for proof in ({"components": []}, {"components": [{"service_id": "svc-other", "status": "running"}]},
                      {"components": [{"service_id": "svc-backend", "status": "running"}] * 2}):
            with self.subTest(proof=proof):
                answers = self.answers()
                answers["rainbond_get_app_health_overview"] = proof
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError):
                    self.run_stage(server)
                self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])
                self.assert_no_deploy(server)

    def test_invalid_pre_stop_details_block_stop_without_printing_payload(self):
        for update in ({"service_id": "other"}, {"app_id": 99}, {"build_upgrade": False},
                       {"build_upgrade": None}, {"status": "unknown"}, {"status": None},
                       {"status": "PRIVATE_SOURCE_DATA"}):
            with self.subTest(update=update):
                answers = self.answers()
                answers["rainbond_get_component_detail"][2].update(update)
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError) as error:
                    self.run_stage(server)
                self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])
                self.assert_no_deploy(server)

    def test_stop_error_or_bad_receipt_never_replays_or_deploys(self):
        for receipt in (Exception("PRIVATE_SOURCE_DATA"), None, {}, {"event_ids": []},
                        {"event_ids": [{"service_id": "svc-frontend", "event_id": "wrong"}]},
                        {"event_ids": [{"service_id": "svc-backend", "event_id": ""}]},
                        {"event_ids": [{"service_id": "svc-backend", "event_id": "stop"}] * 2}):
            with self.subTest(receipt=receipt):
                answers = self.answers()
                answers["rainbond_operate_app"] = receipt
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError) as error:
                    self.run_stage(server)
                self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)
                self.assert_no_deploy(server)

    def test_unknown_or_unavailable_pod_proof_fails_closed(self):
        for pods in (None, {}, {"total": False, "items": []}, {"total": "0", "items": []},
                     {"total": 0, "items": None}, {"total": 0, "items": [{}]},
                     Exception("PRIVATE_SOURCE_DATA")):
            with self.subTest(pods=pods):
                answers = self.answers()
                answers["rainbond_get_component_pods"] = pods
                server = FakeServer(answers)
                with self.assertRaises(rainbond_release.RainbondError) as error:
                    self.run_stage(server)
                self.assertNotIn("PRIVATE_SOURCE_DATA", str(error.exception))
                self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)
                self.assert_no_deploy(server)

    def test_nonzero_pods_poll_without_replaying_stop_then_deploy(self):
        answers = self.answers()
        answers["rainbond_get_component_pods"] = [{"total": 1, "items": [{}]}, {"total": 0, "items": []}]
        answers["rainbond_get_app_health_overview"].insert(2, answers["rainbond_get_app_health_overview"][1])
        server = FakeServer(answers)
        clock = FakeClock()
        self.assertEqual(self.run_stage(server, clock=clock), 99)
        self.assertEqual(clock.sleeps, [10])
        self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)

    def test_zero_pods_without_both_closed_states_never_deploys(self):
        for detail_status in ("running", "stopping"):
            with self.subTest(detail_status=detail_status):
                answers = self.answers()
                answers["rainbond_get_component_detail"][-1]["status"] = detail_status
                server = FakeServer(answers)
                clock = FakeClock()
                with self.assertRaisesRegex(rainbond_release.RainbondError, "time"):
                    self.run_stage(server, clock=clock)
                self.assertEqual(clock.now, 25)
                self.assertEqual([name for name, _ in server.calls].count("rainbond_operate_app"), 1)
                self.assert_no_deploy(server)

    def test_expired_original_deadline_prevents_stop(self):
        server = FakeServer(self.answers())
        with self.assertRaisesRegex(rainbond_release.RainbondError, "time"):
            self.run_stage(server, timeout=0)
        self.assertNotIn("rainbond_operate_app", [name for name, _ in server.calls])
        self.assert_no_deploy(server)
