import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/plugin-ci'))
import alarm_sso_export_guard as guard  # noqa: E402

PLUGIN = 'rainbond-enterprise-alarm'
TARGET = {
    'enterprise_id': 'e' * 32,
    'team_name': 'team',
    'region_name': 'region',
    'app_id': 16,
    'arch': 'amd64',
    'components': {
        'n9e': 'n9e-service',
        'frontend': 'ui-service'
    },
    'alarm_host_sso': {
        'protocol': 1,
        'component': 'n9e'
    },
    'market': {
        'arch': 'amd64',
        'store_app_id': 'alarm-sku'
    }
}
CONFIG = {
    'plugin_id': PLUGIN,
    'is_platform_plugin': True,
    'plugin_type': 'JSInject',
    'frontend_component': 'Alarm UI',
    'inject_position': ['Platform']
}


def source():
    apps = []
    for sid, name in [('n9e-service', 'N9e'), ('ui-service', 'Alarm UI')]:
        app = {
            'service_id': sid,
            'service_key': sid,
            'service_cname': name,
            'service_alias': sid,
            'service_region': 'region',
            'tenant_id': 'tenant',
            'arch': 'amd64',
            'deploy_version': 'build',
            'image': 'registry/' + sid + ':next',
            'share_image': 'registry/' + sid + '@sha256:' + 'a' * 64,
            'service_share_uuid': 'old-' + sid,
            'service_image': {
                'image_url': 'source'
            },
            'share_type': 'image',
            'cmd': '',
            'probes': [],
            'memory': 128,
            'port_map_list': [],
            'service_volume_map_list': [],
            'mnt_relation_list': [],
            'component_k8s_attributes': [],
            'service_env_map_list': [{
                'attr_name': 'BUSINESS',
                'attr_value': 'keep'
            }],
            'service_connect_info_map_list': [],
            'dep_service_map_list': []
        }
        if sid == 'n9e-service':
            app['service_env_map_list'] += [{
                'attr_name': key,
                'attr_value': value
            } for key, value in {
                'RAINBOND_SSO_ENABLED': 'true',
                'RAINBOND_SSO_PROTOCOL': '1',
                'RAINBOND_SSO_CONTEXT_URL':
                'http://rbd-app-ui.system.svc.cluster.local:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context',
                'RAINBOND_SSO_ENTERPRISE_ID': 'e' * 32,
                'RAINBOND_SSO_REGION_NAME': 'region',
                'RAINBOND_SSO_REGION_APP_ID': 'region-app'
            }.items()]
        apps.append(app)
    return {
        'group_key': 'private-snapshot',
        'group_version': 'next',
        'arch': 'amd64',
        'apps': apps,
        'annotations': {
            'business.example/setting': 'keep'
        },
        'k8s_resources': [],
        'snapshot_id': 'restore-only',
        'source_component_groups': []
    }


def prepared():
    data = source()
    data.update(group_key='alarm-sku', platform_plugin=copy.deepcopy(CONFIG))
    data['annotations'][guard.PROTOCOL_ANNOTATION] = '1'
    for app in data['apps']:
        app['service_env_map_list'] = [
            item for item in app['service_env_map_list'] if not item['attr_name'].startswith('RAINBOND_SSO_')
        ]
        app['service_share_uuid'] = 'new-' + app['service_id']
        app['service_image'] = {'image_url': 'delivery'}
        app['service_related_plugin_config'] = []
    return data


def receipt():
    row = {
        'ID': 61,
        'record_id': 73,
        'share_user': 17,
        'region_name': None,
        'app_id': 'alarm-sku',
        'version': 'next',
        'group_id': 16,
        'share_team': 'team',
        'enterprise_id': 'e' * 32,
        'source': 'local',
        'scope': 'goodrain',
        'arch': 'amd64',
        'is_complete': False,
        'app_template': json.dumps(prepared())
    }
    return {
        'prepared_export_supported': True,
        'prepared_export_available': True,
        'prepared_export_status': 'available',
        'prepared_export_version': row
    }


