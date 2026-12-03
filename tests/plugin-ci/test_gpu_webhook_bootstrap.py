"""Exercise GPU install packaging without a cluster, network or key generation."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'rainbond-gpu/runtime/webhook-bootstrap/bootstrap'
WEBHOOK_TEMPLATE = ROOT / 'rainbond-gpu/backend/deploy/kubernetes/webhook.yaml.tpl'
PUBLIC_CA = base64.b64encode(b'public-test-CA').decode()
PUBLIC_CERT_BYTES = b'public-test-certificate'
PUBLIC_CERT = base64.b64encode(PUBLIC_CERT_BYTES).decode()
PUBLIC_CERT_SHA = hashlib.sha256(PUBLIC_CERT_BYTES).hexdigest()
OWNER_UID = 'ab12cd34-1234-5678-90ab-cdef12345678'


# All Kubernetes and certificate operations terminate here. This stores only
# simulated object presence and public test strings, never a real certificate/key.
MOCK_COMMAND = r'''
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import sys
import tempfile

directory = Path(os.environ['CASE_DIR'])
state_path = directory / 'state.json'
state = json.loads(state_path.read_text())
command = Path(sys.argv[0]).name
args = sys.argv[1:]
with (directory / 'calls.jsonl').open('a') as stream:
    stream.write(json.dumps([command, args]) + '\n')

def save():
    state_path.write_text(json.dumps(state))

if command == 'mktemp':
    print(tempfile.mkdtemp(prefix='bootstrap-work-', dir=directory))
    sys.exit(0)
if command == 'sha256sum':
    if args == ['--version']:
        sys.exit(0)
    assert len(args) == 1
    public_file = Path(args[0])
    assert public_file.is_relative_to(directory)
    print(hashlib.sha256(public_file.read_bytes()).hexdigest() + '  ' + str(public_file))
    sys.exit(0)
if command == 'timeout':
    if args == ['--version']:
        sys.exit(0)
    assert (args[0], args[1]) in [('15s', 'kubectl'), ('60s', 'kube-webhook-certgen')]
    os.execvp(args[1], args[1:])
if command == 'kube-webhook-certgen':
    if args == ['create', '--help']:
        sys.exit(0)
    assert args[0] == 'create'
    assert '--cert-name=tls.crt' in args and '--key-name=tls.key' in args
    assert '--namespace=rbd-plugins' in args
    assert '--secret-name=rainbond-gpu-webhook-tls' in args
    assert not state.get('secret') and not state.get('webhook')
    state['secret'] = True
    state['secret_ca'] = os.environ['PUBLIC_CA']
    save()
    sys.exit(0)
if command == 'curl':
    if args == ['--version']:
        sys.exit(0)
    assert '--resolve' in args and not {'-H', '--header', '-u', '--user', '--oauth2-bearer'} & set(args)
    pod_ip = state.get('selected_endpoint_ip', state.get('endpoint_ip', state.get('pod_ip', '10.42.0.8')))
    literal = '[' + pod_ip + ']' if ipaddress.ip_address(pod_ip).version == 6 else pod_ip
    port = '8080' if args[-1].startswith('http:') else '443'
    assert args[args.index('--resolve') + 1] == 'rainbond-gpu.rbd-plugins.svc:' + port + ':' + literal
    if args[-1] == 'http://rainbond-gpu.rbd-plugins.svc:8080/ready':
        assert '--proto' in args and '=http' in args
        if not state.get('app_not_ready'):
            state['application_verified'] = True
            save()
        print('503' if state.get('app_not_ready') else '200', end='')
        sys.exit(0)
    assert '--cacert' in args and '--insecure' not in args and '-k' not in args
    assert args[-1] == 'https://rainbond-gpu.rbd-plugins.svc:443/admission/v1/mutate-workloads'
    ca_file = Path(args[args.index('--cacert') + 1])
    assert ca_file.is_relative_to(directory)
    if not state.get('bad_https'):
        state['https_verified'] = True
        save()
    print('000' if state.get('bad_https') else '405', end='')
    sys.exit(0)
if command == 'date':
    # One wait iteration fits before the deadline; timeouts never sleep for real.
    state['clock'] = state.get('clock', 0) + 301
    save()
    print(state['clock'])
    sys.exit(0)
if command == 'sleep':
    sys.exit(0)

assert command == 'kubectl'
if args == ['version', '--client=true']:
    sys.exit(0)
assert any(arg.startswith('--cache-dir=') for arg in args)
assert not any(arg.startswith('--request-timeout') for arg in args)
args = [arg for arg in args if not arg.startswith(
    ('--cache-dir=', '--namespace='))]
if args[0] == 'create':
    assert args == ['create', '-f', '-']
    content = sys.stdin.read()
    assert state.get('https_verified') and state.get('application_verified')
    if '\nkind: MutatingWebhookConfiguration\n' in content:
        assert not state.get('webhook')
        state['webhook_create_calls'] = state.get('webhook_create_calls', 0) + 1
        (directory / 'created-webhook.yaml').write_text(content)
        if state.get('registration_fails'):
            save()
            sys.exit(1)
        state['webhook'] = True
        state['webhook_ca'] = os.environ['PUBLIC_CA']
    else:
        assert content.startswith('apiVersion: v1\nkind: ConfigMap\n')
        assert state.get('webhook') and state.get('hook_verified') and not state.get('marker')
        state['marker_create_calls'] = state.get('marker_create_calls', 0) + 1
        (directory / 'created-marker.yaml').write_text(content)
        state['marker'] = True
        state['marker_hash'] = os.environ['PUBLIC_CERT_SHA']
    save()
    sys.exit(0)

if args[0] == 'patch':
    assert args[:4] == ['patch', 'configmap', 'rainbond-gpu-webhook-ready', '--type=json']
    assert len(args) == 5 and args[4].startswith('--patch-file=')
    assert state.get('marker') and state.get('https_verified') and state.get('hook_verified')
    patch_path = Path(args[4].split('=', 1)[1])
    assert patch_path.is_relative_to(directory)
    operations = json.loads(patch_path.read_text())
    assert operations == [
        {'op': 'test', 'path': '/metadata/resourceVersion', 'value': '7'},
        {'op': 'test', 'path': '/metadata/ownerReferences/0/uid', 'value': os.environ['OWNER_UID']},
        {'op': 'test', 'path': '/data/tls.crt.sha256', 'value': state['marker_hash']},
        {'op': 'replace', 'path': '/data/tls.crt.sha256', 'value': os.environ['PUBLIC_CERT_SHA']},
    ]
    state['marker_patch_calls'] = state.get('marker_patch_calls', 0) + 1
    if state.get('cas_conflict'):
        save()
        sys.exit(1)
    state['marker_hash'] = os.environ['PUBLIC_CERT_SHA']
    save()
    sys.exit(0)

assert args[0] == 'get', args
kind = args[1]
if kind == 'mutatingwebhookconfigurations.admissionregistration.k8s.io':
    assert args[2] == 'rainbond-gpu'
    if args[-2:] == ['-o', 'name']:
        state['hook_reads'] = state.get('hook_reads', 0) + 1
        if state.get('hook_appears') and state['hook_reads'] >= 2:
            state['webhook'] = True
        if state.get('hook_disappears') and state['hook_reads'] >= 2:
            state['webhook'] = False
        save()
        if state.get('webhook'):
            print('mutatingwebhookconfiguration.admissionregistration.k8s.io/rainbond-gpu', end='')
    elif 'clientConfig.caBundle' in args[-1]:
        assert args[-1] == 'jsonpath={.webhooks[?(@.name=="gpu-workloads.rainbond.io")].clientConfig.caBundle}'
        print(state.get('webhook_ca', ''), end='')
    else:
        assert 'clientConfig.service.namespace' in args[-1]
        assert state.get('webhook')
        state['hook_verified'] = not state.get('wrong_hook_target')
        save()
        name = 'other' if state.get('wrong_hook_target') else 'rainbond-gpu'
        print('rbd-plugins|' + name + '|443|/admission/v1/mutate-workloads', end='')
elif kind == 'secret':
    assert args[2] == 'rainbond-gpu-webhook-tls'
    if args[-2:] == ['-o', 'name']:
        if state.get('secret'):
            print('secret/rainbond-gpu-webhook-tls', end='')
    else:
        # Only public CA and leaf certificate fields are permitted, never keys.
        assert args[-2] == '-o'
        if args[-1] == 'jsonpath={.data.ca}':
            state['ca_reads'] = state.get('ca_reads', 0) + 1
            save()
            changed = state.get('change_ca') and state['ca_reads'] >= 2
            print('Y2hhbmdlZA==' if changed else state.get('secret_ca', ''), end='')
        else:
            assert args[-1] == 'jsonpath={.data.tls\\.crt}', args
            state['cert_reads'] = state.get('cert_reads', 0) + 1
            save()
            changed = state.get('change_cert') and state['cert_reads'] >= 2
            print('Y2hhbmdlZA==' if changed else os.environ['PUBLIC_CERT'], end='')
elif kind == 'rbdplugins.rainbond.io':
    assert args[2] == 'rainbond-gpu'
    state['owner_reads'] = state.get('owner_reads', 0) + 1
    save()
    changed = state.get('owner_changes') and state['owner_reads'] >= 2
    uid = 'bbbbbbbb-1234-5678-90ab-cdef12345678' if changed else os.environ['OWNER_UID']
    namespace = 'other' if state.get('wrong_namespace') else 'rbd-plugins'
    if not state.get('no_owner'):
        print(uid + '|' + namespace, end='')
elif kind == 'pods':
    assert '.status.phase "Running"' in args[-1] and '.metadata.deletionTimestamp' in args[-1]
    assert '.status.podIPs' in args[-1] and '.status.podIP' in args[-1]
    assert '"Ready"' not in args[-1]
    if not state.get('not_running'):
        print('\n'.join(state.get('pod_ips', [state.get('pod_ip', '10.42.0.8')])) + '\n', end='')
elif kind == 'endpoints':
    assert 'eq .port 443' in args[-1] and '$subset.notReadyAddresses' in args[-1]
    if not state.get('no_endpoint'):
        print(state.get('endpoint_ip', state.get('pod_ip', '10.42.0.8')) + '\n', end='')
elif kind == 'configmap':
    assert args[2] == 'rainbond-gpu-webhook-ready'
    assert 'metadata.resourceVersion' in args[-1] and 'tls.crt.sha256' in args[-1]
    if state.get('marker'):
        uid = 'bbbbbbbb-1234-5678-90ab-cdef12345678' if state.get('foreign_marker_owner') else os.environ['OWNER_UID']
        print('7|' + state.get('marker_hash', os.environ['PUBLIC_CERT_SHA'])
              + '|1|rainbond.io/v1alpha1|RBDPlugin|rainbond-gpu|' + uid, end='')
else:
    raise AssertionError(args)
'''


def normalize_webhook_protocol(content):
    """Normalize only scalar quotes and the reviewed protocol's five arrays."""
    array_keys = {'admissionReviewVersions', 'apiGroups', 'apiVersions', 'operations', 'resources'}
    result = []
    for line in content.splitlines():
        array = re.fullmatch(r'(\s*)(- )?(\w+): \[([^]]*)\]\s*', line)
        if array and array[3] in array_keys:
            prefix = array[1] + (array[2] or '')
            result.append(prefix + array[3] + ':')
            result.extend(' ' * (len(prefix) + 2) + '- ' + item.strip()
                          for item in array[4].split(','))
        else:
            result.append(re.sub(r'(:\s*)"([^"\n]*)"\s*$', r'\1\2', line.rstrip()))
    return '\n'.join(result).strip()


