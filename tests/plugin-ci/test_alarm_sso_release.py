import copy
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/plugin-ci'))
import alarm_sso_release as sso  # noqa: E402

PLUGIN = 'rainbond-enterprise-alarm'
READ = 'rainbond_get_alarm_host_sso_status'
PREPARE = 'rainbond_prepare_alarm_host_sso'
TARGET = {'enterprise_id': 'a' * 32, 'team_name': 'source-team', 'region_name': 'region', 'app_id': 12,
          'components': {'n9e': 'runtime-service', 'frontend': 'frontend-service'},
          'alarm_host_sso': {'protocol': 1, 'component': 'n9e'}}
SWITCH = [('n9e', 'runtime-service', 'registry.example/n9e:next'),
          ('frontend', 'frontend-service', 'registry.example/frontend:next')]


def state(phase='unprepared'):
    return {'protocol': 1, 'phase': phase, 'binding_matches': phase == 'prepared',
            'enterprise_id': TARGET['enterprise_id'], 'team_name': TARGET['team_name'],
            'region_name': TARGET['region_name'], 'plugin_id': PLUGIN, 'app_id': TARGET['app_id'],
            'region_app_id': 'region-app', 'backend_service_id': 'runtime-service'}


class ToolFailure(Exception):
    def __init__(self, status_code=None, retryable=False):
        super().__init__('private-marker')
        self.status_code, self.retryable = status_code, retryable


class Client:
    def __init__(self, reads=None, writes=None):
        self.answers = {READ: list(reads or [state()]), PREPARE: list(writes or [state('prepared')])}
        self.calls = []

    def call(self, name, arguments):
        self.calls.append((name, copy.deepcopy(arguments)))
        answer = self.answers[name].pop(0)
        if isinstance(answer, Exception):
            raise answer
        return copy.deepcopy(answer)


def prepare(client, target=None, switch=None, env_updates=None, plugin=PLUGIN):
    return sso.prepare_source(client, plugin, copy.deepcopy(TARGET if target is None else target),
                              SWITCH if switch is None else switch, [] if env_updates is None else env_updates,
                              error_type=ToolFailure)


def exported():
    return {'annotations': {'rainbond.io/alarm-host-sso-protocol': '1'},
            'platform_plugin': {'is_platform_plugin': True, 'plugin_id': PLUGIN, 'frontend_component': 'Plugin UI'},
            'apps': [{'service_id': 'runtime-service', 'service_cname': 'N9e',
                      'service_env_map_list': [{'attr_name': 'BUSINESS', 'attr_value': 'preserve'}],
                      'service_connect_info_map_list': [],
                      'component_k8s_attributes': [{'name': 'env', 'attribute_value': '[{"name":"NORMAL","value":"preserve"}]'}]},
                     {'service_id': 'frontend-service', 'service_cname': 'Plugin UI',
                      'service_env_map_list': [], 'service_connect_info_map_list': [], 'component_k8s_attributes': []}]}


class TargetTests(unittest.TestCase):
    def test_legacy_alarm_base_and_other_plugins_make_no_calls_or_new_validation(self):
        for plugin in (PLUGIN, 'rainbond-enterprise-base', 'rainbond-enterprise-logs'):
            target = {'require_cleanup_export_validation': plugin == 'rainbond-enterprise-base'}
            client = Client()
            self.assertIsNone(prepare(client, target=target, switch=[], plugin=plugin))
            self.assertIsNone(sso.validate_target(plugin, target))
            self.assertIsNone(sso.validate_export(target, {'legacy': True}))
            self.assertEqual(client.calls, [])

    def test_nested_capability_requires_exact_integer_protocol_and_existing_unique_role(self):
        for config in (True, False, None, {}, {'protocol': 1, 'component': 'unknown'},
                       {'protocol': True, 'component': 'n9e'}, {'protocol': 1.0, 'component': 'n9e'},
                       {'protocol': '1', 'component': 'n9e'}, {'protocol': 1, 'component': 'n9e', 'url': 'private-marker'}):
            target = copy.deepcopy(TARGET)
            target['alarm_host_sso'] = config
            client = Client()
            with self.subTest(config=config), self.assertRaises(sso.AlarmSSOError) as caught:
                prepare(client, target)
            self.assertEqual(client.calls, [])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_capability_refuses_other_plugin_identity_and_bad_enterprise_or_alias(self):
        cases = []
        for enterprise in ('', 'not-hex', True, 'A' * 32):
            cases.append({**TARGET, 'enterprise_id': enterprise})
        cases.extend([{**TARGET, 'platform_plugin_id': 'other'},
                      {**TARGET, 'components': {'n9e': 'runtime-service', 'frontend': 'runtime-service'}},
                      {**TARGET, 'staging_build_only_components': ['n9e']}])
        for target in cases:
            client = Client()
            with self.subTest(target=target), self.assertRaises(sso.AlarmSSOError):
                prepare(client, target)
            self.assertEqual(client.calls, [])
        with self.assertRaises(sso.AlarmSSOError):
            sso.validate_target('rainbond-enterprise-base', TARGET)

    def test_runtime_must_be_a_single_direct_switch_not_an_environment_receiver(self):
        for switch in ([], SWITCH + [SWITCH[0]], [('n9e', 'other', 'image')],
                       [SWITCH[0], ('extra', 'runtime-service', 'image')], ['malformed']):
            client = Client()
            with self.subTest(switch=switch), self.assertRaises(sso.AlarmSSOError):
                prepare(client, switch=switch)
            self.assertEqual(client.calls, [])
        for env in ([('n9e', 'runtime-service', 'RUNTIME_IMAGE', 'image', 'runtime')],
                    [('frontend', 'frontend-service', 'RAINBOND_SSO_CONTEXT_URL', 'private-marker', 'runtime')]):
            client = Client()
            with self.assertRaises(sso.AlarmSSOError):
                prepare(client, env_updates=env)
            self.assertEqual(client.calls, [])


