"""Build-only staging components must produce complete, portable snapshots."""
import copy
import io
import json
import os
import unittest
from unittest import mock

import test_rainbond_release as fixtures

release = fixtures.rainbond_release
PLUGIN = 'rainbond-observability'
VERSION = '2.3.0'
APP_ID = 12
FRONTEND = 'svc-frontend'
COLLECTOR = 'svc-collector'
DEPENDENCY = 'svc-storage'
FRONTEND_IMAGE = 'registry.example/plugins/logs:3.3.2'
COLLECTOR_IMAGE = 'registry.example/public/promtail:3.0.0'
PLAN = [{'component': 'frontend', 'kind': 'frontend', 'image': FRONTEND_IMAGE}]
TARGET = {**copy.deepcopy(fixtures.TARGETS[PLUGIN]),
          'components': {'frontend': FRONTEND, 'collector': COLLECTOR},
          'staging_build_only_components': ['collector']}
WRITE_TOOLS = {'rainbond_change_component_image', 'rainbond_build_component', 'rainbond_operate_app',
               'rainbond_manage_component_envs', 'rainbond_create_app_share_record',
               'rainbond_create_app_version_snapshot', 'rainbond_submit_app_share_info',
               'rainbond_complete_app_share'}


def environment(target=TARGET):
    return mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target})}, clear=True)


def attr(name, value, *, service_id=COLLECTOR):
    # Console ComponentK8sAttributes.to_dict(), excluding its database ID.
    return {'tenant_id': 'team-fixture', 'component_id': service_id, 'name': name,
            'save_type': 'json', 'attribute_value': json.dumps(value, separators=(',', ':')),
            'create_time': None, 'update_time': None}


def share_component(service_id, image, version, *, collector=False):
    """Fields emitted by Console query_share_service_info, not get_component_detail."""
    return {
        'service_id': service_id, 'tenant_id': 'team-fixture', 'service_key': service_id,
        'service_share_uuid': service_id + '+' + service_id, 'service_cname': service_id,
        'service_alias': service_id, 'service_name': service_id, 'service_region': 'rainbond',
        'need_share': True, 'category': 'application', 'language': '', 'version': '3.0.0',
        'memory': 128, 'service_type': 'application', 'service_source': 'docker_image',
        'k8s_component_name': service_id, 'arch': 'amd64', 'creater': 1,
        'extend_method': 'daemonset' if collector else 'stateless_multiple',
        'deploy_version': version, 'image': image, 'git_url': '',
        'cmd': '-config.file=/etc/promtail/config.yaml' if collector else '',
        'extend_method_map': {'min_memory': 64, 'init_memory': 128, 'max_memory': 65536,
                              'step_memory': 64, 'is_restart': 0, 'container_cpu': 100,
                              'step_node': 1, 'min_node': 1, 'max_node': 64},
        'probes': [], 'port_map_list': [],
        'service_env_map_list': [{'name': 'Log level', 'attr_name': 'LOG_LEVEL',
                                  'attr_value': 'info', 'is_change': True}],
        'service_connect_info_map_list': [],
        'service_volume_map_list': [{'file_content': '', 'category': 'local', 'volume_capacity': 0,
                                     'volume_provider_name': '', 'volume_type': 'hostpath',
                                     'volume_path': '/var/log', 'volume_name': 'node-logs',
                                     'access_mode': 'ReadOnlyMany', 'share_policy': '',
                                     'backup_policy': '', 'mode': 'readOnly'}] if collector else [],
        'service_related_plugin_config': [], 'component_monitors': None, 'component_graphs': None,
        'labels': {'app': 'logs'},
        'component_k8s_attributes': [
            attr('volumes', [{'name': 'node-logs', 'hostPath': {'path': '/var/log', 'type': 'Directory'}}]),
            attr('tolerations', [{'key': 'node-role.kubernetes.io/control-plane', 'operator': 'Exists',
                                  'effect': 'NoSchedule', 'tolerationSeconds': 0}]),
            attr('securityContext', {'runAsUser': 0, 'readOnlyRootFilesystem': False}),
        ] if collector else None,
        'dep_service_map_list': [], 'mnt_relation_list': [],
    }


