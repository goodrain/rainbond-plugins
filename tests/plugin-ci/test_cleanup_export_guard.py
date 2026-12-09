import copy
import io
import json
import os
import unittest
import urllib.error
from contextlib import redirect_stderr
from unittest import mock

from test_rainbond_release import FakeServer, ToolError
import rainbond_release as release

PLUGIN = 'rainbond-enterprise-base'
ENTERPRISE = '9611b20f6780f84365835b79d61edc5a'
TARGET = {
    'arch': 'amd64', 'enterprise_id': ENTERPRISE, 'team_name': 'source-team',
    'region_name': 'rainbond', 'app_id': 89, 'components': {'frontend': 'source-service'},
    'plugin_views': [], 'require_cleanup_export_validation': True,
    'market': {'market_name': 'market', 'market_id': 1, 'store_app_id': 'base-sku', 'app_name': 'Base', 'arch': 'amd64'},
}
CONFIG = {
    'is_platform_plugin': True, 'plugin_id': PLUGIN, 'plugin_name': 'Base', 'plugin_type': 'JSInject',
    'frontend_component': 'Base', 'entry_path': '/static/main.js', 'inject_position': [],
    'menu_title': '', 'route_path': '',
}


def frozen_template(architecture='amd64'):
    return {'arch': architecture, 'group_key': 'private-snapshot', 'group_version': '4.0.5',
            'apps': [{'service_id': 'source-service', 'service_cname': 'Base', 'service_alias': 'base',
                      'service_region': 'rainbond', 'arch': architecture, 'deploy_version': 'build-405',
                      'tenant_id': 'tenant-uuid', 'service_key': 'source-service',
                      'cmd': '', 'probes': [{'path': '/healthz'}], 'memory': 512,
                      'port_map_list': [{'container_port': 8080}], 'service_volume_map_list': [], 'mnt_relation_list': [],
                      'share_image': 'registry/base@sha256:' + 'b' * 64, 'image': 'registry/base:4.0.5',
                      'service_image': {'image_url': 'registry/base:4.0.5'}, 'share_type': 'image',
                      'service_share_uuid': 'old-uuid', 'dep_service_map_list': [],
                      'service_env_map_list': [{'attr_name': 'BUSINESS_SETTING', 'attr_value': 'preserve'},
                                               {'attr_name': 'CLEANUP_CONSOLE_URL', 'attr_value': 'private'}],
                      'service_connect_info_map_list': [], 'extend_method': 'state',
                      'extend_method_map': {'min_node': 2, 'max_node': 4},
                      'component_k8s_attributes': [
                          {'name': 'args', 'attribute_value': '["--serve"]'},
                          {'name': 'nodeName', 'attribute_value': 'source-node'},
                          {'name': 'nodeSelector', 'attribute_value': json.dumps({'kubernetes.io/hostname': 'source-node', 'kubernetes.io/arch': architecture})},
                          {'name': 'volumes', 'attribute_value': '[{"name":"auth","secret":{"secretName":"enterprise-base-registry-auth"}},{"name":"business","configMap":{"name":"business"}}]'},
                          {'name': 'volumeMounts', 'attribute_value': '[{"name":"auth","mountPath":"/var/run/enterprise-registry-auth"},{"name":"business","mountPath":"/business"}]'}]}],
            'k8s_resources': [{'name': 'enterprise-base-registry-auth', 'kind': 'Secret',
                               'content': 'kind: Secret\nmetadata:\n  name: enterprise-base-registry-auth\n'},
                              {'name': 'business', 'kind': 'ConfigMap',
                               'content': 'kind: ConfigMap\nmetadata:\n  name: business\ndata:\n  mode: preserved\n'}],
            'plugins': [], 'ingress_http_routes': [], 'app_config_groups': [],
            'annotations': {'business.example/mode': 'preserve'},
            'snapshot_id': 'private-restore-snapshot',
            'source_component_groups': [{'ID': 17, 'group_key': 'installed-model', 'group_version': '4.0.4'}]}


