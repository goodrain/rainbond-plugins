"""Portable ConfigMap packaging through the normal snapshot/share API."""
import copy
import io
import json
import os
import unittest
from unittest import mock

import test_rainbond_release as fixtures

release = fixtures.rainbond_release


CONFIGMAP = '''apiVersion: v1
kind: ConfigMap
metadata:
  name: logs-config
  namespace: source-team
  uid: source-object-id
  resourceVersion: '871'
  generation: 2
  creationTimestamp: 2026-12-08T12:00:00Z
  deletionTimestamp: null
  deletionGracePeriodSeconds: 0
  selfLink: /api/v1/namespaces/source-team/configmaps/logs-config
  managedFields:
    - manager: kube-controller
      operation: Update
  labels:
    app: logs
  annotations:
    checksum/config: functional-checksum
    example.invalid/enabled: 'on'
    kubectl.kubernetes.io/last-applied-configuration: private-applied-document
data:
  config.yaml: |
    server:
      endpoint: https://logs.example.invalid
    metadata:
      namespace: preserve-this-data
    format: "日志 \\n %Y-%m-%d"
  literal: 'yes'
  whitespace: " trailing  \\n"
binaryData:
  payload: AAEC/w==
immutable: false
'''
RESOURCE = {'kind': 'ConfigMap', 'name': 'logs-config', 'content': CONFIGMAP,
            'state': 1, 'error_overview': None}
ALLOWLIST = [{'kind': 'ConfigMap', 'name': 'logs-config'}]
GENERATED = {'namespace', 'uid', 'resourceVersion', 'generation', 'creationTimestamp',
             'deletionTimestamp', 'deletionGracePeriodSeconds', 'selfLink', 'managedFields'}


def target_env(enabled=True):
    target = {**fixtures.TARGETS['rainbond-observability'],
              'snapshot_resource_allowlist': ALLOWLIST,
              'snapshot_resource_normalize_metadata': enabled}
    return mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({'rainbond-observability': target})},
                           clear=True)


