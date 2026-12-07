#!/usr/bin/env python3
"""Prepare and verify immutable database release assets; never upload credentials."""
import argparse
import datetime
import hashlib
import json
import pathlib
import re
import tarfile

REPOSITORY = 'goodrain/rainbond-plugins'
PACKAGE = 'rainbond-security-database.tar'
MANIFEST = 'rainbond-security-database.release.json'
MAX_RELEASE_ASSET_BYTES = 2 * 1024 ** 3


def trusted_source(repository, ref, source_sha):
    if repository != REPOSITORY or ref != 'refs/heads/main':
        raise ValueError('database releases require the trusted repository main branch')
    if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', source_sha):
        raise ValueError('invalid source commit')


def file_digest(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def release_asset_size(path):
    size = path.stat().st_size
    if not 0 < size < MAX_RELEASE_ASSET_BYTES:
        raise ValueError('release assets must be nonempty and smaller than 2 GiB')
    return size


def prepare(package, source_sha, repository, ref):
    trusted_source(repository, ref, source_sha)
    package = pathlib.Path(package)
    if package.name != PACKAGE or not package.is_file():
        raise ValueError('database package file not found')
    size = release_asset_size(package)
    with tarfile.open(package, 'r:') as archive:
        info = archive.getmember('bundle.json')
        if not info.isfile() or info.size > 1024 * 1024:
            raise ValueError('invalid package descriptor')
        with archive.extractfile(info) as stream:
            bundle = json.load(stream)
    if bundle.get('format') != 1 or bundle.get('scanner_version') != '0.71.1':
        raise ValueError('incompatible package')
    if {key: item.get('schema') for key, item in bundle.get('artifacts', {}).items()} != {'db': 2, 'java-db': 1, 'checks': 2}:
        raise ValueError('incompatible database schemas')
    digest = file_digest(package)
    date = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d')
    tag = f'security-database-{date}-{digest[:20]}-{source_sha[:8]}'
    descriptor = {
        'format': 1, 'tag': tag,
        'source': {'repository': repository, 'ref': ref, 'commit': source_sha},
        'package': {'name': PACKAGE, 'sha256': digest, 'size': size},
        'scanner_version': bundle['scanner_version'], 'artifacts': bundle['artifacts'],
    }
    (package.parent / (PACKAGE + '.sha256')).write_text(digest + '  ' + PACKAGE + '\n')
    (package.parent / MANIFEST).write_text(json.dumps(descriptor, ensure_ascii=False, indent=2) + '\n')
    return tag


def verify(directory, source_sha, repository, ref):
    trusted_source(repository, ref, source_sha)
    directory = pathlib.Path(directory)
    manifest = json.loads((directory / MANIFEST).read_text())
    if manifest.get('source') != {'repository': repository, 'ref': ref, 'commit': source_sha}:
        raise ValueError('release source does not match the trusted build')
    package = directory / PACKAGE
    size = release_asset_size(package)
    expected = manifest.get('package', {})
    if expected.get('name') != PACKAGE or expected.get('size') != size:
        raise ValueError('release asset size mismatch')
    digest = file_digest(package)
    if digest != expected.get('sha256'):
        raise ValueError('release package digest mismatch')
    if (directory / (PACKAGE + '.sha256')).read_text() != digest + '  ' + PACKAGE + '\n':
        raise ValueError('release checksum does not match this batch')
    with tarfile.open(package, 'r:') as archive:
        info = archive.getmember('bundle.json')
        if not info.isfile() or info.size > 1024 * 1024:
            raise ValueError('invalid package descriptor')
        with archive.extractfile(info) as stream:
            bundle = json.load(stream)
    if manifest.get('format') != bundle.get('format') or manifest.get('scanner_version') != bundle.get('scanner_version') or manifest.get('artifacts') != bundle.get('artifacts'):
        raise ValueError('release manifest does not describe this database package')
    tag = manifest.get('tag', '')
    if not re.fullmatch(r'security-database-\d{8}-' + digest[:20] + '-' + source_sha[:8], tag):
        raise ValueError('release batch identity mismatch')
    return tag


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['prepare', 'verify'])
    parser.add_argument('--package')
    parser.add_argument('--directory')
    parser.add_argument('--source-sha', required=True)
    parser.add_argument('--repository', required=True)
    parser.add_argument('--ref', required=True)
    args = parser.parse_args()
    if args.command == 'prepare':
        if not args.package:
            parser.error('--package is required')
        print(prepare(args.package, args.source_sha, args.repository, args.ref))
    else:
        if not args.directory:
            parser.error('--directory is required')
        print(verify(args.directory, args.source_sha, args.repository, args.ref))


if __name__ == '__main__':
    main()