def prepared_template(architecture='amd64'):
    template = frozen_template(architecture)
    template.update(group_key='base-sku', platform_plugin={**CONFIG, 'bundled_disk_cleanup': True,
                                                           'cleanup_installation_protocol': 1},
                    annotations={**template['annotations'], 'rainbond.io/cleanup-installation-protocol': '1'})
    app = template['apps'][0]
    app['service_image'] = {'image_url': 'market/base', 'user': 'publisher'}
    app['service_share_uuid'] = 'stable-uuid'
    app['service_related_plugin_config'] = []
    app['service_env_map_list'] = app['service_env_map_list'][:1]
    app['extend_method_map']['min_node'] = 1
    app['component_k8s_attributes'] = [
        {'name': 'args', 'attribute_value': '["--serve"]'},
        {'name': 'nodeSelector', 'attribute_value': f'kubernetes.io/arch: {architecture}'},
        {'name': 'volumes', 'attribute_value': '[{"name":"business","configMap":{"name":"business"}}]'},
        {'name': 'volumeMounts', 'attribute_value': '[{"name":"business","mountPath":"/business"}]'},
    ]
    template['k8s_resources'] = template['k8s_resources'][1:]
    return template


def row(architecture='amd64'):
    return {'ID': 61, 'share_user': 17, 'region_name': None, 'record_id': 73, 'version': '4.0.5', 'app_id': 'base-sku', 'group_id': 89,
            'share_team': 'source-team', 'enterprise_id': ENTERPRISE, 'source': 'local',
            'scope': 'goodrain', 'is_complete': False, 'is_plugin': False, 'arch': architecture,
            'app_template': json.dumps(prepared_template(architecture))}


def result(architecture='amd64'):
    return {'enterprise_id': ENTERPRISE, 'source': 'local', 'app_model': {'app_id': 'base-sku'},
            'items': [row(architecture)], 'total': 1, 'page': 1, 'page_size': 100}