def identity():
    return dict(protocol=1,
                phase='prepared',
                binding_matches=True,
                enterprise_id=TARGET['enterprise_id'],
                team_name=TARGET['team_name'],
                region_name=TARGET['region_name'],
                plugin_id=PLUGIN,
                app_id=TARGET['app_id'],
                region_app_id='region-app',
                backend_service_id='n9e-service')


class AlarmFrozenExportTests(unittest.TestCase):

    def verify(self, result=None, original=None):
        return guard.verify_prepared_receipt(receipt() if result is None else result, TARGET, 'next', 73,
                                             source() if original is None else original, CONFIG, json.loads, identity())

    def test_real_record_and_full_runtime_pass_without_mutating_private_snapshot(self):
        original, result = (source(), receipt())
        before = copy.deepcopy((original, result))
        self.assertTrue(self.verify(result, original))
        self.assertEqual((original, result), before)
        self.assertTrue(
            any((item['attr_name'].startswith('RAINBOND_SSO_')
                 for item in original['apps'][0]['service_env_map_list'])))

    def test_receipt_is_required_and_explicit_refusal_has_no_fallback(self):
        for result in ({}, {
                'prepared_export_supported': False
        }, {
                **receipt(), 'prepared_export_available': False
        }, {
                **receipt(), 'prepared_export_reason': 'private-marker'
        }):
            with self.assertRaises(guard.AlarmSSOError):
                self.verify(result)

    def test_foreign_record_or_source_owner_is_rejected(self):
        for key, value in [('record_id', 72), ('group_id', 17), ('share_team', 'foreign'), ('enterprise_id', 'f' * 32),
                           ('is_complete', True), ('arch', 'arm64'), ('scope', 'team'), ('version', 'other')]:
            result = receipt()
            result['prepared_export_version'][key] = value
            with self.assertRaises(guard.AlarmSSOError):
                self.verify(result)

    def test_protocol_source_binding_or_runtime_changes_block_completion(self):
        for edit in ('protocol', 'source-env', 'image', 'args', 'memory', 'drop-component', 'drop-provenance'):
            result = receipt()
            template = prepared()
            if edit == 'protocol':
                template['annotations'][guard.PROTOCOL_ANNOTATION] = True
            elif edit == 'source-env':
                template['apps'][0]['service_env_map_list'].append({
                    'attr_name': 'RAINBOND_SSO_CONTEXT_URL',
                    'attr_value': 'private-marker'
                })
            elif edit == 'image':
                template['apps'][0]['image'] = 'other/software'
            elif edit == 'args':
                template['apps'][0]['cmd'] = 'different'
            elif edit == 'memory':
                template['apps'][0]['memory'] = 256
            elif edit == 'drop-component':
                template['apps'].pop()
            else:
                template.pop('snapshot_id')
            result['prepared_export_version']['app_template'] = json.dumps(template)
            with self.assertRaises(guard.AlarmSSOError) as error:
                self.verify(result)
            self.assertNotIn('private-marker', str(error.exception))

    def test_private_source_requires_complete_target_binding_on_the_real_backend(self):
        for edit in ('partial', 'foreign', 'wrong-backend'):
            original = source()
            if edit == 'partial':
                original['apps'][0]['service_env_map_list'].pop()
            elif edit == 'foreign':
                original['apps'][0]['service_env_map_list'][-2]['attr_value'] = 'foreign'
            else:
                original['apps'][0]['service_id'] = 'other-service'
            with self.assertRaises(guard.AlarmSSOError):
                self.verify(original=original)

    def test_ordinary_plugin_and_base_are_not_subject_to_this_guard(self):
        target = copy.deepcopy(TARGET)
        target.pop('alarm_host_sso')
        self.assertIsNone(guard.verify_prepared_receipt({}, target, 'next', 73, {}, {}, json.loads, None))

    def test_effective_default_amd_architecture_matches_offline_configuration(self):
        target = copy.deepcopy(TARGET)
        target.pop('arch')
        target['market'].pop('arch')
        self.assertTrue(
            guard.verify_prepared_receipt(receipt(), target, 'next', 73, source(), CONFIG, json.loads, identity()))

    def test_private_snapshot_region_app_must_match_the_fresh_prepared_owner(self):
        original = source()
        next((item for item in original['apps'][0]['service_env_map_list']
              if item['attr_name'] == 'RAINBOND_SSO_REGION_APP_ID'))['attr_value'] = 'other-region-app'
        with self.assertRaises(guard.AlarmSSOError):
            self.verify(original=original)
        for field, value in [('phase', 'unprepared'), ('binding_matches', False), ('backend_service_id', 'other'),
                             ('enterprise_id', 'f' * 32), ('region_app_id', 'other-region-app')]:
            proof = identity()
            proof[field] = value
            with self.assertRaises(guard.AlarmSSOError):
                guard.verify_prepared_receipt(receipt(), TARGET, 'next', 73, source(), CONFIG, json.loads, proof)

    def test_duplicate_json_keys_or_extra_documents_cannot_certify_a_template(self):
        for raw in ('{"group_key":"one","group_key":"two"}', json.dumps(prepared()) + '{}',
                    'x' * (16 * 1024 * 1024 + 1)):
            result = receipt()
            result['prepared_export_version']['app_template'] = raw
            with self.assertRaises(guard.AlarmSSOError):
                self.verify(result)

    def test_environment_attributes_and_dependency_uuids_follow_exact_converter_rules(self):
        original, converted = (source(), prepared())
        original['apps'][0]['dep_service_map_list'] = [{'dep_service_key': 'old-ui-service'}]
        converted['apps'][0]['dep_service_map_list'] = [{'dep_service_key': 'new-ui-service'}]
        original['apps'][0]['component_k8s_attributes'] = [{
            'name':
            'env',
            'attribute_value':
            json.dumps([{
                'name': 'BUSINESS',
                'value': 'keep'
            }, {
                'name': 'RAINBOND_SSO_EXTRA',
                'value': 'source-only'
            }])
        }]
        converted['apps'][0]['component_k8s_attributes'] = [{
            'name': 'env',
            'attribute_value': '[{"name":"BUSINESS","value":"keep"}]'
        }]
        result = receipt()
        result['prepared_export_version']['app_template'] = json.dumps(converted)
        self.assertTrue(self.verify(result, original))
        converted['apps'][0]['dep_service_map_list'][0]['dep_service_key'] = 'wrong-uuid'
        result['prepared_export_version']['app_template'] = json.dumps(converted)
        with self.assertRaises(guard.AlarmSSOError):
            self.verify(result, original)

    def test_malformed_environment_attributes_and_source_urls_fail_with_fixed_codes(self):
        for raw in ('not-json', '{}', '[{"name":"RAINBOND_SSO_URL","value":"private-marker"}]'):
            result = receipt()
            converted = prepared()
            converted['apps'][0]['component_k8s_attributes'] = [{'name': 'env', 'attribute_value': raw}]
            result['prepared_export_version']['app_template'] = json.dumps(converted)
            with self.assertRaises(guard.AlarmSSOError) as caught:
                self.verify(result)
            self.assertNotIn('private-marker', str(caught.exception))
        for value in ('http://foreign.example/context', 'http://rbd-app-ui.system.svc.cluster.local:7070/other'):
            original = source()
            next((e for e in original['apps'][0]['service_env_map_list']
                  if e['attr_name'] == 'RAINBOND_SSO_CONTEXT_URL'))['attr_value'] = value
            with self.assertRaises(guard.AlarmSSOError):
                self.verify(original=original)


if __name__ == '__main__':
    unittest.main()
