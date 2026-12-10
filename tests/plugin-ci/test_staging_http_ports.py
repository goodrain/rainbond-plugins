"""Opt-in staging HTTP ports are verified before deployment and never replayed."""
import copy
import io
import json
import os
import unittest
from unittest import mock

import test_rainbond_release as fixtures

release = fixtures.rainbond_release
PLUGIN = 'rainbond-observability'
CTX = {'team_name': 'plugins', 'region_name': 'rainbond', 'app_id': 12}
OWNERS = {'backend': 'svc-backend', 'frontend': 'svc-frontend'}
DEPLOY_WRITES = {'rainbond_change_component_image', 'rainbond_build_component', 'rainbond_operate_app',
                 'rainbond_manage_component_envs', 'rainbond_create_app_share_record',
                 'rainbond_create_app_version_snapshot', 'rainbond_submit_app_share_info',
                 'rainbond_complete_app_share'}


def target(**updates):
    return {**copy.deepcopy(fixtures.TARGETS[PLUGIN]), 'staging_http_ports': {'backend': 17000}, **updates}


def port(*, service_id='svc-backend', number=17000, row_id=7, protocol='tcp', **updates):
    # Actual rainbond_manage_component_ports(operation=summary) model field names.
    return {'ID': row_id, 'tenant_id': 'tenant-id', 'service_id': service_id,
            'container_port': number, 'mapping_port': number, 'protocol': protocol,
            'port_alias': 'PORT_ALIAS', 'is_inner_service': True, 'is_outer_service': False,
            'k8s_service_name': 'internal-service-' + service_id, **updates}


class PortServer(fixtures.FakeServer):
    def __init__(self):
        super().__init__(fixtures.happy_answers())
        self.details = {sid: {'service_id': sid, 'app_id': CTX['app_id'], 'arch': 'amd64',
                              'service_source': 'docker_image'} for sid in OWNERS.values()}
        self.health = fixtures.health(*OWNERS.values())
        self.rows = {'svc-backend': [port()],
                     'svc-frontend': [port(service_id='svc-frontend', number=18000, row_id=8)]}
        self.summary_overrides = {}
        self.after_write = None
        self.write_result = None
        self.update_count = 0

    def __call__(self, request, timeout=None):
        params = json.loads(request.data)['params']
        name, args = params['name'], params['arguments']
        if name == 'rainbond_get_app_health_overview':
            self.answers[name] = copy.deepcopy(self.health)
        elif name == 'rainbond_get_component_detail':
            self.answers[name] = copy.deepcopy(self.details[args['service_id']])
        elif name == 'rainbond_manage_component_ports':
            sid = args['service_id']
            if args['operation'] == 'summary':
                self.answers[name] = self.summary_overrides.get(sid, {
                    'service_id': sid, 'ports': {'items': copy.deepcopy(self.rows[sid]), 'total': len(self.rows[sid])}})
            else:
                self.update_count += 1
                for row in self.rows[sid]:
                    if row['container_port'] == args['port']:
                        row['protocol'] = args['protocol']
                if self.after_write:
                    self.after_write(self, sid)
                self.answers[name] = self.write_result if self.write_result is not None else copy.deepcopy(self.rows[sid][0])
        return super().__call__(request, timeout=timeout)