class GPUWebhookBootstrapTest(unittest.TestCase):
    def test_kubectl_keeps_incluster_defaults_with_external_timeout(self):
        wrapper = re.search(r'^k\(\) \{ .*; \}$', SCRIPT.read_text(), re.MULTILINE)
        self.assertIsNotNone(wrapper)
        harness = (
            'work_dir="$1"\n'
            'timeout() { printf "timeout=%s\\n" "$1"; shift; "$@"; }\n'
            'kubectl() { printf "%s\\n" "$@"; }\n'
            + wrapper[0] + '\n'
            'k get namespaces\n'
        )
        with tempfile.TemporaryDirectory() as temporary:
            result = subprocess.run(['sh', '-ec', harness, 'check', temporary],
                                    capture_output=True, text=True, timeout=5)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.splitlines(), [
                'timeout=15s', f'--cache-dir={temporary}/cache', 'get', 'namespaces',
            ])

    def assert_created_webhook_contract(self, content):
        expected_header = (
            'apiVersion: admissionregistration.k8s.io/v1\n'
            'kind: MutatingWebhookConfiguration\n'
            'metadata:\n'
            '  name: rainbond-gpu\n'
            '  ownerReferences:\n'
            '    - apiVersion: rainbond.io/v1alpha1\n'
            '      kind: RBDPlugin\n'
            '      name: rainbond-gpu\n'
            f'      uid: "{OWNER_UID}"\n'
            '      blockOwnerDeletion: false\n'
            'webhooks:\n'
        )
        self.assertTrue(content.startswith(expected_header), content)
        self.assertEqual(content.count('ownerReferences:'), 1)
        expected = WEBHOOK_TEMPLATE.read_text().replace('${CA_BUNDLE}', PUBLIC_CA)
        self.assertEqual(
            normalize_webhook_protocol(content.split('webhooks:\n', 1)[1]),
            normalize_webhook_protocol(expected.split('webhooks:\n', 1)[1]),
        )

    def assert_created_marker_contract(self, content):
        self.assertEqual(content, (
            'apiVersion: v1\n'
            'kind: ConfigMap\n'
            'metadata:\n'
            '  name: "rainbond-gpu-webhook-ready"\n'
            '  namespace: "rbd-plugins"\n'
            '  ownerReferences:\n'
            '    - apiVersion: rainbond.io/v1alpha1\n'
            '      kind: RBDPlugin\n'
            '      name: rainbond-gpu\n'
            f'      uid: "{OWNER_UID}"\n'
            '      blockOwnerDeletion: false\n'
            'data:\n'
            f'  tls.crt.sha256: "{PUBLIC_CERT_SHA}"\n'
        ))

    def test_optional_private_service_does_not_override_worker_readiness(self):
        service = (ROOT / 'rainbond-gpu/backend/deploy/kubernetes/webhook-service.yaml').read_text()
        self.assertIn('  type: ClusterIP\n', service)
        self.assertIn('omit when normal component ports already create this Service name', service)
        self.assertNotIn('publishNotReadyAddresses:', service)
        self.assertIn('      targetPort: 443\n', service)
        self.assertIn('      targetPort: 8080\n', service)
        self.assertNotIn('nodePort:', service)
        job = (ROOT / 'rainbond-gpu/backend/deploy/kubernetes/webhook-bootstrap-job.yaml.tpl').read_text()
        self.assertIn('  name: rainbond-gpu-webhook-bootstrap-1-0-1\n', job)
        self.assertIn('  backoffLimit: 2\n', job)
        self.assertIn('  activeDeadlineSeconds: 3600\n', job)
        self.assertIn('      restartPolicy: Never\n', job)

    def test_documented_readiness_probe_requires_application_ready_and_current_marker(self):
        guide = (ROOT / 'rainbond-gpu/backend/deploy/README.md').read_text()
        probe_block = re.search(r'      - \|\n((?:        .*\n)+)  initialDelaySeconds:', guide)
        self.assertIsNotNone(probe_block)
        probe = textwrap.dedent(probe_block[1])
        self.assertIn('http://127.0.0.1:8080/ready', probe)
        self.assertNotIn('/health', probe)
        self.assertIn('      optional: true\n', guide)
        self.assertIn('    mountPath: /app/admission-ready\n    readOnly: true\n', guide)
        cases = [
            ('missing-marker', None, PUBLIC_CERT_BYTES, 0, False),
            ('wrong-marker', '0' * 64, PUBLIC_CERT_BYTES, 0, False),
            ('verified-certificate', PUBLIC_CERT_SHA, PUBLIC_CERT_BYTES, 0, True),
            ('certificate-changed', PUBLIC_CERT_SHA, b'other-public-certificate', 0, False),
            ('application-not-ready', PUBLIC_CERT_SHA, PUBLIC_CERT_BYTES, 1, False),
        ]
        for name, marker_hash, certificate, health_status, success in cases:
            with self.subTest(case=name), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                certificate_file = directory / 'tls.crt'
                certificate_file.write_bytes(certificate)
                marker_file = directory / 'tls.crt.sha256'
                if marker_hash is not None:
                    marker_file.write_text(marker_hash)
                binary_directory = directory / 'bin'
                binary_directory.mkdir()
                (binary_directory / 'python3').symlink_to(sys.executable)
                wget = binary_directory / 'wget'
                wget.write_text('#!/bin/sh\nexit "$HEALTH_STATUS"\n')
                wget.chmod(0o755)
                sha = binary_directory / 'sha256sum'
                sha.write_text(
                    '#!/usr/bin/env python3\n'
                    'import hashlib, pathlib, sys\n'
                    'path = pathlib.Path(sys.argv[1])\n'
                    'print(hashlib.sha256(path.read_bytes()).hexdigest() + "  " + str(path))\n'
                )
                sha.chmod(0o755)
                command = probe.replace('/app/tls/tls.crt', str(certificate_file)).replace(
                    '/app/admission-ready/tls.crt.sha256', str(marker_file))
                environment = {'PATH': str(binary_directory) + os.pathsep + os.defpath,
                               'HEALTH_STATUS': str(health_status)}
                result = subprocess.run(['sh', '-ec', command], env=environment,
                                        capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode == 0, success, result.stderr)

    def test_installation_safety_and_offline_self_check(self):
        cases = [
            ('first-install', {}, True, 1, 1),
            ('existing-managed', {'secret': True, 'secret_ca': PUBLIC_CA,
                                  'webhook': True, 'webhook_ca': PUBLIC_CA}, True, 0, 0),
            ('webhook-without-secret', {'webhook': True, 'webhook_ca': PUBLIC_CA}, False, 0, 0),
            ('mismatched-ca', {'secret': True, 'secret_ca': PUBLIC_CA,
                               'webhook': True, 'webhook_ca': 'ZGlmZmVyZW50'}, False, 0, 0),
            ('existing-external', {'secret': True, 'webhook': True,
                                  'webhook_ca': PUBLIC_CA}, True, 0, 0),
            ('external-no-public-ca', {'secret': True}, False, 0, 0),
            ('existing-secret-first-hook', {'secret': True, 'secret_ca': PUBLIC_CA}, True, 0, 1),
            ('missing-owner', {'secret': True, 'secret_ca': PUBLIC_CA, 'no_owner': True}, False, 0, 0),
            ('wrong-owner-namespace', {'secret': True, 'secret_ca': PUBLIC_CA,
                                       'wrong_namespace': True}, False, 0, 0),
            ('https-failure', {'secret': True, 'secret_ca': PUBLIC_CA, 'bad_https': True}, False, 0, 0),
            ('application-not-ready', {'secret': True, 'secret_ca': PUBLIC_CA,
                                       'app_not_ready': True}, False, 0, 0),
            ('not-running', {'secret': True, 'secret_ca': PUBLIC_CA, 'not_running': True}, False, 0, 0),
            ('changed-secret-ca', {'secret': True, 'secret_ca': PUBLIC_CA, 'change_ca': True}, False, 0, 0),
            ('concurrent-compatible-hook', {'secret': True, 'secret_ca': PUBLIC_CA,
                                            'hook_appears': True, 'webhook_ca': PUBLIC_CA}, True, 0, 0),
            ('concurrent-different-hook', {'secret': True, 'secret_ca': PUBLIC_CA,
                                           'hook_appears': True, 'webhook_ca': 'ZGlmZmVyZW50'}, False, 0, 0),
            ('removed-existing-hook', {'secret': True, 'secret_ca': PUBLIC_CA,
                                       'webhook': True, 'webhook_ca': PUBLIC_CA,
                                       'hook_disappears': True}, False, 0, 0),
            ('changed-owner-uid', {'secret': True, 'secret_ca': PUBLIC_CA,
                                   'owner_changes': True}, False, 0, 0),
            ('no-endpoint', {'secret': True, 'secret_ca': PUBLIC_CA, 'no_endpoint': True}, False, 0, 0),
            ('not-ready-endpoint', {'secret': True, 'secret_ca': PUBLIC_CA,
                                     'endpoint_not_ready': True}, True, 0, 1),
            ('wrong-endpoint-ip', {'secret': True, 'secret_ca': PUBLIC_CA,
                                   'endpoint_ip': '10.42.0.80', 'expect_no_curl': True}, False, 0, 0),
            ('ipv6-resolve', {'secret': True, 'secret_ca': PUBLIC_CA,
                              'pod_ip': 'fd00:42::8'}, True, 0, 1),
            ('pod-ip-intersection', {'secret': True, 'secret_ca': PUBLIC_CA,
                                     'pod_ips': ['10.42.0.7', 'fd00:42::8'],
                                     'endpoint_ip': 'fd00:42::8'}, True, 0, 1),
            ('nonnumeric-pod-ip', {'secret': True, 'secret_ca': PUBLIC_CA,
                                   'pod_ip': 'untrusted.example', 'expect_no_curl': True}, False, 0, 0),
            ('invalid-ipv4', {'secret': True, 'secret_ca': PUBLIC_CA,
                              'pod_ip': '256.42.0.8', 'expect_no_curl': True}, False, 0, 0),
            ('invalid-ipv6', {'secret': True, 'secret_ca': PUBLIC_CA,
                              'pod_ip': 'fd00:::8', 'expect_no_curl': True}, False, 0, 0),
            ('registration-failed', {'secret': True, 'secret_ca': PUBLIC_CA,
                                     'registration_fails': True}, False, 0, 1),
            ('wrong-hook-target', {'secret': True, 'secret_ca': PUBLIC_CA,
                                   'webhook': True, 'webhook_ca': PUBLIC_CA,
                                   'wrong_hook_target': True}, False, 0, 0),
            ('changed-public-certificate', {'secret': True, 'secret_ca': PUBLIC_CA,
                                            'change_cert': True}, False, 0, 0),
            ('existing-marker-preserved', {'secret': True, 'secret_ca': PUBLIC_CA,
                                           'webhook': True, 'webhook_ca': PUBLIC_CA,
                                           'marker': True, 'marker_hash': PUBLIC_CERT_SHA}, True, 0, 0),
            ('existing-marker-hash-updated', {'secret': True, 'secret_ca': PUBLIC_CA,
                                             'webhook': True, 'webhook_ca': PUBLIC_CA,
                                             'marker': True, 'marker_hash': '0' * 64,
                                             'expected_marker_patches': 1}, True, 0, 0),
            ('marker-cas-conflict', {'secret': True, 'secret_ca': PUBLIC_CA,
                                     'webhook': True, 'webhook_ca': PUBLIC_CA,
                                     'marker': True, 'marker_hash': '0' * 64,
                                     'cas_conflict': True, 'expected_marker_patches': 1}, False, 0, 0),
            ('marker-foreign-owner', {'secret': True, 'secret_ca': PUBLIC_CA,
                                      'webhook': True, 'webhook_ca': PUBLIC_CA,
                                      'marker': True, 'foreign_marker_owner': True}, False, 0, 0),
            ('marker-invalid-hash', {'secret': True, 'secret_ca': PUBLIC_CA,
                                     'webhook': True, 'webhook_ca': PUBLIC_CA,
                                     'marker': True, 'marker_hash': 'invalid'}, False, 0, 0),
            ('invalid-namespace', {'namespace': 'bad/namespace'}, False, 0, 0),
            ('self-check', {'self_check': True}, True, 0, 0),
        ]
        for name, state, success, expected_mints, expected_creates in cases:
            with self.subTest(case=name), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                (directory / 'state.json').write_text(json.dumps(state))
                binary_directory = directory / 'bin'
                binary_directory.mkdir()
                command = binary_directory / 'mock'
                command.write_text('#!/usr/bin/env python3\n' + MOCK_COMMAND)
                command.chmod(0o755)
                (binary_directory / 'python3').symlink_to(sys.executable)
                for binary in ('kubectl', 'kube-webhook-certgen', 'curl', 'timeout', 'date', 'sleep', 'mktemp', 'sha256sum'):
                    (binary_directory / binary).symlink_to(command)
                environment = {
                    'PATH': str(binary_directory) + os.pathsep + os.defpath,
                    'CASE_DIR': temporary,
                    'NAMESPACE': state.get('namespace', 'rbd-plugins'),
                    'PUBLIC_CA': PUBLIC_CA,
                    'PUBLIC_CERT': PUBLIC_CERT,
                    'PUBLIC_CERT_SHA': PUBLIC_CERT_SHA,
                    'OWNER_UID': OWNER_UID,
                }
                args = ['sh', str(SCRIPT)] + (['--self-check'] if state.get('self_check') else [])
                result = subprocess.run(args, env=environment, capture_output=True, text=True, timeout=15)
                call_log = directory / 'calls.jsonl'
                calls = [json.loads(line) for line in call_log.read_text().splitlines()] if call_log.exists() else []
                self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
                self.assertEqual(sum(binary == 'kube-webhook-certgen' and '--help' not in arguments
                                     for binary, arguments in calls), expected_mints)
                final_state = json.loads((directory / 'state.json').read_text())
                self.assertEqual(final_state.get('webhook_create_calls', 0), expected_creates)
                expected_marker_creates = int(success and not state.get('marker') and not state.get('self_check'))
                self.assertEqual(final_state.get('marker_create_calls', 0), expected_marker_creates)
                self.assertEqual(sum(binary == 'kubectl' and 'create' in arguments
                                     for binary, arguments in calls), expected_creates + expected_marker_creates)
                self.assertEqual(final_state.get('marker_patch_calls', 0), state.get('expected_marker_patches', 0))
                self.assertNotIn(PUBLIC_CA, result.stdout + result.stderr)
                self.assertNotIn(PUBLIC_CERT, result.stdout + result.stderr)
                self.assertNotIn(PUBLIC_CERT_SHA, result.stdout + result.stderr)
                for position, (binary, arguments) in enumerate(calls):
                    if binary == 'kubectl' and arguments != ['version', '--client=true']:
                        self.assertEqual(calls[position - 1], ['timeout', ['15s', 'kubectl'] + arguments])
                    self.assertFalse({'apply', 'delete'} & set(arguments), (binary, arguments))
                    if binary == 'kubectl' and 'patch' in arguments:
                        position = arguments.index('patch')
                        self.assertEqual(arguments[position:position + 3],
                                         ['patch', 'configmap', 'rainbond-gpu-webhook-ready'])
                    if binary == 'kubectl' and 'secret' in arguments:
                        self.assertIn(arguments[-1], ('name', 'jsonpath={.data.ca}', 'jsonpath={.data.tls\\.crt}'))
                if state.get('self_check'):
                    self.assertFalse(any(binary == 'kubectl' and 'get' in arguments
                                         for binary, arguments in calls))
                    self.assertIn(['timeout', ['--version']], calls)
                if state.get('expect_no_curl'):
                    self.assertFalse(any(binary == 'curl' and arguments != ['--version']
                                         for binary, arguments in calls))
                if expected_creates:
                    self.assert_created_webhook_contract((directory / 'created-webhook.yaml').read_text())
                if expected_marker_creates:
                    self.assert_created_marker_contract((directory / 'created-marker.yaml').read_text())
                if success and not state.get('self_check'):
                    self.assertEqual(final_state['marker_hash'], PUBLIC_CERT_SHA)
                elif not success and not state.get('marker'):
                    self.assertFalse(final_state.get('marker'))
                elif not success:
                    self.assertEqual(final_state.get('marker_hash'), state.get('marker_hash'))


if __name__ == '__main__':
    unittest.main()
