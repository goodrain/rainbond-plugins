"""Architecture-bound Base export verification without environment access."""
import copy
import io
import json
import os
import unittest
from contextlib import redirect_stderr
from unittest import mock

from test_cleanup_export_guard import TARGET, CONFIG, PLUGIN, frozen_template, prepared_template, row, result
from test_rainbond_release import FakeServer
import rainbond_release as release


def target_for(architecture):
    return {**TARGET, 'arch': architecture, 'market': {**TARGET['market'], 'arch': architecture}}


class CleanupExportArchitectureTests(unittest.TestCase):
    def verify(self, target, source, prepared_row, receipt=False):
        client = mock.Mock()
        client.call.return_value = {**result(), 'items': [prepared_row]}
        submitted = ({'submitted': True, 'prepared_export_supported': True,
                      'prepared_export_available': True, 'prepared_export_status': 'available',
                      'prepared_export_version': prepared_row} if receipt else None)
        release.verify_cleanup_prepared_export(client, target, '4.0.5', 73, source, CONFIG,
                                               submit_result=submitted)
        return client

    def test_explicit_amd64_and_arm64_targets_pass_without_mutation(self):
        for architecture in ('amd64', 'arm64'):
            target = target_for(architecture)
            before = copy.deepcopy(target)
            with self.subTest(architecture=architecture), mock.patch.dict(os.environ, {
                    'RELEASE_ARCHITECTURE': architecture,
                    'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target})}, clear=True):
                self.assertEqual(release.load_target(PLUGIN), target)
            self.assertEqual(target, before)

    def test_guarded_targets_require_explicit_supported_matching_architecture(self):
        invalid = (None, '', 'unknown', 'amd64,arm64', 'arm64&amd64', ['amd64'])
        for selected in ('amd64', 'arm64'):
            other = 'arm64' if selected == 'amd64' else 'amd64'
            for value in (*invalid, other):
                for field in ('target', 'market'):
                    for missing in (False, True) if value is None else (False,):
                        target = target_for(selected)
                        binding = target if field == 'target' else target['market']
                        binding['arch'] = value
                        if missing:
                            binding.pop('arch')
                        with self.subTest(selected=selected, value=value, field=field, missing=missing), mock.patch.dict(os.environ, {
                                'RELEASE_ARCHITECTURE': selected,
                                'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target})}, clear=True):
                            with self.assertRaises(release.RainbondError):
                                release.load_target(PLUGIN)

    def test_unguarded_target_retains_legacy_amd64_defaults(self):
        target = copy.deepcopy(TARGET)
        target.pop('arch')
        target['market'].pop('arch')
        target['require_cleanup_export_validation'] = False
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target})}, clear=True):
            self.assertEqual(release.load_target(PLUGIN), target)

    def test_complete_export_and_submit_receipt_pass_for_both_architectures(self):
        for architecture in ('amd64', 'arm64'):
            for receipt in (False, True):
                target, source, prepared_row = target_for(architecture), frozen_template(architecture), row(architecture)
                before = copy.deepcopy((target, source, prepared_row))
                with self.subTest(architecture=architecture, receipt=receipt):
                    client = self.verify(target, source, prepared_row, receipt)
                    if receipt:
                        client.call.assert_not_called()
                    else:
                        client.call.assert_called_once()
                    self.assertEqual((target, source, prepared_row), before)

    def test_every_frozen_and_prepared_architecture_must_match_target(self):
        missing = object()
        for architecture in ('amd64', 'arm64'):
            other = 'arm64' if architecture == 'amd64' else 'amd64'
            for field in ('source', 'source_component', 'template', 'template_component', 'row'):
                for value in (missing, None, '', other, 'unknown', 'amd64,arm64', ['arm64']):
                    for receipt in (False, True):
                        source, template, prepared_row = frozen_template(architecture), prepared_template(architecture), row(architecture)
                        fields = {'source': source, 'source_component': source['apps'][0],
                                  'template': template, 'template_component': template['apps'][0], 'row': prepared_row}
                        if value is missing:
                            fields[field].pop('arch')
                        else:
                            fields[field]['arch'] = value
                        prepared_row['app_template'] = json.dumps(template)
                        with self.subTest(architecture=architecture, field=field, value=repr(value), receipt=receipt):
                            with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                                self.verify(target_for(architecture), source, prepared_row, receipt)

    def test_direct_guard_rejects_missing_or_uniformly_invalid_target_and_evidence(self):
        for value in (None, '', 'unknown', 'amd64,arm64', ['amd64']):
            for missing in (False, True) if value is None else (False,):
                target, source, template, prepared_row = target_for(value), frozen_template(), prepared_template(), row()
                for item in (target, source, source['apps'][0], template, template['apps'][0], prepared_row):
                    if missing:
                        item.pop('arch')
                    else:
                        item['arch'] = value
                prepared_row['app_template'] = json.dumps(template)
                with self.subTest(value=value, missing=missing):
                    with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                        self.verify(target, source, prepared_row)
        target = target_for('amd64')
        target.pop('arch')
        with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
            self.verify(target, frozen_template(), row())

    def test_direct_guard_requires_matching_explicit_market_architecture(self):
        missing = object()
        for architecture in ('amd64', 'arm64'):
            other = 'arm64' if architecture == 'amd64' else 'amd64'
            for value in (missing, None, '', other, 'unknown', 'amd64,arm64', ['arm64']):
                for receipt in (False, True):
                    target = target_for(architecture)
                    if value is missing:
                        target['market'].pop('arch')
                    else:
                        target['market']['arch'] = value
                    with self.subTest(architecture=architecture, value=repr(value), receipt=receipt):
                        with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                            self.verify(target, frozen_template(architecture), row(architecture), receipt)

    def test_direct_template_guard_also_requires_explicit_valid_target_bindings(self):
        from cleanup_export_guard import CleanupExportValidationError, verify_template
        yaml, loader = release.snapshot_yaml()
        for field in ('target', 'market'):
            for value in (None, 'unknown', 'amd64,arm64', ['amd64'], 'arm64'):
                target = target_for('amd64')
                binding = target if field == 'target' else target['market']
                binding['arch'] = value
                with self.subTest(field=field, value=value), self.assertRaises(CleanupExportValidationError):
                    verify_template(prepared_template(), frozen_template(), target, '4.0.5', CONFIG,
                                    lambda raw: yaml.load(raw, Loader=loader))

    def test_arm_retains_identity_protocol_single_runtime_and_portability_guards(self):
        mutations = (
            lambda t: t['apps'][0].update(service_id='other'),
            lambda t: t['platform_plugin'].update(cleanup_installation_protocol=0),
            lambda t: t['apps'].append(copy.deepcopy(t['apps'][0])),
            lambda t: t['apps'][0]['service_env_map_list'].append({'attr_name': 'CLEANUP_PRIVATE', 'attr_value': 'private-marker'}),
            lambda t: t['apps'][0]['component_k8s_attributes'].append({'name': 'nodeName', 'attribute_value': 'private-marker'}),
            lambda t: t['apps'][0]['service_volume_map_list'].append({'volume_name': 'private-marker', 'volume_path': '/registry'}),
        )
        for index, mutate in enumerate(mutations):
            template = prepared_template('arm64')
            mutate(template)
            prepared_row = {**row('arm64'), 'app_template': json.dumps(template)}
            output = io.StringIO()
            with self.subTest(index=index), redirect_stderr(output), \
                    self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED') as error:
                self.verify(target_for('arm64'), frozen_template('arm64'), prepared_row, receipt=True)
            self.assertNotIn('private-marker', output.getvalue() + str(error.exception))

    def test_arm_publish_verifies_export_before_sync_and_complete(self):
        for prepared_architecture in ('arm64', 'amd64', 'unknown', None):
            target, source = target_for('arm64'), frozen_template('arm64')
            answers = {
                'rainbond_list_app_version_snapshots': {'items': [{'version_id': 9, 'version': '4.0.5', 'app_model_id': 'private-snapshot'}]},
                'rainbond_get_app_version_snapshot_detail': {'app_id': 89, 'detail': {'version_id': 9, 'version': '4.0.5', 'template': source}},
                'rainbond_create_app_share_record': {'share_record': {'record_id': 73}},
                'rainbond_submit_app_share_info': {'submitted': True, 'prepared_export_supported': True,
                    'prepared_export_available': True, 'prepared_export_status': 'available',
                    'prepared_export_version': {**row('arm64'), 'arch': prepared_architecture}},
                'rainbond_list_app_share_events': {'event_list': []},
                'rainbond_complete_app_share': {'completed': True},
                'rainbond_giveup_app_share': {'given_up': True},
            }
            server = FakeServer(answers)
            client = release.McpClient('http://existing-publisher', 'unused', opener=server)
            with self.subTest(prepared_architecture=prepared_architecture), mock.patch.dict(os.environ, {
                    'RELEASE_ARCHITECTURE': 'arm64', 'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target})}, clear=True), \
                    mock.patch.object(release, 'check_version'), \
                    mock.patch.object(release, 'platform_plugin_config', return_value=CONFIG), \
                    mock.patch.object(release, 'verify_market_plugin'), redirect_stderr(io.StringIO()):
                if prepared_architecture == 'arm64':
                    self.assertEqual(release.publish(client, PLUGIN, '4.0.5'), {'completed': True})
                else:
                    with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                        release.publish(client, PLUGIN, '4.0.5')
            names = [name for name, _ in server.calls]
            self.assertEqual(names.count('rainbond_submit_app_share_info'), 1)
            if prepared_architecture == 'arm64':
                self.assertLess(names.index('rainbond_submit_app_share_info'), names.index('rainbond_list_app_share_events'))
                self.assertLess(names.index('rainbond_list_app_share_events'), names.index('rainbond_complete_app_share'))
                self.assertNotIn('rainbond_giveup_app_share', names)
            else:
                self.assertNotIn('rainbond_list_app_share_events', names)
                self.assertNotIn('rainbond_complete_app_share', names)
                self.assertEqual(names[-1], 'rainbond_giveup_app_share')


if __name__ == '__main__':
    unittest.main()