class StagingHttpPortsTest(unittest.TestCase):
    def setUp(self):
        self.output = io.StringIO()
        stderr = mock.patch('sys.stderr', self.output)
        stderr.start()
        self.addCleanup(stderr.stop)

    def ensure(self, server, selected=None, owners=None, details=None):
        client = release.McpClient('http://staging', 'unused', opener=server)
        return release.ensure_staging_http_ports(
            client, CTX, target() if selected is None else selected,
            {'backend': 'svc-backend'} if owners is None else owners, server.details if details is None else details)

    def port_calls(self, server):
        return [args for name, args in server.calls if name == 'rainbond_manage_component_ports']

    def assert_no_update(self, server):
        self.assertEqual([args for args in self.port_calls(server) if args['operation'] != 'summary'], [])
        self.assertEqual(server.update_count, 0)

    def test_absent_opt_in_adds_no_remote_calls(self):
        server = PortServer()
        self.ensure(server, copy.deepcopy(fixtures.TARGETS[PLUGIN]))
        self.assertEqual(server.calls, [])

    def test_invalid_role_port_and_aliased_ids_are_rejected_before_remote_calls(self):
        fields = (None, [], False, 'backend', {}, {'missing': 17000}, {'': 17000},
                  {'backend': True}, {'backend': '17000'}, {'backend': 0}, {'backend': -1},
                  {'backend': 65536}, {'backend': 17000.0}, {'backend': None})
        for value in fields:
            with self.subTest(value=value), mock.patch.dict(os.environ, {
                    'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: target(staging_http_ports=value)})}, clear=True):
                with self.assertRaises(release.RainbondError):
                    release.load_target(PLUGIN)
        aliased = target(components={'backend': 'svc-backend', 'frontend': 'svc-backend'})
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: aliased})}, clear=True):
            with self.assertRaises(release.RainbondError):
                release.load_target(PLUGIN)

    def test_plan_selection_rejects_non_direct_duplicate_or_build_only_roles(self):
        good = [('backend', 'svc-backend', 'reg/backend:2.3.0'), ('frontend', 'svc-frontend', 'reg/frontend:2.3.0')]
        self.assertEqual(release.staging_http_components(target(), good), {'backend': 'svc-backend'})
        cases = [(target(), good[1:]),
                 (target(), good + [good[0]]),
                 (target(), [('backend', 'other', 'reg/backend:2.3.0')]),
                 (target(staging_build_only_components=['backend']), good)]
        for selected, switch in cases:
            with self.subTest(selected=selected, switch=switch):
                with self.assertRaises(release.RainbondError):
                    release.staging_http_components(selected, switch)

    def test_selected_role_requires_direct_image_ownership(self):
        for owners in ({}, {'frontend': 'svc-frontend'}, {'backend': 'some-other-id'}):
            with self.subTest(owners=owners):
                server = PortServer()
                with self.assertRaises(release.RainbondError):
                    self.ensure(server, owners=owners)
                self.assertEqual(server.calls, [])

    def test_http_is_read_only_and_update_uses_container_number_not_row_id(self):
        for protocol in ('http', 'tcp', 'stream'):
            with self.subTest(protocol=protocol):
                server = PortServer()
                server.rows['svc-backend'][0]['protocol'] = protocol
                before = copy.deepcopy(server.rows)
                self.ensure(server)
                writes = [args for args in self.port_calls(server) if args['operation'] == 'update_protocol']
                if protocol == 'http':
                    self.assert_no_update(server)
                    self.assertEqual(server.rows, before)
                else:
                    self.assertEqual(writes, [{**CTX, 'service_id': 'svc-backend', 'operation': 'update_protocol',
                                               'port': 17000, 'protocol': 'http'}])
                    before['svc-backend'][0]['protocol'] = 'http'
                    self.assertEqual(server.rows, before)
                    self.assertEqual(server.update_count, 1)
                    self.assertEqual(self.port_calls(server)[-1]['operation'], 'summary')

    def test_all_selected_summaries_precede_any_update(self):
        server = PortServer()
        self.ensure(server, target(staging_http_ports={'backend': 17000, 'frontend': 18000}), owners=OWNERS)
        calls = self.port_calls(server)
        self.assertEqual([args['operation'] for args in calls[:2]], ['summary', 'summary'])
        self.assertEqual({args['service_id'] for args in calls[:2]}, set(OWNERS.values()))
        self.assertEqual(server.update_count, 2)

    def test_invalid_second_selected_port_blocks_all_writes(self):
        server = PortServer()
        server.rows['svc-frontend'][0]['is_outer_service'] = True
        with self.assertRaises(release.RainbondError):
            self.ensure(server, target(staging_http_ports={'backend': 17000, 'frontend': 18000}), owners=OWNERS)
        self.assert_no_update(server)

    def test_existing_http_outer_service_is_preserved_without_update(self):
        server = PortServer()
        server.rows['svc-backend'][0].update(protocol='http', is_outer_service=True)
        before = copy.deepcopy(server.rows)
        self.ensure(server)
        self.assert_no_update(server)
        self.assertEqual(server.rows, before)

    def test_bad_summary_shapes_and_identity_are_rejected_without_raw_data(self):
        valid = {'service_id': 'svc-backend', 'ports': {'items': [port()], 'total': 1}}
        bad = (None, {}, {'service_id': 'other', 'ports': valid['ports']},
               {'service_id': 'svc-backend', 'ports': {'items': [port()], 'total': True}},
               {'service_id': 'svc-backend', 'ports': {'items': [port()], 'total': 2}},
               {'service_id': 'svc-backend', 'ports': {'items': None, 'total': 0}},
               {'service_id': 'svc-backend', 'ports': {'items': [port(opaque_number=float('nan'))], 'total': 1}},
               Exception('PRIVATE_PORT_RESPONSE'))
        for summary in bad:
            with self.subTest(summary=summary):
                server = PortServer()
                server.summary_overrides['svc-backend'] = summary
                with self.assertRaises(release.RainbondError) as error:
                    self.ensure(server)
                self.assertNotIn('PRIVATE_PORT_RESPONSE', str(error.exception) + self.output.getvalue())
                self.assert_no_update(server)

    def test_missing_duplicate_unsafe_or_unknown_port_metadata_is_not_changed(self):
        cases = [[], [port(), port(row_id=9)], [port(number=17001)],
                 [port(service_id='other')], [port(ID=True)], [port(is_inner_service=False)],
                 [port(is_inner_service=1)], [port(is_outer_service=True)], [port(is_outer_service=0)],
                 [port(k8s_service_name='')], [port(k8s_service_name=None)],
                 [port(protocol='https')], [port(protocol='grpc')], [port(protocol='unknown')]]
        for rows in cases:
            with self.subTest(rows=rows):
                server = PortServer()
                server.rows['svc-backend'] = rows
                with self.assertRaises(release.RainbondError):
                    self.ensure(server)
                self.assert_no_update(server)

    def test_component_and_membership_identity_failures_precede_update(self):
        for changes in ({'service_id': 'other'}, {'app_id': 99}, {'service_source': 'source_code'}):
            with self.subTest(changes=changes):
                server = PortServer()
                server.details['svc-backend'].update(changes)
                with self.assertRaises(release.RainbondError):
                    self.ensure(server)
                self.assert_no_update(server)
        for components in ([], [{'service_id': 'other'}], [{'service_id': 'svc-backend'}] * 2):
            with self.subTest(components=components):
                server = PortServer()
                server.health = {'components': components}
                with self.assertRaises(release.RainbondError):
                    self.ensure(server)
                self.assert_no_update(server)

    def test_post_write_readback_preserves_selected_metadata_and_every_other_port(self):
        changes = (lambda server, sid: server.rows[sid][0].update(ID=99),
                   lambda server, sid: server.rows[sid][0].update(mapping_port=17001),
                   lambda server, sid: server.rows[sid][0].update(is_inner_service=False),
                   lambda server, sid: server.rows[sid][0].update(is_outer_service=True),
                   lambda server, sid: server.rows[sid][0].update(port_alias='changed'),
                   lambda server, sid: server.rows[sid][0].update(k8s_service_name='changed'),
                   lambda server, sid: server.rows[sid][1].update(protocol='http'),
                   lambda server, sid: server.rows[sid][1].update(is_outer_service=0),
                   lambda server, sid: server.rows[sid][1].update(mapping_port=float(server.rows[sid][1]['mapping_port'])),
                   lambda server, sid: server.rows[sid].pop())
        for change in changes:
            with self.subTest(change=change):
                server = PortServer()
                server.rows['svc-backend'].append(port(number=19000, row_id=9, protocol='stream'))
                server.after_write = change
                with self.assertRaises(release.RainbondError):
                    self.ensure(server)
                self.assertEqual(server.update_count, 1)
                self.assertEqual(self.port_calls(server)[-1]['operation'], 'summary')

    def test_unknown_write_is_never_replayed_or_exposed(self):
        server = PortServer()
        server.write_result = Exception('PRIVATE_UNKNOWN_WRITE_RESPONSE')
        with self.assertRaises(release.RainbondError) as error:
            self.ensure(server)
        self.assertEqual(server.update_count, 1)
        self.assertNotIn('PRIVATE_UNKNOWN_WRITE_RESPONSE', str(error.exception) + self.output.getvalue())
        self.assertFalse(DEPLOY_WRITES & {name for name, _ in server.calls})