class SnapshotResourceNormalizationTest(unittest.TestCase):
    def yaml(self, content):
        import yaml
        return yaml.safe_load(content)

    def portable(self):
        return release.normalize_snapshot_resources([RESOURCE])[0]

    def test_configmap_roundtrip_changes_only_generated_root_metadata(self):
        original = copy.deepcopy(RESOURCE)
        result = self.portable()
        before, after = self.yaml(CONFIGMAP), self.yaml(result['content'])
        expected = copy.deepcopy(before)
        for key in GENERATED:
            del expected['metadata'][key]
        del expected['metadata']['annotations']['kubectl.kubernetes.io/last-applied-configuration']
        self.assertEqual(after, expected)
        self.assertEqual(after['data'], before['data'])
        self.assertEqual(after['binaryData'], before['binaryData'])
        self.assertEqual({k: v for k, v in result.items() if k != 'content'},
                         {k: v for k, v in RESOURCE.items() if k != 'content'})
        self.assertEqual(RESOURCE, original)
        self.assertEqual(release.normalize_snapshot_resources([result]), [result])

    def owned_resource(self):
        import yaml
        document = self.yaml(self.portable()['content'])
        document['metadata']['ownerReferences'] = [{
            'apiVersion': 'apps/v1', 'kind': 'Deployment', 'name': 'source-owner',
            'uid': 'source-owner-uid', 'controller': True, 'blockOwnerDeletion': True,
        }]
        return {**RESOURCE, 'content': yaml.safe_dump(document)}

    def test_owner_references_reject_source_and_frozen_content_without_exposure(self):
        for verify_only in (False, True):
            resource = self.owned_resource()
            original = copy.deepcopy(resource)
            with self.subTest(verify_only=verify_only):
                with self.assertRaisesRegex(release.RainbondError, 'ownerReferences') as error:
                    release.normalize_snapshot_resources([resource], verify_only=verify_only)
                self.assertNotIn('source-owner', str(error.exception))
                self.assertEqual(resource, original)

    def test_empty_owner_references_and_functional_finalizers_are_preserved(self):
        import yaml
        document = self.yaml(self.portable()['content'])
        document['metadata']['ownerReferences'] = []
        document['metadata']['finalizers'] = ['example.invalid/cleanup']
        resource = {**RESOURCE, 'content': yaml.safe_dump(document)}
        normalized = release.normalize_snapshot_resources([resource])[0]
        self.assertEqual(self.yaml(normalized['content']), document)
        self.assertEqual(release.normalize_snapshot_resources([normalized], verify_only=True), [normalized])

    def test_generated_fields_and_last_applied_are_rejected_in_frozen_content_even_if_null(self):
        for field in GENERATED | {'last-applied'}:
            with self.subTest(field=field):
                document = self.yaml(self.portable()['content'])
                if field == 'last-applied':
                    document['metadata']['annotations']['kubectl.kubernetes.io/last-applied-configuration'] = ''
                else:
                    document['metadata'][field] = None
                import yaml
                dirty = {**RESOURCE, 'content': yaml.safe_dump(document)}
                with self.assertRaisesRegex(release.RainbondError, 'portable'):
                    release.normalize_snapshot_resources([dirty], verify_only=True)

    def test_yaml_errors_identity_mismatch_aliases_and_secret_are_rejected_without_content(self):
        invalid = [
            {**RESOURCE, 'content': 'metadata: [PRIVATE_RESOURCE_CONTENT'},
            {**RESOURCE, 'content': CONFIGMAP + '\nkind: Secret\n'},
            {**RESOURCE, 'content': CONFIGMAP + '\n---\nkind: Secret\n'},
            {**RESOURCE, 'content': '- PRIVATE_RESOURCE_CONTENT'},
            {**RESOURCE, 'kind': 'Job'},
            {**RESOURCE, 'name': 'different'},
            {**RESOURCE, 'content': '!!python/object/apply:os.system [PRIVATE_RESOURCE_CONTENT]'},
            {**RESOURCE, 'content': 'kind: ConfigMap\nmetadata: &meta {name: logs-config}\ndata: *meta\n'},
            {**RESOURCE, 'content': 'kind: ConfigMap\nmetadata: null\n'},
            {'kind': 'Secret', 'name': 'private', 'content': 'apiVersion: v1\nkind: Secret\nmetadata: {name: private}\n'},
            {**RESOURCE, 'content': CONFIGMAP.replace("  literal: 'yes'", '  literal: true')},
        ]
        for resource in invalid:
            with self.subTest(content=invalid.index(resource)):
                with self.assertRaises(release.RainbondError) as error:
                    release.normalize_snapshot_resources([resource])
                self.assertNotIn('PRIVATE_RESOURCE_CONTENT', str(error.exception))
                self.assertNotIn('private-applied-document', str(error.exception))

    def test_yaml_dependency_is_lazy_and_missing_dependency_fails_closed(self):
        with mock.patch.dict('sys.modules', {'yaml': None}):
            with target_env(False):
                self.assertFalse(release.load_target('rainbond-observability')['snapshot_resource_normalize_metadata'])
            with self.assertRaisesRegex(release.RainbondError, 'PyYAML'):
                release.normalize_snapshot_resources([RESOURCE])

    def test_missing_parser_refuses_before_deployment_or_publication_calls(self):
        for action in ('deploy', 'publish'):
            client = mock.Mock()
            with self.subTest(action=action), target_env(), mock.patch.dict('sys.modules', {'yaml': None}):
                with self.assertRaisesRegex(release.RainbondError, 'PyYAML'):
                    if action == 'deploy':
                        release.deploy_staging(client, 'rainbond-observability', '2.3.0', {'backend': 'b'})
                    else:
                        release.publish(client, 'rainbond-observability', '2.3.0')
            client.call.assert_not_called()

    def test_target_option_is_strict_boolean_and_requires_an_allowlist(self):
        for value in (None, 0, 1, 'true', [], {}):
            target = {**fixtures.TARGETS['rainbond-observability'],
                      'snapshot_resource_allowlist': ALLOWLIST, 'snapshot_resource_normalize_metadata': value}
            with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({'rainbond-observability': target})},
                                 clear=True), self.subTest(value=value):
                with self.assertRaisesRegex(release.RainbondError, 'snapshot_resource_normalize_metadata'):
                    release.load_target('rainbond-observability')
        target = {**fixtures.TARGETS['rainbond-observability'], 'snapshot_resource_normalize_metadata': True}
        with mock.patch.dict(os.environ, {'PLUGIN_STAGING_TARGETS': json.dumps({'rainbond-observability': target})},
                             clear=True), self.assertRaisesRegex(release.RainbondError, 'snapshot_resource_allowlist'):
            release.load_target('rainbond-observability')

    def snapshot_answers(self, *, frozen, existing=False):
        answers = fixtures.happy_answers()
        answers['rainbond_get_app_share_info'] = {'share_info': {'share_k8s_resources': [
            RESOURCE, {'kind': 'Secret', 'name': 'not-allowed', 'content': 'PRIVATE_RESOURCE_CONTENT'},
            {'kind': 'Service', 'name': 'not-allowed', 'content': 'OTHER_RESOURCE_CONTENT'}]}}
        answers['rainbond_get_app_version_snapshot_detail'] = {'detail': {'template': {'k8s_resources': frozen}}}
        if existing:
            answers['rainbond_list_app_version_snapshots'] = {'items': [{'version_id': 42, 'version': '2.3.0'}]}
        return answers

    def deploy(self, server):
        client = release.McpClient('http://staging.invalid', 'unused', opener=server)
        return release.deploy_staging(client, 'rainbond-observability', '2.3.0', {'backend': 'b'}, sleep=lambda _: None)

    def test_new_snapshot_gets_only_portable_allowlisted_content_and_source_is_unchanged(self):
        answers = self.snapshot_answers(frozen=[self.portable()])
        original = copy.deepcopy(answers['rainbond_get_app_share_info'])
        server = fixtures.FakeServer(answers)
        with target_env(), mock.patch('sys.stderr', new_callable=io.StringIO) as stderr:
            self.assertEqual(self.deploy(server), 99)
        snapshot = next(args for name, args in server.calls if name == 'rainbond_create_app_version_snapshot')
        self.assertEqual(snapshot['share_k8s_resources'], [self.portable()])
        self.assertEqual(answers['rainbond_get_app_share_info'], original)
        self.assertNotIn('private-applied-document', stderr.getvalue())
        self.assertNotIn('PRIVATE_RESOURCE_CONTENT', stderr.getvalue())

    def test_invalid_selected_source_stops_before_snapshot_and_always_gives_up_draft(self):
        answers = self.snapshot_answers(frozen=[])
        answers['rainbond_get_app_share_info']['share_info']['share_k8s_resources'][0] = {
            **RESOURCE, 'content': 'metadata: [PRIVATE_RESOURCE_CONTENT'}
        server = fixtures.FakeServer(answers)
        with target_env(), self.assertRaisesRegex(release.RainbondError, 'safe YAML') as error:
            self.deploy(server)
        self.assertNotIn('PRIVATE_RESOURCE_CONTENT', str(error.exception))
        names = [name for name, _ in server.calls]
        self.assertIn('rainbond_giveup_app_share', names)
        self.assertNotIn('rainbond_create_app_version_snapshot', names)

    def test_owned_selected_source_stops_before_snapshot_without_deleting_ownership(self):
        resource = self.owned_resource()
        original = copy.deepcopy(resource)
        answers = self.snapshot_answers(frozen=[])
        answers['rainbond_get_app_share_info']['share_info']['share_k8s_resources'][0] = resource
        server = fixtures.FakeServer(answers)
        with target_env(), self.assertRaisesRegex(release.RainbondError, 'ownerReferences'):
            self.deploy(server)
        self.assertEqual(resource, original)
        names = [name for name, _ in server.calls]
        self.assertIn('rainbond_giveup_app_share', names)
        self.assertNotIn('rainbond_create_app_version_snapshot', names)

    def test_owned_frozen_snapshot_is_rejected_on_readback_reuse_and_publication(self):
        for action in ('create', 'reuse', 'publish'):
            with self.subTest(action=action):
                answers = self.snapshot_answers(frozen=[self.owned_resource()], existing=action == 'reuse')
                if action == 'publish':
                    answers['rainbond_list_app_version_snapshots'] = {'items': [{'version_id': 42, 'version': '2.3.0'}]}
                server = fixtures.FakeServer(answers)
                with target_env(), self.assertRaisesRegex(release.RainbondError, 'ownerReferences'):
                    if action == 'publish':
                        release.publish(release.McpClient('http://staging.invalid', 'unused', opener=server),
                                        'rainbond-observability', '2.3.0', version_id=42)
                    else:
                        self.deploy(server)
                names = [name for name, _ in server.calls]
                if action != 'create':
                    self.assertNotIn('rainbond_create_app_version_snapshot', names)
                if action == 'publish':
                    self.assertEqual(names, ['rainbond_list_app_version_snapshots',
                                             'rainbond_get_app_version_snapshot_detail'])

    def test_portable_frozen_snapshot_allows_normal_publication(self):
        answers = fixtures.DeployStagingTest().publish_answers()
        answers['rainbond_get_app_version_snapshot_detail'] = {
            'detail': {'template': {'k8s_resources': [self.portable()]}}}
        server = fixtures.FakeServer(answers)
        with target_env():
            release.publish(release.McpClient('http://staging.invalid', 'unused', opener=server),
                            'rainbond-observability', '2.3.0', version_id=42, sleep=lambda _: None)
        names = [name for name, _ in server.calls]
        self.assertLess(names.index('rainbond_get_app_version_snapshot_detail'),
                        names.index('rainbond_create_app_share_record'))
        self.assertIn('rainbond_complete_app_share', names)

    def test_disabled_option_retains_the_original_content_without_loading_yaml(self):
        server = fixtures.FakeServer(self.snapshot_answers(frozen=[RESOURCE]))
        with target_env(False), mock.patch.dict('sys.modules', {'yaml': None}):
            self.assertEqual(self.deploy(server), 99)
        snapshot = next(args for name, args in server.calls if name == 'rainbond_create_app_version_snapshot')
        self.assertEqual(snapshot['share_k8s_resources'], [RESOURCE])

    def test_existing_portable_snapshot_compares_semantics_and_reuses_without_creating(self):
        portable = self.portable()
        # A platform formatting change does not alter the frozen resource.
        frozen = {**portable, 'content': '# template serialization\n' + portable['content']}
        server = fixtures.FakeServer(self.snapshot_answers(frozen=[frozen], existing=True))
        with target_env():
            self.assertEqual(self.deploy(server), 42)
        self.assertNotIn('rainbond_create_app_version_snapshot', [name for name, _ in server.calls])

    def test_dirty_frozen_snapshot_is_refused_on_create_reuse_and_publish(self):
        for action in ('create', 'reuse', 'publish'):
            with self.subTest(action=action):
                answers = self.snapshot_answers(frozen=[RESOURCE], existing=action == 'reuse')
                if action == 'publish':
                    answers['rainbond_list_app_version_snapshots'] = {'items': [{'version_id': 42, 'version': '2.3.0'}]}
                server = fixtures.FakeServer(answers)
                with target_env(), self.assertRaisesRegex(release.RainbondError, 'portable'):
                    if action == 'publish':
                        release.publish(release.McpClient('http://staging.invalid', 'unused', opener=server),
                                        'rainbond-observability', '2.3.0', version_id=42)
                    else:
                        self.deploy(server)
                names = [name for name, _ in server.calls]
                if action != 'create':
                    self.assertNotIn('rainbond_create_app_version_snapshot', names)
                if action == 'publish':
                    self.assertEqual(names, ['rainbond_list_app_version_snapshots',
                                             'rainbond_get_app_version_snapshot_detail'])

    def test_changed_frozen_configmap_data_is_rejected(self):
        frozen = self.portable()
        frozen['content'] = frozen['content'].replace('logs.example.invalid', 'different.example.invalid')
        server = fixtures.FakeServer(self.snapshot_answers(frozen=[frozen], existing=True))
        with target_env(), self.assertRaisesRegex(release.RainbondError, 'content differs'):
            self.deploy(server)


if __name__ == '__main__':
    unittest.main()