def source_services():
    return [share_component(FRONTEND, FRONTEND_IMAGE, '20261209010101'),
            share_component(COLLECTOR, COLLECTOR_IMAGE, '20261209010102', collector=True),
            share_component(DEPENDENCY, 'registry.example/public/storage:1', '20261209010000')]


def frozen_services(source):
    result = copy.deepcopy(source)
    for item in result:
        artifact = 'goodrain.me/' + item['service_id'] + ':' + item['deploy_version']
        item.update(service_image={'image_url': artifact}, share_image=artifact, share_type='image')
    return result


class BuildOnlyServer(fixtures.FakeServer):
    """Per-component responses retain the existing real JSON-RPC fixture transport."""
    def __init__(self, *, existing=False, publish=False):
        answers = fixtures.DeployStagingTest().publish_answers() if publish else fixtures.happy_answers()
        answers['rainbond_list_platform_plugins'] = {'items': [{
            'plugin_id': PLUGIN, 'installed': True, 'status': 'RUNNING', 'app_id': APP_ID,
            'plugin_type': 'JSInject', 'plugin_views': ['Platform'], 'latest_version': VERSION,
            'app_key': 'store-app',
        }]}
        answers['rainbond_list_app_version_snapshots'] = {'items': [{
            'version_id': 42, 'version': VERSION, 'app_model_id': 'hidden-template',
            'app_version_info': 'logs images',
        }]} if existing or publish else {'items': []}
        self.source = source_services()
        self.frozen = frozen_services(self.source)
        self.details = {
            FRONTEND: {'service_id': FRONTEND, 'service_cname': 'Logs UI', 'app_id': APP_ID, 'arch': 'amd64',
                       'service_source': 'docker_image', 'build_upgrade': True,
                       'image': FRONTEND_IMAGE, 'extend_method': 'stateless_multiple'},
            COLLECTOR: {'service_id': COLLECTOR, 'app_id': APP_ID, 'arch': 'amd64',
                        'service_source': 'docker_image', 'build_upgrade': False,
                        'image': COLLECTOR_IMAGE, 'extend_method': 'daemonset'},
        }
        self.before = [{'service_id': FRONTEND, 'status': 'running', 'critical_blocker': None},
                       {'service_id': COLLECTOR, 'status': 'closed', 'critical_blocker': 'unknown'},
                       {'service_id': DEPENDENCY, 'status': 'closed', 'critical_blocker': 'unknown'}]
        self.after = copy.deepcopy(self.before)
        self.after[2]['status'] = 'running'
        self.after[2]['critical_blocker'] = None
        self.pods = {'total': 0, 'items': []}
        self.build_results = {}
        self.wait_results = {}
        self.build_started = False
        self.collector_waited = False
        self.health_after_collector = False
        super().__init__(answers)

    def __call__(self, request, timeout=None):
        params = json.loads(request.data)['params']
        name, args = params['name'], params['arguments']
        if name == 'rainbond_get_component_detail':
            detail = copy.deepcopy(self.details[args['service_id']])
            # Formal get_component_detail performs its own runtime status read.
            after = self.collector_waited if self.health_after_collector else self.build_started
            health = self.after if after else self.before
            matches = [item for item in health if item['service_id'] == args['service_id']]
            detail.setdefault('status', matches[0]['status'] if len(matches) == 1 else '')
            self.answers[name] = detail
        elif name == 'rainbond_get_component_pods':
            self.answers[name] = self.pods
        elif name == 'rainbond_get_app_health_overview':
            after = self.collector_waited if self.health_after_collector else self.build_started
            self.answers[name] = {'components': self.after if after else self.before}
        elif name == 'rainbond_build_component':
            self.build_started = True
            sid = args['service_id']
            self.answers[name] = self.build_results.get(sid, {
                'app_id': APP_ID, 'service_id': sid, 'event_id': 'ev-' + sid,
                'create_status': 'complete', 'is_deploy': True, 'built': True,
            })
        elif name == 'rainbond_wait_for_build_completion':
            sid = args['service_id']
            self.answers[name] = self.wait_results.get(sid, {
                'app_id': APP_ID, 'service_id': sid, 'event_id': args['event_id'], 'status': 'success',
            })
            if (sid == COLLECTOR and self.answers[name].get('status') == 'success'
                    and self.answers[name].get('event_id') == args['event_id']):
                self.collector_waited = True
        elif name == 'rainbond_operate_app':
            self.answers[name] = {'action': 'start', 'event_ids': [
                {'service_id': sid, 'event_id': 'ev-start-' + sid} for sid in args['service_ids']]}
        elif name == 'rainbond_get_app_share_info':
            self.answers[name] = {'share_info': {'share_service_list': copy.deepcopy(self.source),
                                               'share_k8s_resources': []}}
        elif name == 'rainbond_get_app_version_snapshot_detail':
            self.answers[name] = {'detail': {'template': {'apps': copy.deepcopy(self.frozen), 'k8s_resources': []}}}
        return super().__call__(request, timeout=timeout)