class FrozenPortServer(PortServer):
    """Frozen port fields match the sanitized actual snapshot; row ID/mapping_port are absent."""
    def __init__(self, *, existing=False, publish=False, architecture='amd64'):
        super().__init__()
        if publish:
            self.answers.update(fixtures.DeployStagingTest().publish_answers())
        for sid, detail in self.details.items():
            detail.update(arch=architecture, service_cname=sid)
        self.rows['svc-backend'][0]['protocol'] = 'http'
        self.frozen = [{
            'service_id': sid, 'service_cname': sid, 'arch': architecture,
            'port_map_list': [{key: value for key, value in row.items()
                               if key in {'container_port', 'protocol', 'is_inner_service', 'is_outer_service',
                                          'k8s_service_name', 'port_alias'}} for row in self.rows[sid]],
        } for sid in OWNERS.values()]
        self.architecture = architecture
        self.snapshot_error = None
        self.answers['rainbond_list_app_version_snapshots'] = {'items': [{
            'version_id': 42, 'version': '2.3.0', 'app_model_id': 'hidden-template',
        }]} if existing or publish else {'items': []}
        self.answers['rainbond_list_platform_plugins'] = {'items': [{
            'plugin_id': PLUGIN, 'installed': True, 'status': 'RUNNING', 'app_id': CTX['app_id'],
            'plugin_type': 'JSInject', 'plugin_views': ['Platform'],
            'latest_version': '2.3.0', 'app_key': 'store-app',
        }]}
        self.answers['rainbond_query_app_model_versions'] = {
            'app_model': {'arch': architecture}, 'items': [{'version': '2.2.9'}]}

    def __call__(self, request, timeout=None):
        params = json.loads(request.data)['params']
        if params['name'] == 'rainbond_get_app_version_snapshot_detail':
            self.answers[params['name']] = self.snapshot_error if self.snapshot_error is not None else {
                'detail': {'template': {'arch': self.architecture, 'apps': copy.deepcopy(self.frozen)}}}
        return super().__call__(request, timeout=timeout)