class CleanupExportGuardTests(unittest.TestCase):
    def verify(self, response=None, frozen=None):
        client = mock.Mock()
        client.call.return_value = result() if response is None else response
        release.verify_cleanup_prepared_export(client, TARGET, '4.0.5', 73,
                                               frozen_template() if frozen is None else frozen, CONFIG)
        return client

    def test_exact_precomplete_record_and_runtime_pass_without_mutation(self):
        response, source = result(), frozen_template()
        before = copy.deepcopy((response, source))
        client = self.verify(response, source)
        self.assertEqual((response, source), before)
        client.call.assert_called_once_with('rainbond_query_app_model_versions', {
            'enterprise_id': ENTERPRISE, 'source': 'local', 'app_model_id': 'base-sku', 'page': 1, 'page_size': 100})

    def test_real_snapshot_provenance_is_retained_by_publish(self):
        self.verify()
        for key in ('snapshot_id', 'source_component_groups'):
            for drop in (False, True):
                with self.subTest(key=key, drop=drop):
                    response, template = result(), prepared_template()
                    if drop:
                        del template[key]
                    else:
                        template[key] = 'private-marker-mutated'
                    response['items'][0]['app_template'] = json.dumps(template)
                    with self.assertRaisesRegex(release.RainbondError, r'UNVERIFIED \[runtime\]'):
                        self.verify(response)

    def test_failure_codes_are_static_and_do_not_expose_private_values(self):
        cases = []
        response = result()
        response['items'][0]['record_id'] = 72
        cases.append(('readback_identity', response))
        response = result()
        response['items'][0]['app_template'] = '{"private-template-fragment":'
        cases.append(('readback_format', response))
        for code, mutate in (
                ('protocol', lambda t: t['platform_plugin'].update(cleanup_installation_protocol='private-protocol-value')),
                ('runtime', lambda t: t['apps'][0]['service_env_map_list'][0].update(attr_value='private-env-value')),
                ('runtime', lambda t: t['apps'][0]['component_k8s_attributes'][0].update(attribute_value='private-args-value')),
                ('runtime', lambda t: t['apps'][0]['component_k8s_attributes'][1].update(attribute_value='private-attr-fragment: [broken')),
                ('resources', lambda t: t['k8s_resources'][0].update(content='private-resource-fragment: [broken')),
                ('resources', lambda t: t['k8s_resources'][0].update(content='kind: ConfigMap\nmetadata:\n  name: business\ndata:\n  mode: private-resource-value\n'))):
            response, template = result(), prepared_template()
            mutate(template)
            response['items'][0]['app_template'] = json.dumps(template)
            cases.append((code, response))
        for code, response in cases:
            with self.subTest(code=code):
                output = io.StringIO()
                with redirect_stderr(output), self.assertRaises(release.RainbondError) as caught:
                    self.verify(response)
                self.assertEqual(str(caught.exception),
                                 f'cleanup prepared export UNVERIFIED [{code}]; complete is blocked')
                self.assertNotIn('private-', output.getvalue() + str(caught.exception))

    def test_missing_wrong_and_old_bindings_are_unverified(self):
        for field, bad in (('record_id', 72), ('version', '4.0.4'), ('app_id', 'other'), ('group_id', 119),
                           ('share_team', 'tenant-uuid'), ('enterprise_id', 'other'), ('source', 'cloud'),
                           ('scope', 'team')):
            for remove in (False, True):
                with self.subTest(field=field, remove=remove):
                    response = result()
                    if remove:
                        del response['items'][0][field]
                    else:
                        response['items'][0][field] = bad
                    with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                        self.verify(response)

    def test_unavailable_malformed_truncated_and_duplicate_reads_stop(self):
        cases = [None, {}, {'items': []}, [], result(), result(), result(), result(), result(), result(), result(), result()]
        cases[10]['total'] = 101
        cases[11]['items'][0]['app_template'] = '{"arch":"amd64","arch":"amd64"}'
        cases[4]['items'].append(copy.deepcopy(cases[4]['items'][0]))
        cases[5]['items'][0]['app_template'] = '{private broken json'
        cases[6]['items'][0]['app_template'] = prepared_template()
        cases[7]['truncated'] = True
        cases[8]['app_model'] = None
        cases[9]['enterprise_id'] = 'other'
        for response in cases:
            client = mock.Mock()
            client.call.return_value = response
            with self.subTest(response_type=type(response).__name__):
                with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                    release.verify_cleanup_prepared_export(client, TARGET, '4.0.5', 73, frozen_template(), CONFIG)
        for error in (release.RainbondError('404 secret-marker'), PermissionError('secret-marker')):
            client = mock.Mock()
            client.call.side_effect = error
            with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED') as caught:
                release.verify_cleanup_prepared_export(client, TARGET, '4.0.5', 73, frozen_template(), CONFIG)
            self.assertNotIn('secret-marker', str(caught.exception))

    def test_read_http_status_is_retained_without_the_response_content(self):
        for status in (401, 403, 404, 503):
            for answer in (ToolError(status, False),
                           urllib.error.HTTPError(
                               'http://publisher', status, 'private-error', {}, io.BytesIO(b'secret-marker'))):
                with self.subTest(status=status, answer_type=type(answer).__name__):
                    server = FakeServer({'rainbond_query_app_model_versions': answer}) if isinstance(answer, ToolError) else None
                    opener = server if server else mock.Mock(side_effect=answer)
                    client = release.McpClient('http://publisher', 'unused', opener=opener)
                    with self.assertRaisesRegex(release.RainbondError, f'HTTP {status}') as caught:
                        release.verify_cleanup_prepared_export(client, TARGET, '4.0.5', 73, frozen_template(), CONFIG)
                    self.assertEqual(caught.exception.status_code, status)
                    self.assertIn('UNVERIFIED [readback_read]', str(caught.exception))
                    self.assertNotIn('secret-marker', str(caught.exception))
                    self.assertNotIn('private-error', str(caught.exception))
                    if isinstance(answer, urllib.error.HTTPError):
                        answer.close()

    def test_protocol_metadata_architecture_identity_and_runtime_are_required(self):
        changes = [
            lambda t: t['platform_plugin'].pop('cleanup_installation_protocol'),
            lambda t: t['platform_plugin'].update(cleanup_installation_protocol=True),
            lambda t: t['platform_plugin'].update(cleanup_installation_protocol='1'),
            lambda t: t['platform_plugin'].update(bundled_disk_cleanup=False),
            lambda t: t['annotations'].clear(),
            lambda t: t['annotations'].pop('business.example/mode'),
            lambda t: t['apps'][0].update(service_slug={'slug_path': 'secret-marker'}),
            lambda t: t['annotations'].update({'rainbond.io/cleanup-installation-protocol': 1}),
            lambda t: t['platform_plugin'].update(plugin_id='other'),
            lambda t: t['platform_plugin'].update(plugin_type='Iframe'),
            lambda t: t['platform_plugin'].update(inject_position=['Platform']),
            lambda t: t.update(arch='arm64'),
            lambda t: t['apps'].append(copy.deepcopy(t['apps'][0])),
            lambda t: t['apps'][0].update(service_id='other'),
            lambda t: t['apps'][0].update(share_image='registry/other:4.0.5'),
            lambda t: t['apps'][0].pop('deploy_version'),
            lambda t: t['apps'][0]['service_env_map_list'].clear(),
            lambda t: t['apps'][0]['component_k8s_attributes'].pop(0),
            lambda t: t['apps'][0]['component_k8s_attributes'][1].update(attribute_value='kubernetes.io/arch: amd64\nkubernetes.io/arch: amd64'),
            lambda t: t['apps'][0].update(tenant_id='other'),
            lambda t: t['apps'][0]['probes'].clear(),
            lambda t: t['apps'][0]['component_k8s_attributes'].pop(),
            lambda t: t['apps'][0]['component_k8s_attributes'].append({'name': 'nodeName', 'attribute_value': 'site'}),
            lambda t: t['apps'][0]['service_env_map_list'].append({'attr_name': 'CLEANUP_CONSOLE_URL', 'attr_value': 'secret-marker'}),
            lambda t: t['k8s_resources'].append({'name': 'hidden', 'kind': 'Secret', 'content': 'kind: Secret\nmetadata:\n  name: rainbond-disk-auth\n'}),
            lambda t: t['k8s_resources'].append({'name': 'hidden', 'kind': 'Secret', 'content': 'kind: Secret\nmetadata:\n  name: hidden\n  labels:\n    cleanup.rainbond.io/managed-by: enterprise-base-installer\n'}),
        ]
        for index, change in enumerate(changes):
            with self.subTest(case=index):
                response, template = result(), prepared_template()
                change(template)
                response['items'][0]['app_template'] = json.dumps(template)
                with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
                    self.verify(response)

    def test_string_runtime_attributes_are_compared_as_strings(self):
        source, response = frozen_template(), result()
        source['apps'][0]['component_k8s_attributes'].append(
            {'name': 'serviceAccountName', 'save_type': 'string', 'attribute_value': 'yes'})
        template = prepared_template()
        template['apps'][0]['component_k8s_attributes'].append(
            {'name': 'serviceAccountName', 'save_type': 'string', 'attribute_value': 'true'})
        response['items'][0]['app_template'] = json.dumps(template)
        with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
            self.verify(response, source)
        template['apps'][0]['component_k8s_attributes'][-1]['attribute_value'] = 'yes'
        response['items'][0]['app_template'] = json.dumps(template)
        self.verify(response, source)

    def test_source_snapshot_must_be_complete_and_bound_before_share_creation(self):
        ctx = {'app_id': 89, 'team_name': 'source-team', 'region_name': 'rainbond'}
        snapshot = {'version_id': 9, 'version': '4.0.5', 'app_model_id': 'private-snapshot'}
        response = {'app_id': 89, 'detail': {'version_id': 9, 'version': '4.0.5', 'template': frozen_template()}}
        cases = [copy.deepcopy(response) for _ in range(4)]
        cases[0]['app_id'] = 119
        cases[1]['detail']['version_id'] = 8
        cases[2]['detail']['version'] = '4.0.4'
        cases[3]['detail']['template']['group_key'] = 'other'
        for case in cases:
            client = mock.Mock()
            client.call.return_value = case
            with self.assertRaisesRegex(release.RainbondError, r'UNVERIFIED \[baseline_identity\]'):
                release.cleanup_source_snapshot(client, TARGET, ctx, snapshot, '4.0.5')
            self.assertEqual(client.call.call_count, 1)
        source = frozen_template()
        source['apps'][0].pop('probes')
        response = result()
        with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED'):
            self.verify(response, source)

    def test_target_flag_is_strict_and_base_only(self):
        for plugin, overrides in ((PLUGIN, {'require_cleanup_export_validation': 'true'}),
                                  (PLUGIN, {'enterprise_id': ''}), (PLUGIN, {'enterprise_id': 'other'}),
                                  ('rainbond-enterprise-logs', {}),
                                  (PLUGIN, {'components': {'frontend': 'one', 'backend': 'two'}})):
            with self.subTest(plugin=plugin, overrides=overrides):
                target = {**TARGET, **overrides}
                with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({plugin: target}),
                                                  'RELEASE_ARCHITECTURE': target['arch']}, clear=True):
                    with self.assertRaises(release.RainbondError):
                        release.load_target(plugin)

    def test_publish_blocks_before_sync_and_complete_and_gives_up_without_leaking(self):
        answers = {
            'rainbond_list_app_version_snapshots': {'items': [{'version_id': 9, 'version': '4.0.5', 'app_model_id': 'private-snapshot'}]},
            'rainbond_get_app_version_snapshot_detail': {'app_id': 89, 'detail': {'version_id': 9, 'version': '4.0.5', 'template': frozen_template()}},
            'rainbond_create_app_share_record': {'share_record': {'record_id': 73}},
            'rainbond_submit_app_share_info': {'submitted': True},
            'rainbond_get_app_share_record': {'record': {'ID': 73}},
            'rainbond_query_app_model_versions': Exception('secret-marker'),
            'rainbond_giveup_app_share': {'given_up': True},
            'rainbond_list_app_share_events': {'event_list': []},
            'rainbond_complete_app_share': {'completed': True},
        }
        server = FakeServer(answers)
        client = release.McpClient('http://existing-publisher', 'unused', opener=server)
        output = io.StringIO()
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: TARGET})}, clear=True), \
                mock.patch.object(release, 'check_version'), \
                mock.patch.object(release, 'platform_plugin_config', return_value=CONFIG), redirect_stderr(output):
            with self.assertRaisesRegex(release.RainbondError, 'UNVERIFIED') as caught:
                release.publish(client, PLUGIN, '4.0.5')
        names = [name for name, _ in server.calls]
        self.assertEqual(names[-1], 'rainbond_giveup_app_share')
        self.assertNotIn('rainbond_complete_app_share', names)
        self.assertNotIn('rainbond_list_app_share_events', names)
        self.assertNotIn('secret-marker', output.getvalue() + str(caught.exception))
        # The same real publish flow advances only after this current row passes.
        answers['rainbond_query_app_model_versions'] = result()
        server = FakeServer(answers)
        client = release.McpClient('http://existing-publisher', 'unused', opener=server)
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: TARGET})}, clear=True), \
                mock.patch.object(release, 'check_version'), \
                mock.patch.object(release, 'platform_plugin_config', return_value=CONFIG), \
                mock.patch.object(release, 'verify_market_plugin'), redirect_stderr(output):
            self.assertEqual(release.publish(client, PLUGIN, '4.0.5'), {'completed': True})
        names = [name for name, _ in server.calls]
        self.assertLess(names.index('rainbond_submit_app_share_info'), names.index('rainbond_query_app_model_versions'))
        self.assertLess(names.index('rainbond_query_app_model_versions'), names.index('rainbond_list_app_share_events'))
        self.assertLess(names.index('rainbond_list_app_share_events'), names.index('rainbond_complete_app_share'))
        self.assertNotIn('rainbond_giveup_app_share', names)


if __name__ == '__main__':
    unittest.main()
