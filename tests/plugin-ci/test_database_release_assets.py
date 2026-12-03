"""Check the sources used to produce the published database-plugin assets."""
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import secrets
import tempfile
import shutil
import subprocess
import unittest
from unittest import mock
import urllib.error


ROOT = Path(__file__).resolve().parents[2] / 'rainbond-kb' / 'deploy' / 'release'
INITIALIZER = ROOT / 'bootstrap' / 'initialize-data-protection-key.py'


class DatabaseReleaseAssetsTest(unittest.TestCase):
    def test_chart_sources_reproduce_published_checksums(self):
        packaging = ROOT / 'packaging'
        expected = json.loads((packaging / 'arm-charts' / 'provenance.json').read_text())
        self.assertEqual({row['name'] for row in expected}, {
            'clickhouse-1.0.1.tgz', 'elasticsearch-1.0.1.tgz',
            'kafka-1.0.1.tgz', 'minio-1.0.1.tgz',
        })
        with tempfile.TemporaryDirectory() as temporary:
            target = Path(temporary) / 'packaging'
            shutil.copytree(packaging, target)
            for row in expected:
                upstream = target / 'arm-charts' / 'upstream' / row['name']
                self.assertEqual(hashlib.sha256(upstream.read_bytes()).hexdigest(), row['upstream_sha256'])
                (target / 'arm-charts' / 'charts' / row['name']).unlink()
            subprocess.run(['python3', str(target / 'patch_arm_charts.py')], check=True, capture_output=True)
            for row in expected:
                patched = target / 'arm-charts' / 'charts' / row['name']
                self.assertEqual(hashlib.sha256(patched.read_bytes()).hexdigest(), row['packaged_sha256'])

    def test_installation_job_embeds_reviewed_initializer(self):
        job = json.loads((ROOT / 'bootstrap' / 'job.json').read_text())
        self.assertEqual(job['kind'], 'Job')
        self.assertEqual(job['metadata']['namespace'], 'rbd-plugins')
        container = job['spec']['template']['spec']['containers'][0]
        self.assertEqual(container['command'], ['python', '-u', '-c', INITIALIZER.read_text()])
        self.assertIn('@sha256:', container['image'])
        self.assertFalse(container.get('env'))

    def run_initializer(self, responses, namespace='rbd-plugins'):
        output = io.StringIO()
        token = secrets.token_urlsafe(24)
        context = object()
        def read_text(path, *args, **kwargs):
            return {'namespace': namespace, 'token': token}[path.name]
        def response(request, **kwargs):
            self.assertIs(kwargs['context'], context)
            self.assertEqual(kwargs['timeout'], 20)
            self.assertEqual(request.get_header('Authorization'), 'Bearer ' + token)
            status, data = responses.pop(0)
            if status >= 400:
                raise urllib.error.HTTPError(request.full_url, status, 'API error', {}, io.BytesIO())
            stream = io.BytesIO(json.dumps(data).encode())
            stream.status = status
            return stream
        environment = {'KUBERNETES_SERVICE_HOST': 'kubernetes.default.svc', 'KUBERNETES_SERVICE_PORT_HTTPS': '443'}
        with mock.patch.dict(os.environ, environment, clear=True), mock.patch.object(Path, 'read_text', read_text), mock.patch('ssl.create_default_context', return_value=context) as tls, mock.patch('urllib.request.urlopen', side_effect=response) as api, contextlib.redirect_stdout(output):
            runpy.run_path(str(INITIALIZER))
        self.assertNotIn(token, output.getvalue())
        tls.assert_called_once_with(cafile='/var/run/secrets/kubernetes.io/serviceaccount/ca.crt')
        self.assertFalse(responses)
        return api, json.loads(output.getvalue())

    def test_existing_key_is_preserved_without_write(self):
        existing = base64.b64encode(secrets.token_bytes(32)).decode()
        api, result = self.run_initializer([(200, {'data': {'dataProtectionEncryptionKey': existing}})])
        self.assertEqual([call.args[0].method for call in api.call_args_list], ['GET'])
        self.assertFalse(result['created'])
        self.assertTrue(result['key_available'])

    def test_missing_key_is_generated_only_inside_installation(self):
        api, result = self.run_initializer([(404, {}), (201, {'data': {'dataProtectionEncryptionKey': 'present'}})])
        self.assertEqual([call.args[0].method for call in api.call_args_list], ['GET', 'POST'])
        created = json.loads(api.call_args_list[1].args[0].data)
        self.assertEqual(created['kind'], 'Secret')
        self.assertEqual(created['metadata']['namespace'], 'rbd-plugins')
        value = base64.b64decode(created['data']['dataProtectionEncryptionKey'])
        self.assertEqual(len(value), 32)
        self.assertEqual(len(base64.b64decode(value)), 24)
        self.assertNotIn(value.decode(), json.dumps(result))
        self.assertTrue(result['created'])

    def test_creation_race_reuses_winning_key(self):
        api, result = self.run_initializer([(404, {}), (409, {}), (200, {'data': {'dataProtectionEncryptionKey': 'present'}})])
        self.assertEqual([call.args[0].method for call in api.call_args_list], ['GET', 'POST', 'GET'])
        self.assertFalse(result['created'])

    def test_unexpected_namespace_stops_before_api_access(self):
        with mock.patch.object(Path, 'read_text', return_value='default'), mock.patch('urllib.request.urlopen') as api:
            with self.assertRaisesRegex(RuntimeError, 'Unexpected plugin namespace'):
                runpy.run_path(str(INITIALIZER))
        api.assert_not_called()

    def test_forbidden_api_stops_without_exposing_response(self):
        with self.assertRaisesRegex(RuntimeError, 'Kubernetes API returned status 403'):
            self.run_initializer([(403, {})])


if __name__ == '__main__':
    unittest.main()