class FrozenHttpPortsTest(unittest.TestCase):
    def configured(self, architecture='amd64'):
        selected = target(arch=architecture)
        selected['market']['arch'] = architecture
        return selected

    def client(self, server):
        return release.McpClient('http://staging', 'unused', opener=server)

    def run_stage(self, server, architecture='amd64', plan=None):
        clock = fixtures.FakeClock()
        with mock.patch.dict(os.environ, {
                'RELEASE_ARCHITECTURE': architecture,
                'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: self.configured(architecture)}),
        }, clear=True), mock.patch.object(release.time, 'monotonic', side_effect=lambda: clock.now):
            images = {'backend': 'reg/backend:2.3.0', 'frontend': 'reg/frontend:2.3.0'} if plan is None else plan
            return release.deploy_staging(self.client(server), PLUGIN, '2.3.0', images,
                                          timeout=25, sleep=clock.sleep)

    def run_publish(self, server, architecture='amd64'):
        with mock.patch.dict(os.environ, {
                'RELEASE_ARCHITECTURE': architecture,
                'PLUGIN_STAGING_TARGETS': json.dumps({PLUGIN: self.configured(architecture)}),
        }, clear=True):
            return release.publish(self.client(server), PLUGIN, '2.3.0', sleep=lambda _: None)

    def test_frozen_guard_absent_is_noop_and_expected_source_skips_live_reads(self):
        client = mock.Mock()
        release.verify_snapshot_http_ports(client, CTX, 42, fixtures.TARGETS[PLUGIN])
        client.call.assert_not_called()
        server = FrozenPortServer()
        self.assertNotIn('ID', server.frozen[0]['port_map_list'][0])
        self.assertNotIn('mapping_port', server.frozen[0]['port_map_list'][0])
        expected = {'backend': copy.deepcopy(server.rows['svc-backend'][0])}
        release.verify_snapshot_http_ports(self.client(server), CTX, 42, target(), expected)
        self.assertEqual([name for name, _ in server.calls], ['rainbond_get_app_version_snapshot_detail'])

    def test_frozen_guard_rejects_wrong_source_identity_and_port_contract(self):
        mutations = (
            lambda server: server.frozen[0].update(service_id='other-source'),
            lambda server: server.frozen.append(copy.deepcopy(server.frozen[0])),
            lambda server: server.frozen[0]['port_map_list'].append(copy.deepcopy(server.frozen[0]['port_map_list'][0])),
            lambda server: server.frozen[0]['port_map_list'][0].update(protocol='tcp'),
            lambda server: server.frozen[0]['port_map_list'][0].update(is_inner_service='true'),
            lambda server: server.frozen[0]['port_map_list'][0].update(is_outer_service=True),
            lambda server: server.frozen[0]['port_map_list'][0].update(k8s_service_name='different-service'),
            lambda server: server.frozen[0]['port_map_list'][0].update(port_alias='different-alias'),
        )
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                server = FrozenPortServer()
                expected = {'backend': copy.deepcopy(server.rows['svc-backend'][0])}
                mutate(server)
                before = copy.deepcopy(server.frozen)
                with self.assertRaises(release.RainbondError):
                    release.verify_snapshot_http_ports(self.client(server), CTX, 42, target(), expected)
                self.assertEqual(server.frozen, before)
                self.assertEqual(server.update_count, 0)

    def test_standalone_guard_requires_live_http_without_changing_source_or_exposing_errors(self):
        for source_tcp, error in ((True, None), (False, Exception('PRIVATE_FROZEN_RESPONSE'))):
            with self.subTest(source_tcp=source_tcp):
                server = FrozenPortServer()
                if source_tcp:
                    server.rows['svc-backend'][0]['protocol'] = 'tcp'
                server.snapshot_error = error
                with self.assertRaises(release.RainbondError) as raised:
                    release.verify_snapshot_http_ports(self.client(server), CTX, 42, target())
                self.assertNotIn('PRIVATE_FROZEN_RESPONSE', str(raised.exception))
                self.assertEqual(server.update_count, 0)
                self.assertFalse(DEPLOY_WRITES & {name for name, _ in server.calls})

    def test_bad_existing_snapshot_cannot_be_reused_or_repaired_in_memory(self):
        server = FrozenPortServer(existing=True)
        server.frozen[0]['port_map_list'][0]['protocol'] = 'tcp'
        before = copy.deepcopy(server.frozen)
        with self.assertRaises(release.RainbondError):
            self.run_stage(server)
        names = [name for name, _ in server.calls]
        self.assertIn('rainbond_get_app_version_snapshot_detail', names)
        self.assertNotIn('rainbond_create_app_version_snapshot', names)
        self.assertEqual(server.frozen, before)

    def test_bad_new_snapshot_readback_fails_after_creation(self):
        server = FrozenPortServer()
        server.frozen[0]['port_map_list'][0]['protocol'] = 'tcp'
        with self.assertRaises(release.RainbondError):
            self.run_stage(server)
        names = [name for name, _ in server.calls]
        self.assertEqual(names.count('rainbond_create_app_version_snapshot'), 1)
        self.assertGreater(names.index('rainbond_get_app_version_snapshot_detail'),
                           names.index('rainbond_create_app_version_snapshot'))

    def test_publish_bad_snapshot_stops_before_any_share_write(self):
        server = FrozenPortServer(publish=True)
        server.frozen[0]['port_map_list'][0]['protocol'] = 'tcp'
        with self.assertRaises(release.RainbondError):
            self.run_publish(server)
        self.assertFalse(DEPLOY_WRITES & {name for name, _ in server.calls})
        self.assertEqual(server.update_count, 0)

    def test_unsafe_or_unknown_port_update_stops_before_every_deployment_write(self):
        for unknown_write in (False, True):
            with self.subTest(unknown_write=unknown_write):
                server = FrozenPortServer()
                server.rows['svc-backend'][0]['protocol'] = 'tcp'
                if unknown_write:
                    server.write_result = Exception('PRIVATE_UNKNOWN_WRITE_RESPONSE')
                else:
                    server.rows['svc-backend'][0]['is_outer_service'] = True
                with self.assertRaises(release.RainbondError) as error:
                    self.run_stage(server)
                self.assertNotIn('PRIVATE_UNKNOWN_WRITE_RESPONSE', str(error.exception))
                self.assertFalse(DEPLOY_WRITES & {name for name, _ in server.calls})
                self.assertEqual(server.update_count, 1 if unknown_write else 0)

    def test_port_update_is_fully_verified_before_direct_image_and_env_receiver_writes(self):
        server = FrozenPortServer()
        server.rows['svc-backend'][0]['protocol'] = 'tcp'
        plan = [{'component': 'backend', 'image': 'reg/backend:2.3.0'},
                {'component': 'runtime', 'image': 'reg/runtime:2.3.0',
                 'env': {'component': 'frontend', 'name': 'RUNTIME_IMAGE'}}]
        self.assertEqual(self.run_stage(server, plan=plan), 99)
        port_calls = [(index, args) for index, (name, args) in enumerate(server.calls)
                      if name == 'rainbond_manage_component_ports']
        self.assertEqual([args['operation'] for _, args in port_calls], ['summary', 'update_protocol', 'summary'])
        self.assertEqual(server.update_count, 1)
        first_deployment_write = next(index for index, (name, _) in enumerate(server.calls) if name in DEPLOY_WRITES)
        self.assertLess(port_calls[-1][0], first_deployment_write)
        env = [args for name, args in server.calls if name == 'rainbond_manage_component_envs']
        self.assertEqual([(args['service_id'], args['attr_name'], args['attr_value']) for args in env],
                         [('svc-frontend', 'RUNTIME_IMAGE', 'reg/runtime:2.3.0')])
        self.assertEqual([args['service_id'] for name, args in server.calls if name == 'rainbond_change_component_image'],
                         ['svc-backend'])
        self.assertEqual([args['service_id'] for name, args in server.calls if name == 'rainbond_build_component'],
                         ['svc-backend', 'svc-frontend'])

    def test_both_architectures_keep_normal_deployment_and_publication_when_verified(self):
        for architecture in ('amd64', 'arm64'):
            with self.subTest(architecture=architecture):
                stage = FrozenPortServer(architecture=architecture)
                stage.rows['svc-backend'][0]['protocol'] = 'tcp'
                self.assertEqual(self.run_stage(stage, architecture), 99)
                names = [name for name, _ in stage.calls]
                self.assertEqual(stage.update_count, 1)
                update = next(index for index, (name, args) in enumerate(stage.calls)
                              if name == 'rainbond_manage_component_ports' and args['operation'] == 'update_protocol')
                self.assertLess(update, names.index('rainbond_change_component_image'))
                self.assertIn('rainbond_create_app_version_snapshot', names)
                published = FrozenPortServer(publish=True, architecture=architecture)
                self.assertEqual(self.run_publish(published, architecture), {'completed': True})
                self.assertEqual([name for name, _ in published.calls].count('rainbond_complete_app_share'), 1)
                self.assertEqual(published.update_count, 0)


if __name__ == '__main__':
    unittest.main()