class PreparationTests(unittest.TestCase):
    def test_success_checks_current_identity_then_prepares_once_with_only_source_context(self):
        client = Client()
        result = prepare(client)
        self.assertEqual(result, state('prepared'))
        self.assertEqual([name for name, _ in client.calls], [READ, PREPARE])
        expected = {'team_name': TARGET['team_name'], 'region_name': TARGET['region_name'], 'app_id': 12}
        self.assertTrue(all(arguments == expected for _, arguments in client.calls))

    def test_all_owner_fields_and_types_are_checked_before_any_write(self):
        for change in ({'enterprise_id': 'b' * 32}, {'team_name': 'foreign'}, {'region_name': 'foreign'},
                       {'plugin_id': 'other'}, {'app_id': 13}, {'app_id': True}, {'app_id': '12'},
                       {'backend_service_id': 'frontend-service'}, {'region_app_id': ''},
                       {'region_app_id': True}, {'protocol': True}, {'protocol': 1.0}, {'protocol': '1'},
                       {'phase': 'unknown'}, {'binding_matches': 'false'}, {'phase': 'prepared'},
                       {'unexpected': 'private-marker'}):
            client = Client(reads=[{**state(), **change}])
            with self.subTest(change=change), self.assertRaises(sso.AlarmSSOError) as caught:
                prepare(client)
            self.assertEqual([name for name, _ in client.calls], [READ])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_preflight_failure_never_falls_back_or_writes(self):
        for failure in (ToolFailure(403), ToolFailure(404), RuntimeError('private-marker')):
            client = Client(reads=[failure])
            with self.assertRaises(sso.AlarmSSOError) as caught:
                prepare(client)
            self.assertEqual([name for name, _ in client.calls], [READ])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_unknown_write_recovers_only_once_from_a_current_matching_prepared_status(self):
        for failure in (ToolFailure(retryable=True), ToolFailure(500), ToolFailure(502), ToolFailure(503)):
            client = Client(reads=[state(), state('prepared')], writes=[failure])
            self.assertEqual(prepare(client), state('prepared'))
            self.assertEqual([name for name, _ in client.calls], [READ, PREPARE, READ])

    def test_unknown_readback_mismatch_unprepared_or_unavailable_stops_without_replay(self):
        for response in (state(), {**state('prepared'), 'backend_service_id': 'foreign'},
                         {**state('prepared'), 'region_app_id': 'new-region-app'},
                         {**state('prepared'), 'protocol': True}, ToolFailure(404), RuntimeError('private-marker')):
            client = Client(reads=[state(), response], writes=[ToolFailure(retryable=True)])
            with self.subTest(response=response), self.assertRaises(sso.AlarmSSOError) as caught:
                prepare(client)
            self.assertEqual([name for name, _ in client.calls], [READ, PREPARE, READ])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_explicit_4xx_and_unclassified_errors_never_trigger_recovery(self):
        failures = [ToolFailure(code, retryable=True) for code in (400, 401, 403, 404, 408, 409, 422, 429)]
        failures += [ToolFailure(), RuntimeError('private-marker'), TimeoutError('private-marker')]
        for failure in failures:
            client = Client(writes=[failure])
            with self.subTest(failure=failure), self.assertRaises(sso.AlarmSSOError) as caught:
                prepare(client)
            self.assertEqual([name for name, _ in client.calls], [READ, PREPARE])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_successful_but_unverified_prepare_does_not_get_a_recovery_fallback(self):
        for response in (None, {}, state(), {**state('prepared'), 'region_app_id': 'different'}):
            client = Client(writes=[response])
            with self.assertRaises(sso.AlarmSSOError):
                prepare(client)
            self.assertEqual([name for name, _ in client.calls], [READ, PREPARE])


