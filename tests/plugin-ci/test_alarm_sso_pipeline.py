import copy
import json
import os
from pathlib import Path
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/plugin-ci'))
import rainbond_release as release  # noqa: E402
from test_alarm_sso_export_guard import CONFIG, TARGET, identity, receipt, source  # noqa: E402


class AlarmPipelineTests(unittest.TestCase):

    def run_publish(self, submitted, readback=None):
        import alarm_sso_release
        target = copy.deepcopy(TARGET)
        target['market'].update(market_id=1, market_name='market', app_name='Alarm')
        calls = []

        def call(name, arguments):
            calls.append(name)
            if name == 'rainbond_create_app_share_record':
                return {'share_record': {'record_id': 73}}
            if name == 'rainbond_submit_app_share_info':
                if isinstance(submitted, Exception):
                    raise submitted
                return submitted
            if name == 'rainbond_get_app_share_record':
                return readback
            if name == 'rainbond_complete_app_share':
                return {'complete': True}
            if name == 'rainbond_giveup_app_share':
                return {}
            raise AssertionError('unexpected call ' + name)

        client = mock.Mock()
        client.call.side_effect = call
        snapshot = {'version_id': 37, 'version': 'next', 'app_model_id': 'private-snapshot'}
        with mock.patch.object(release, 'load_target', return_value=target), mock.patch.object(
                alarm_sso_release, 'read_source_status', return_value=identity()), mock.patch.object(
                    release, 'find_snapshot_item', return_value=snapshot), mock.patch.object(
                        release, 'verify_snapshot_architecture'), mock.patch.object(
                            release, 'verify_snapshot_http_ports'), mock.patch.object(
                                release, 'resolve_market_name',
                                return_value='market'), mock.patch.object(release, 'check_version'), mock.patch.object(
                                    release, 'platform_plugin_config', return_value=CONFIG), mock.patch.object(
                                        release, 'alarm_source_snapshot', return_value=source()), mock.patch.object(
                                            release, 'wait_for_share_events'), mock.patch.object(
                                                release, 'verify_market_plugin'):
            try:
                result = release.publish(client, 'rainbond-enterprise-alarm', 'next')
            except release.RainbondError:
                return (calls, False)
        self.assertTrue(result['complete'])
        return (calls, True)

    def test_publish_checks_actual_receipt_before_any_complete(self):
        calls, completed = self.run_publish({'submitted': True, **receipt()})
        self.assertTrue(completed)
        self.assertEqual(calls.count('rainbond_submit_app_share_info'), 1)
        self.assertEqual(calls[-1], 'rainbond_complete_app_share')
        bad = receipt()
        bad['prepared_export_version']['record_id'] = 72
        calls, completed = self.run_publish({'submitted': True, **bad})
        self.assertFalse(completed)
        self.assertNotIn('rainbond_complete_app_share', calls)
        self.assertNotIn('rainbond_get_app_share_record', calls)

    def test_publish_unknown_submit_reads_once_without_replay(self):
        calls, completed = self.run_publish(release.RainbondError('private-marker', status_code=503), receipt())
        self.assertTrue(completed)
        self.assertEqual(calls.count('rainbond_submit_app_share_info'), 1)
        self.assertEqual(calls.count('rainbond_get_app_share_record'), 1)
        calls, completed = self.run_publish(release.RainbondError('private-marker', status_code=503), {})
        self.assertFalse(completed)
        self.assertEqual(calls.count('rainbond_submit_app_share_info'), 1)
        self.assertNotIn('rainbond_complete_app_share', calls)

    def test_publish_4xx_refusal_does_not_trigger_readback_or_completion(self):
        for status in (403, 404, 408, 429):
            calls, completed = self.run_publish(
                release.RainbondError('private-marker', status_code=status, retryable=True), receipt())
            self.assertFalse(completed)
            self.assertNotIn('rainbond_get_app_share_record', calls)
            self.assertNotIn('rainbond_complete_app_share', calls)

    def test_opt_in_configuration_is_checked_offline_before_any_network(self):
        bad = copy.deepcopy(TARGET)
        bad['alarm_host_sso']['protocol'] = True
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({'rainbond-enterprise-alarm': bad})
                                          }), self.assertRaises(release.RainbondError):
            release.load_target('rainbond-enterprise-alarm')

    def test_owner_preflight_is_before_ports_and_prepare_is_after_stop_before_image(self):
        import alarm_sso_release
        timeline = []
        client = mock.Mock()
        client.call.side_effect = lambda name, arguments: timeline.append(name) or {
            'event_id': 'event'
        } if name in ('rainbond_change_component_image', 'rainbond_build_component') else {}
        plan = [{'component': 'n9e', 'kind': 'backend', 'image': 'registry/n9e:next'}]
        with mock.patch.object(release, 'load_target', return_value=copy.deepcopy(TARGET)), mock.patch.object(
                release, 'verify_component_architectures', return_value={'n9e-service': {
                    'arch': 'amd64'
                }}), mock.patch.object(release, 'verify_component_image_sources'), mock.patch.object(
                    release, 'ensure_staging_http_ports',
                    side_effect=lambda *a: timeline.append('ports') or {}), mock.patch.object(
                        release, 'stop_recreate_components',
                        side_effect=lambda *a: timeline.append('stop')), mock.patch.object(
                            release, 'start_closed_dependencies',
                            return_value=[]), mock.patch.object(release, 'wait_for_event'), mock.patch.object(
                                release, 'wait_for_plugin',
                                return_value={}), mock.patch.object(release, 'wait_for_components'), mock.patch.object(
                                    release, 'find_snapshot', return_value=37), mock.patch.object(
                                        release, 'verify_snapshot_http_ports'), mock.patch.object(
                                            alarm_sso_release,
                                            'read_source_status',
                                            side_effect=lambda *a, **k: timeline.append(
                                                'preflight')), mock.patch.object(
                                                    alarm_sso_release,
                                                    'prepare_source',
                                                    side_effect=lambda *a, **k: timeline.append('sso')) as prepare:
            self.assertEqual(release.deploy_staging(client, 'rainbond-enterprise-alarm', 'next', plan), 37)
        self.assertLess(timeline.index('preflight'), timeline.index('ports'))
        self.assertLess(timeline.index('stop'), timeline.index('sso'))
        self.assertLess(timeline.index('sso'), timeline.index('rainbond_change_component_image'))
        prepare.assert_called_once()

    def test_snapshot_reader_keeps_private_runtime_and_requires_exact_version_identity(self):
        snapshot = {'version_id': 37, 'version': 'next', 'app_model_id': 'private-snapshot'}
        response = {'app_id': 16, 'detail': {'version_id': 37, 'version': 'next', 'template': source()}}
        client = mock.Mock()
        client.call.return_value = response
        result = release.alarm_source_snapshot(client, TARGET, release.staging_context(TARGET), snapshot, 'next')
        self.assertEqual(result, source())
        self.assertTrue(
            any((e['attr_name'].startswith('RAINBOND_SSO_') for e in result['apps'][0]['service_env_map_list'])))
        response['detail']['version'] = 'old'
        with self.assertRaises(release.RainbondError):
            release.alarm_source_snapshot(client, TARGET, release.staging_context(TARGET), snapshot, 'next')

    def test_prepared_receipt_is_verified_before_publish_can_complete(self):
        client = mock.Mock()
        release.verify_alarm_prepared_export(client,
                                             TARGET,
                                             'next',
                                             73,
                                             source(),
                                             CONFIG,
                                             submit_result={
                                                 'submitted': True,
                                                 **receipt()
                                             },
                                             require_submit=True,
                                             source_identity=identity())
        client.call.assert_not_called()
        bad = receipt()
        bad['prepared_export_version']['record_id'] = 72
        with self.assertRaises(release.RainbondError):
            release.verify_alarm_prepared_export(client,
                                                 TARGET,
                                                 'next',
                                                 73,
                                                 source(),
                                                 CONFIG,
                                                 submit_result={
                                                     'submitted': True,
                                                     **bad
                                                 },
                                                 require_submit=True,
                                                 source_identity=identity())
        client.call.assert_not_called()

    def test_unknown_submit_uses_one_owner_get_and_no_write_or_legacy_query(self):
        client = mock.Mock()
        client.call.return_value = receipt()
        release.verify_alarm_prepared_export(client,
                                             TARGET,
                                             'next',
                                             73,
                                             source(),
                                             CONFIG,
                                             recover_unknown=True,
                                             source_identity=identity())
        client.call.assert_called_once_with('rainbond_get_app_share_record', {
            'team_name': 'team',
            'region_name': 'region',
            'app_id': 16,
            'record_id': 73
        })
        client.reset_mock()
        client.call.return_value = {}
        with self.assertRaises(release.RainbondError):
            release.verify_alarm_prepared_export(client,
                                                 TARGET,
                                                 'next',
                                                 73,
                                                 source(),
                                                 CONFIG,
                                                 recover_unknown=True,
                                                 source_identity=identity())
        self.assertEqual(client.call.call_count, 1)


if __name__ == '__main__':
    unittest.main()