class StagingBuildOnlyTest(unittest.TestCase):
    def setUp(self):
        self.stderr = mock.patch('sys.stderr', new_callable=io.StringIO)
        self.stderr.start()
        self.addCleanup(self.stderr.stop)

    def deploy(self, server, *, target=TARGET, plan=PLAN):
        client = release.McpClient('http://fixture.invalid', 'unused', opener=server)
        with environment(target):
            return release.deploy_staging(client, PLUGIN, VERSION, plan, timeout=0, sleep=lambda _: None)

    def publish(self, server, *, target=TARGET):
        client = release.McpClient('http://fixture.invalid', 'unused', opener=server)
        with environment(target):
            return release.publish(client, PLUGIN, VERSION, version_id=42, timeout=5, sleep=lambda _: None)

    def writes(self, server):
        return [(name, args) for name, args in server.calls if name in WRITE_TOOLS]

    def assert_preflight_refusal(self, server, *, target=TARGET, plan=PLAN):
        with self.assertRaises(release.RainbondError):
            self.deploy(server, target=target, plan=plan)
        self.assertEqual(self.writes(server), [])

    def assert_no_market_publication(self, server):
        self.assertNotIn('rainbond_submit_app_share_info', [name for name, _ in server.calls])
        self.assertFalse(any(name == 'rainbond_create_app_share_record' and args.get('scope') == 'goodrain'
                             for name, args in server.calls))

    def test_real_builds_wait_for_both_components_and_never_start_the_collector(self):
        for initial_status in ('closed', 'undeploy'):
            with self.subTest(initial_status=initial_status):
                server = BuildOnlyServer()
                server.before[1]['status'] = initial_status
                original = copy.deepcopy(server.source)
                self.assertEqual(self.deploy(server), 99)
                builds = [args for name, args in server.calls if name == 'rainbond_build_component']
                self.assertEqual({args['service_id'] for args in builds}, {FRONTEND, COLLECTOR})
                self.assertTrue(all(args['is_deploy'] is True for args in builds))
                changed = [args['service_id'] for name, args in server.calls if name == 'rainbond_change_component_image']
                self.assertEqual(changed, [FRONTEND])
                starts = [args['service_ids'] for name, args in server.calls if name == 'rainbond_operate_app']
                self.assertEqual(starts, [[DEPENDENCY]])
                waited = {args['service_id'] for name, args in server.calls if name == 'rainbond_wait_for_build_completion'}
                self.assertEqual(waited, {FRONTEND, COLLECTOR, DEPENDENCY})
                names = [name for name, _ in server.calls]
                self.assertLess(max(i for i, name in enumerate(names) if name == 'rainbond_wait_for_build_completion'),
                                names.index('rainbond_get_app_share_info'))
                self.assertIn('rainbond_get_app_version_snapshot_detail', names)
                self.assertEqual(server.source, original)
                self.assertNotIn('rainbond_update_component_build_source', names)

    def test_console_empty_warning_signal_is_valid_only_for_proven_stopped_source(self):
        for status in ('closed', 'undeploy'):
            for blocker in ('unknown', None):
                with self.subTest(status=status, blocker=blocker):
                    server = BuildOnlyServer()
                    server.before[1].update(status=status, critical_blocker=blocker)
                    server.after[1]['critical_blocker'] = blocker
                    self.assertEqual(self.deploy(server), 99)
                    self.assertTrue(server.collector_waited)
                    self.assertTrue(any(name == 'rainbond_get_component_pods' for name, _ in server.calls))
                    self.assertFalse(any(name == 'rainbond_operate_app' and COLLECTOR in args['service_ids']
                                         for name, args in server.calls))
        # Publish also reads the real CLOSED + unknown source protocol.
        self.publish(BuildOnlyServer(publish=True))

    def test_classified_and_malformed_blockers_are_refused_before_and_after_real_build(self):
        blockers = ('config_file_configmap_missing', 'volume_mount_failed', 'image_pull_failed',
                    'crash_loop', 'probe_failed', 'unschedulable', 'k8s_api_rejected',
                    'resource_quota_exceeded', 'PRIVATE_BLOCKER_CONTENT', '', 'UNKNOWN', ' unknown',
                    False, 0, [], {}, True, 1)
        for phase in ('before', 'after'):
            for value in blockers:
                with self.subTest(phase=phase, blocker=value):
                    server = BuildOnlyServer()
                    server.health_after_collector = True
                    (server.before if phase == 'before' else server.after)[1]['critical_blocker'] = value
                    with self.assertRaises(release.RainbondError) as error:
                        self.deploy(server)
                    self.assertNotIn('PRIVATE_BLOCKER_CONTENT', str(error.exception))
                    if phase == 'before':
                        self.assertEqual(self.writes(server), [])
                    else:
                        self.assertTrue(server.collector_waited)
                        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])
            server = BuildOnlyServer()
            server.health_after_collector = True
            del (server.before if phase == 'before' else server.after)[1]['critical_blocker']
            with self.subTest(phase=phase, blocker='missing'):
                with self.assertRaises(release.RainbondError):
                    self.deploy(server)
                if phase == 'before':
                    self.assertEqual(self.writes(server), [])
                else:
                    self.assertTrue(server.collector_waited)

    def test_independent_detail_status_must_agree_before_and_after_real_build(self):
        for phase in ('before', 'after'):
            for status in ('undeploy', 'running', 'unknown', 'unknow', '', None, False, 0, []):
                with self.subTest(phase=phase, status=status):
                    server = BuildOnlyServer()
                    original = server.__call__
                    def status_response(request, timeout=None):
                        params = json.loads(request.data)['params']
                        if (phase == 'before' or server.collector_waited) and (
                                params['name'] == 'rainbond_get_component_detail'
                                and params['arguments']['service_id'] == COLLECTOR):
                            server.details[COLLECTOR]['status'] = status
                        return original(request, timeout=timeout)
                    client = release.McpClient('http://fixture.invalid', 'unused', opener=status_response)
                    with environment(), self.assertRaises(release.RainbondError):
                        release.deploy_staging(client, PLUGIN, VERSION, PLAN, timeout=0, sleep=lambda _: None)
                    if phase == 'before':
                        self.assertEqual(self.writes(server), [])
                    else:
                        self.assertTrue(server.collector_waited)
                        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_empty_warning_signal_cannot_hide_pod_query_failure(self):
        for phase in ('before', 'after'):
            server = BuildOnlyServer()
            original = server.__call__
            def pod_response(request, timeout=None):
                params = json.loads(request.data)['params']
                if (phase == 'before' or server.collector_waited) and params['name'] == 'rainbond_get_component_pods':
                    server.pods = RuntimeError('PRIVATE_POD_QUERY_FAILURE')
                return original(request, timeout=timeout)
            client = release.McpClient('http://fixture.invalid', 'unused', opener=pod_response)
            with self.subTest(phase=phase), environment(), self.assertRaises(release.RainbondError) as error:
                release.deploy_staging(client, PLUGIN, VERSION, PLAN, timeout=0, sleep=lambda _: None)
            self.assertNotIn('PRIVATE_POD_QUERY_FAILURE', str(error.exception))
            if phase == 'before':
                self.assertEqual(self.writes(server), [])
            else:
                self.assertTrue(server.collector_waited)
                self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_existing_complete_snapshot_can_be_reused_and_published(self):
        reused = BuildOnlyServer(existing=True)
        self.assertEqual(self.deploy(reused), 42)
        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in reused.calls])
        self.assertIn('rainbond_get_app_version_snapshot_detail', [name for name, _ in reused.calls])
        published = BuildOnlyServer(publish=True)
        self.publish(published)
        self.assertIn('rainbond_complete_app_share', [name for name, _ in published.calls])

    def test_real_detail_shape_without_optional_app_id_allows_staging_and_publication(self):
        for action in ('staging', 'publish'):
            with self.subTest(action=action):
                server = BuildOnlyServer(publish=action == 'publish')
                for detail in server.details.values():
                    detail.pop('app_id')
                if action == 'staging':
                    self.assertEqual(self.deploy(server), 99)
                else:
                    self.publish(server)
                    self.assertIn('rainbond_complete_app_share', [name for name, _ in server.calls])

    def test_invalid_configuration_or_physical_role_overlap_is_refused_before_writes(self):
        targets = []
        for value in (None, False, True, '', 'collector', {}, ['collector', 'collector'], ['missing'], [1], [' ']):
            targets.append({**copy.deepcopy(TARGET), 'staging_build_only_components': value})
        overlap = copy.deepcopy(TARGET)
        overlap['components']['collector'] = FRONTEND
        targets.append(overlap)
        duplicated = copy.deepcopy(TARGET)
        duplicated['components']['second'] = COLLECTOR
        duplicated['staging_build_only_components'] = ['collector', 'second']
        targets.append(duplicated)
        for index, target in enumerate(targets):
            with self.subTest(index=index):
                self.assert_preflight_refusal(BuildOnlyServer(), target=target)
        alias = copy.deepcopy(TARGET)
        alias['components']['alias'] = COLLECTOR
        self.assert_preflight_refusal(BuildOnlyServer(), target=alias,
                                     plan=PLAN + [{'component': 'alias', 'image': COLLECTOR_IMAGE}])
        for item in ({'component': 'collector', 'image': COLLECTOR_IMAGE},
                     {'component': 'worker', 'image': 'runtime',
                      'env': {'component': 'collector', 'name': 'RUNTIME_IMAGE'}}):
            with self.subTest(item=item):
                self.assert_preflight_refusal(BuildOnlyServer(), plan=PLAN + [item])

    def test_strict_build_upgrade_flags_are_checked_before_any_write(self):
        for sid, invalid in ((COLLECTOR, [True, None, 0, 1, 'false']),
                             (FRONTEND, [False, None, 0, 1, 'true'])):
            for value in invalid:
                with self.subTest(service=sid, value=value):
                    server = BuildOnlyServer()
                    server.details[sid]['build_upgrade'] = value
                    self.assert_preflight_refusal(server)
            server = BuildOnlyServer()
            del server.details[sid]['build_upgrade']
            self.assert_preflight_refusal(server)

    def test_collector_requires_verified_image_source_identity_and_architecture(self):
        for source in ('docker_image', 'docker_run', 'docker_compose'):
            with self.subTest(accepted=source):
                server = BuildOnlyServer()
                server.details[COLLECTOR]['service_source'] = source
                server.source[1]['service_source'] = source
                server.frozen[1]['service_source'] = source
                self.assertEqual(self.deploy(server), 99)
        for key, value in (('service_source', 'source_code'), ('service_source', 'market'),
                           ('service_source', None), ('image', ''), ('image', None),
                           ('service_id', 'different'), ('app_id', 999), ('arch', 'arm64')):
            with self.subTest(key=key, value=value):
                server = BuildOnlyServer()
                server.details[COLLECTOR][key] = value
                self.assert_preflight_refusal(server)

    def test_unambiguous_closed_app_membership_and_empty_pods_are_required_before_writes(self):
        for status in ('running', 'starting', 'unknown', '', None):
            with self.subTest(status=status):
                server = BuildOnlyServer()
                server.before[1]['status'] = status
                self.assert_preflight_refusal(server)
        for mode in ('missing', 'duplicate', 'blocked'):
            with self.subTest(health=mode):
                server = BuildOnlyServer()
                if mode == 'missing':
                    server.before.pop(1)
                elif mode == 'duplicate':
                    server.before.append(copy.deepcopy(server.before[1]))
                else:
                    server.before[1]['critical_blocker'] = 'PRIVATE_BLOCKER_CONTENT'
                self.assert_preflight_refusal(server)
        for pods in ({}, {'total': None, 'items': []}, {'total': False, 'items': []},
                     {'total': '0', 'items': []}, {'total': 1, 'items': []},
                     {'total': 0, 'items': [{'name': 'active-collector'}]}, {'total': 0, 'items': None}):
            with self.subTest(pods=pods):
                server = BuildOnlyServer()
                server.pods = pods
                self.assert_preflight_refusal(server)

    def test_missing_or_empty_configuration_keeps_legacy_dependency_start_behavior(self):
        for mode in ('missing', 'empty'):
            with self.subTest(mode=mode):
                target = copy.deepcopy(TARGET)
                if mode == 'missing':
                    target.pop('staging_build_only_components')
                else:
                    target['staging_build_only_components'] = []
                server = BuildOnlyServer()
                for detail in server.details.values():
                    detail.pop('build_upgrade')
                server.after[1]['status'] = 'running'
                server.after[1]['critical_blocker'] = None
                self.assertEqual(self.deploy(server, target=target), 99)
                builds = [args['service_id'] for name, args in server.calls if name == 'rainbond_build_component']
                self.assertEqual(builds, [FRONTEND])
                starts = [args['service_ids'] for name, args in server.calls if name == 'rainbond_operate_app']
                self.assertEqual(starts, [[COLLECTOR, DEPENDENCY]])
                self.assertNotIn('rainbond_get_app_version_snapshot_detail', [name for name, _ in server.calls])

    def test_source_baseline_requires_all_real_typed_attribute_and_configuration_fields(self):
        required_types = {
            'extend_method_map': [], 'cmd': None, 'component_k8s_attributes': {},
            'service_env_map_list': {}, 'service_connect_info_map_list': {},
            'service_volume_map_list': {}, 'port_map_list': {}, 'probes': {},
        }
        for field, malformed in required_types.items():
            for missing in (False, True):
                with self.subTest(field=field, missing=missing):
                    server = BuildOnlyServer()
                    if missing:
                        server.source[1].pop(field)
                    else:
                        server.source[1][field] = malformed
                    with self.assertRaises(release.RainbondError):
                        self.deploy(server)
                    self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])
        for field in ('name', 'save_type', 'attribute_value'):
            for missing in (False, True):
                with self.subTest(attribute_field=field, missing=missing):
                    server = BuildOnlyServer()
                    if missing:
                        server.source[1]['component_k8s_attributes'][0].pop(field)
                    else:
                        server.source[1]['component_k8s_attributes'][0][field] = {'unexpected': True}
                    with self.assertRaises(release.RainbondError):
                        self.deploy(server)
                    self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_fake_or_mismatched_build_receipts_do_not_create_a_snapshot(self):
        valid = {'app_id': APP_ID, 'service_id': COLLECTOR, 'event_id': 'ev-' + COLLECTOR,
                 'is_deploy': True, 'built': True, 'create_status': 'complete'}
        for key, value in (('event_id', None), ('event_id', ''), ('event_id', ' '), ('event_id', True),
                           ('event_id', 123), ('app_id', 999), ('service_id', FRONTEND),
                           ('is_deploy', False), ('is_deploy', 'true'), ('built', False), ('built', 1)):
            with self.subTest(key=key, value=value):
                server = BuildOnlyServer()
                server.build_results[COLLECTOR] = {**valid, key: value}
                with self.assertRaises(release.RainbondError):
                    self.deploy(server)
                self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_mismatched_or_failed_collector_wait_receipts_do_not_create_a_snapshot(self):
        valid = {'app_id': APP_ID, 'service_id': COLLECTOR, 'event_id': 'ev-' + COLLECTOR, 'status': 'success'}
        for key, value in (('app_id', 999), ('service_id', FRONTEND), ('event_id', 'other-event'),
                           ('status', 'failure'), ('status', 'unknown')):
            with self.subTest(key=key, value=value):
                server = BuildOnlyServer()
                server.wait_results[COLLECTOR] = {**valid, key: value}
                with self.assertRaises(release.RainbondError):
                    self.deploy(server)
                self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_status_only_wait_and_postbuild_flag_drift_are_refused(self):
        server = BuildOnlyServer()
        server.wait_results[COLLECTOR] = {'status': 'success'}
        with self.assertRaises(release.RainbondError):
            self.deploy(server)
        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])
        server = BuildOnlyServer()
        original = server.__call__
        def changed_flag(request, timeout=None):
            params = json.loads(request.data)['params']
            if (server.collector_waited and params['name'] == 'rainbond_get_component_detail'
                    and params['arguments']['service_id'] == COLLECTOR):
                server.details[COLLECTOR]['build_upgrade'] = True
            return original(request, timeout=timeout)
        client = release.McpClient('http://fixture.invalid', 'unused', opener=changed_flag)
        with environment(), self.assertRaises(release.RainbondError):
            release.deploy_staging(client, PLUGIN, VERSION, PLAN, timeout=0, sleep=lambda _: None)
        self.assertTrue(server.collector_waited, 'policy drift must occur after the collector wait')
        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_final_collector_must_remain_closed_and_without_pods(self):
        for status in ('running', 'unknown', 'undeploy'):
            with self.subTest(status=status):
                server = BuildOnlyServer()
                server.after[1]['status'] = status
                server.health_after_collector = True
                with self.assertRaises(release.RainbondError):
                    self.deploy(server)
                self.assertTrue(server.collector_waited, 'bad final state must be injected after the collector wait')
                self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])
        server = BuildOnlyServer()
        original = server.__call__
        # Use the same transport while making Pods appear only after the build.
        def with_pod(request, timeout=None):
            params = json.loads(request.data)['params']
            if server.collector_waited and params['name'] == 'rainbond_get_component_pods':
                server.pods = {'total': 1, 'items': [{'name': 'unexpected-collector'}]}
            return original(request, timeout=timeout)
        client = release.McpClient('http://fixture.invalid', 'unused', opener=with_pod)
        with environment(), self.assertRaises(release.RainbondError):
            release.deploy_staging(client, PLUGIN, VERSION, PLAN, timeout=0, sleep=lambda _: None)
        self.assertTrue(server.collector_waited, 'unexpected Pod must appear after the collector wait')
        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_source_share_baseline_must_cover_every_health_component_once(self):
        for mode in ('missing-collector', 'missing-frontend', 'missing-dependency', 'duplicate', 'extra', 'no-version',
                     'no-image', 'no-attrs'):
            with self.subTest(mode=mode):
                server = BuildOnlyServer()
                if mode.startswith('missing-'):
                    sid = {'missing-collector': COLLECTOR, 'missing-frontend': FRONTEND,
                           'missing-dependency': DEPENDENCY}[mode]
                    server.source = [item for item in server.source if item['service_id'] != sid]
                elif mode == 'duplicate':
                    server.source.append(copy.deepcopy(server.source[1]))
                elif mode == 'extra':
                    server.source.append(share_component('extra', 'registry.example/extra:1', 'old'))
                elif mode == 'no-version':
                    server.source[1]['deploy_version'] = ''
                elif mode == 'no-image':
                    server.source[1]['image'] = ''
                else:
                    server.source[1]['component_k8s_attributes'] = []
                with self.assertRaises(release.RainbondError):
                    self.deploy(server)
                self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])
                if any(name == 'rainbond_get_app_share_info' for name, _ in server.calls):
                    self.assertIn('rainbond_giveup_app_share', [name for name, _ in server.calls])

    def test_frozen_full_spec_is_checked_on_readback_reuse_and_publication(self):
        mutations = {
            'image': lambda item: item.update(image='registry.example/other:1'),
            'version-empty': lambda item: item.update(deploy_version=''),
            'version-old': lambda item: item.update(deploy_version='previous'),
            'workload': lambda item: item.update(extend_method='stateless_multiple'),
            'attrs-empty': lambda item: item.update(component_k8s_attributes=[]),
            'attrs-type': lambda item: item['component_k8s_attributes'][0].update(save_type='yaml'),
            'attrs-value': lambda item: item['component_k8s_attributes'][0].update(attribute_value='[]'),
            'bool-as-int': lambda item: item['service_env_map_list'][0].update(is_change=1),
            'int-as-bool': lambda item: item['extend_method_map'].update(min_node=True),
            'env': lambda item: item['service_env_map_list'][0].update(attr_value='debug'),
            'volume': lambda item: item['service_volume_map_list'][0].update(volume_path='/different'),
            'command': lambda item: item.update(cmd='different-command'),
            'label': lambda item: item.update(labels={}),
            'build-flag': lambda item: item.update(build_upgrade=False),
            'status': lambda item: item.update(status='closed'),
        }
        for action in ('create', 'reuse', 'publish'):
            for mutation, apply in mutations.items():
                with self.subTest(action=action, mutation=mutation):
                    server = BuildOnlyServer(existing=action == 'reuse', publish=action == 'publish')
                    apply(server.frozen[1])
                    with self.assertRaises(release.RainbondError):
                        self.publish(server) if action == 'publish' else self.deploy(server)
                    if action == 'publish':
                        self.assert_no_market_publication(server)
            for sid in (FRONTEND, COLLECTOR, DEPENDENCY):
                with self.subTest(action=action, missing=sid):
                    server = BuildOnlyServer(existing=action == 'reuse', publish=action == 'publish')
                    server.frozen = [item for item in server.frozen if item['service_id'] != sid]
                    with self.assertRaises(release.RainbondError):
                        self.publish(server) if action == 'publish' else self.deploy(server)
                    if action == 'publish':
                        self.assert_no_market_publication(server)

    def test_frozen_delivery_metadata_is_nonempty_consistent_and_not_a_substitute_for_spec(self):
        mutations = [lambda item: item.pop('service_image'),
                     lambda item: item.update(service_image={}),
                     lambda item: item['service_image'].update(image_url=''),
                     lambda item: item.update(share_image=''),
                     lambda item: item.update(share_image='goodrain.me/wrong:version'),
                     lambda item: item.update(share_type='slug')]
        for action in ('create', 'reuse', 'publish'):
            for index, apply in enumerate(mutations):
                with self.subTest(action=action, mutation=index):
                    server = BuildOnlyServer(existing=action == 'reuse', publish=action == 'publish')
                    apply(server.frozen[1])
                    with self.assertRaises(release.RainbondError):
                        self.publish(server) if action == 'publish' else self.deploy(server)
                    if action == 'publish':
                        self.assert_no_market_publication(server)


if __name__ == '__main__':
    unittest.main()