class ReadStatusTests(unittest.TestCase):
    def test_publication_status_is_read_only_and_can_require_the_complete_prepared_proof(self):
        client = Client(reads=[state('prepared')])
        result = sso.read_source_status(client, PLUGIN, TARGET, error_type=ToolFailure, require_prepared=True)
        self.assertEqual(result, state('prepared'))
        self.assertEqual([name for name, _ in client.calls], [READ])
        client = Client()
        self.assertEqual(sso.read_source_status(client, PLUGIN, TARGET, error_type=ToolFailure), state())
        self.assertEqual([name for name, _ in client.calls], [READ])

    def test_publication_never_prepares_or_recovers_an_unprepared_or_foreign_source(self):
        for answer in (state(), {**state('prepared'), 'backend_service_id': 'foreign'},
                       {**state('prepared'), 'protocol': True}, ToolFailure(404), ToolFailure(503)):
            client = Client(reads=[answer])
            with self.subTest(answer=answer), self.assertRaises(sso.AlarmSSOError) as caught:
                sso.read_source_status(client, PLUGIN, TARGET, error_type=ToolFailure, require_prepared=True)
            self.assertEqual([name for name, _ in client.calls], [READ])
            self.assertNotIn('private-marker', str(caught.exception))

    def test_unmarked_publication_makes_no_status_request(self):
        client = Client()
        self.assertIsNone(sso.read_source_status(
            client, 'rainbond-enterprise-base', {}, error_type=ToolFailure, require_prepared=True))
        self.assertEqual(client.calls, [])


class ExportTests(unittest.TestCase):
    def test_clean_export_is_pure_and_identifies_runtime_by_actual_service_id(self):
        template, target = exported(), copy.deepcopy(TARGET)
        before = copy.deepcopy((template, target))
        self.assertTrue(sso.validate_export(target, template))
        self.assertEqual((template, target), before)

    def test_missing_wrong_protocol_plugin_or_ambiguous_runtime_is_rejected(self):
        mutations = [lambda t: t.update(annotations={}),
                     lambda t: t['annotations'].update({'rainbond.io/alarm-host-sso-protocol': True}),
                     lambda t: t['annotations'].update({'rainbond.io/alarm-host-sso-protocol': 1}),
                     lambda t: t['platform_plugin'].update(plugin_id='other'),
                     lambda t: t['apps'].pop(0),
                     lambda t: t['apps'].append(copy.deepcopy(t['apps'][0]))]
        for mutate in mutations:
            template = exported()
            mutate(template)
            with self.assertRaises(sso.AlarmSSOError):
                sso.validate_export(TARGET, template)

    def test_source_binding_in_any_component_environment_surface_is_rejected(self):
        for index in (0, 1):
            for field in ('service_env_map_list', 'service_connect_info_map_list', 'k8s_env'):
                template = exported()
                component = template['apps'][index]
                if field == 'k8s_env':
                    component['component_k8s_attributes'] = [{'name': 'env', 'attribute_value': json.dumps([
                        {'name': 'RAINBOND_SSO_REGION_APP_ID', 'valueFrom': {'secretKeyRef': {'name': 'private-marker'}}}])}]
                else:
                    component[field].append({'attr_name': 'RAINBOND_SSO_CONTEXT_URL', 'attr_value': 'private-marker'})
                with self.subTest(index=index, field=field), self.assertRaises(sso.AlarmSSOError) as caught:
                    sso.validate_export(TARGET, template)
                self.assertNotIn('private-marker', str(caught.exception))

    def test_malformed_env_attributes_and_duplicate_json_keys_fail_closed(self):
        for raw in ('not-json', '{}', '[{"name":"NORMAL","name":"OTHER"}]', '[true]', [True]):
            template = exported()
            template['apps'][0]['component_k8s_attributes'][0]['attribute_value'] = raw
            with self.subTest(raw=raw), self.assertRaises(sso.AlarmSSOError):
                sso.validate_export(TARGET, template)
        template = exported()
        template['apps'][1]['service_env_map_list'] = {'bad': 'shape'}
        with self.assertRaises(sso.AlarmSSOError):
            sso.validate_export(TARGET, template)


if __name__ == '__main__':
    unittest.main()
