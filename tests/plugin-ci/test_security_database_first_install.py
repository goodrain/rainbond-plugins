import copy
import importlib.util
import pathlib
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('first_install', ROOT / 'rainbond-security-center/deploy/trivy-operator/render-first-install.py')
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class FirstInstallTests(unittest.TestCase):
    def setUp(self):
        self.sts = {'kind': 'StatefulSet', 'metadata': {'name': 'trivy-server', 'namespace': 'customer-scanner'}, 'spec': {'replicas': 0, 'template': {'spec': {'containers': [{'name': 'trivy-server', 'image': 'trusted/scanner:0.71.1-r1'}]}}, 'volumeClaimTemplates': [{'metadata': {'name': 'trivy-cache'}, 'spec': {'accessModes': ['ReadWriteOnce'], 'resources': {'requests': {'storage': '15Gi'}}}}]}}
        pod = self.sts['spec']['template']['spec']
        pod['volumes'] = [{'name': 'trivy-cache', 'persistentVolumeClaim': {'claimName': 'trivy-cache-trivy-server-0'}}]
        pod['containers'][0]['volumeMounts'] = [{'name': 'trivy-cache', 'mountPath': '/home/scanner/.cache/trivy'}]
        self.state = {'phase': 'ready', 'pending': {'id': 'a' * 64, 'scanner_version': '0.71.1'}}

    def test_renders_target_runtime_resources_not_source_bindings(self):
        pvc, job = installer.render(self.sts, self.state, 'security.customer-backend.svc:8080')
        self.assertNotIn('storageClassName', pvc['spec'])
        self.assertEqual(pvc['metadata']['name'], 'trivy-cache-trivy-server-0')
        self.assertEqual(pvc['metadata']['namespace'], 'customer-scanner')
        pod = job['spec']['template']['spec']
        self.assertFalse(pod['automountServiceAccountToken'])
        self.assertEqual(pod['volumes'][0]['persistentVolumeClaim']['claimName'], pvc['metadata']['name'])
        self.assertEqual(pod['containers'][0]['image'], 'trusted/scanner:0.71.1-r1')
        self.assertEqual(job['spec']['backoffLimit'], 0)
        self.assertEqual(subprocess.run(['sh', '-n'], input=installer.BOOTSTRAP_SCRIPT, text=True).returncode, 0)

    def test_refuses_live_writer_or_managed_upgrade(self):
        self.sts['spec']['replicas'] = 1
        with self.assertRaises(ValueError):
            installer.render(self.sts, self.state, 'security.ns.svc:8080')
        self.sts['spec']['replicas'] = 0
        self.state['active'] = self.state['pending']
        with self.assertRaises(ValueError):
            installer.render(self.sts, self.state, 'security.ns.svc:8080')

    def test_refuses_source_class_volume_and_active_package(self):
        for key, value in [('storageClassName', 'source-class'), ('storageClassName', ''), ('volumeName', 'source-pv')]:
            statefulset = copy.deepcopy(self.sts)
            statefulset['spec']['volumeClaimTemplates'][0]['spec'][key] = value
            with self.assertRaises(ValueError):
                installer.render(statefulset, self.state, 'security.ns.svc:8080')
        self.sts['spec']['template']['metadata'] = {'annotations': {'security.rainbond.io/database-bundle': 'a' * 64}}
        with self.assertRaises(ValueError):
            installer.render(self.sts, self.state, 'security.ns.svc:8080')

    def test_refuses_credentials_and_non_ready_bundle(self):
        for host in ['user:credential@host', 'http://security.ns.svc', 'security.ns.svc/path', 'security.ns.svc:wrong']:
            with self.assertRaises(ValueError):
                installer.render(self.sts, self.state, host)
        self.state['phase'] = 'validating'
        with self.assertRaises(ValueError):
            installer.render(self.sts, self.state, 'security.ns.svc:8080')

    def test_requires_an_explicit_same_claim_for_later_apply_takeover(self):
        cases = [
            [],
            [{'name': 'trivy-cache', 'emptyDir': {}}],
            [{'name': 'trivy-cache', 'persistentVolumeClaim': {'claimName': 'another-customer-claim'}}],
            [{'name': 'trivy-cache', 'persistentVolumeClaim': {'claimName': 'trivy-cache-trivy-server-0', 'readOnly': True}}],
        ]
        for volumes in cases:
            with self.subTest(volumes=volumes):
                statefulset = copy.deepcopy(self.sts)
                statefulset['spec']['template']['spec']['volumes'] = volumes
                with self.assertRaisesRegex(ValueError, 'explicit|same|writable'):
                    installer.render(statefulset, self.state, 'security.ns.svc:8080')

    def test_requires_writable_root_mount_for_seeded_library(self):
        for mount in [
            {'name': 'trivy-cache', 'mountPath': '/somewhere'},
            {'name': 'trivy-cache', 'mountPath': '/home/scanner/.cache/trivy', 'readOnly': True},
            {'name': 'trivy-cache', 'mountPath': '/home/scanner/.cache/trivy', 'subPath': 'different-root'},
        ]:
            statefulset = copy.deepcopy(self.sts)
            statefulset['spec']['template']['spec']['containers'][0]['volumeMounts'] = [mount]
            with self.assertRaisesRegex(ValueError, 'mount'):
                installer.render(statefulset, self.state, 'security.ns.svc:8080')
