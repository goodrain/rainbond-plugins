import importlib.util
import io
import json
import pathlib
import tarfile
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('database_release', ROOT / 'scripts/plugin-ci/security_database_release.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class DatabaseReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = pathlib.Path(self.temp.name)
        self.package = self.directory / release.PACKAGE
        descriptor = {'format': 1, 'scanner_version': '0.71.1', 'artifacts': {key: {'schema': value} for key, value in {'db': 2, 'java-db': 1, 'checks': 2}.items()}}
        data = json.dumps(descriptor).encode()
        with tarfile.open(self.package, 'w') as archive:
            info = tarfile.TarInfo('bundle.json')
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
        self.sha = 'a' * 40

    def prepare(self):
        return release.prepare(self.package, self.sha, release.REPOSITORY, 'refs/heads/main')

    def test_verified_batch_is_immutable_and_bound_to_commit(self):
        tag = self.prepare()
        self.assertEqual(tag, release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main'))
        self.assertNotIn('latest', tag)
        with self.assertRaises(ValueError):
            release.verify(self.directory, 'b' * 40, release.REPOSITORY, 'refs/heads/main')

    def test_cross_batch_checksum_and_tampering_are_rejected(self):
        self.prepare()
        checksum = self.directory / (release.PACKAGE + '.sha256')
        checksum.write_text('0' * 64 + '  ' + release.PACKAGE + '\n')
        with self.assertRaises(ValueError):
            release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main')
        self.prepare()
        with self.package.open('r+b') as stream:
            stream.write(b'changed')
        with self.assertRaises(ValueError):
            release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main')

    def test_fork_and_untrusted_ref_are_rejected(self):
        for repository, ref in [('fork/repo', 'refs/heads/main'), (release.REPOSITORY, 'refs/heads/feature'), (release.REPOSITORY, 'refs/pull/1/head')]:
            with self.assertRaises(ValueError):
                release.prepare(self.package, self.sha, repository, ref)

    def test_manifest_metadata_must_match_the_packaged_databases(self):
        self.prepare()
        path = self.directory / release.MANIFEST
        descriptor = json.loads(path.read_text())
        descriptor['artifacts']['db']['schema'] = 99
        path.write_text(json.dumps(descriptor))
        with self.assertRaises(ValueError):
            release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main')

    def test_prepare_rejects_assets_at_or_above_the_release_limit(self):
        size = self.package.stat().st_size
        for limit in (size, size - 1):
            with self.subTest(limit=limit), mock.patch.object(release, 'MAX_RELEASE_ASSET_BYTES', limit):
                with self.assertRaisesRegex(ValueError, '2 GiB'):
                    self.prepare()
        self.assertFalse((self.directory / release.MANIFEST).exists())
        self.package.write_bytes(b'')
        with self.assertRaisesRegex(ValueError, '2 GiB'):
            self.prepare()

    def test_verify_also_enforces_the_release_size_limit(self):
        self.prepare()
        size = self.package.stat().st_size
        for limit in (size, size - 1):
            with self.subTest(limit=limit), mock.patch.object(release, 'MAX_RELEASE_ASSET_BYTES', limit):
                with self.assertRaisesRegex(ValueError, '2 GiB'):
                    release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main')
        self.package.write_bytes(b'')
        with self.assertRaisesRegex(ValueError, '2 GiB'):
            release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main')

    def test_release_asset_just_below_the_limit_remains_valid(self):
        with mock.patch.object(release, 'MAX_RELEASE_ASSET_BYTES', self.package.stat().st_size + 1):
            tag = self.prepare()
            self.assertEqual(tag, release.verify(self.directory, self.sha, release.REPOSITORY, 'refs/heads/main'))
