#!/usr/bin/env python3
"""Render installation-only PVC/Job JSON from target resources and a ready bundle.

This does not mutate a cluster and must never be used as an upgrade/rollback path.
"""
import argparse
import copy
import json
import pathlib
import re
import urllib.parse

BOOTSTRAP_SCRIPT = r'''set -eu
final="$CACHE_PARENT/bootstrap"
if [ -e "$final" ] || [ -L "$final" ]; then
  echo 'Bootstrap destination already exists; refusing to overwrite a library.' >&2
  exit 1
fi
stage="$(mktemp -d "$CACHE_PARENT/.first-install.XXXXXX")"
cleanup() { if [ -n "$stage" ]; then rm -rf "$stage"; fi; }
trap cleanup EXIT INT TERM
trivy image --quiet --cache-dir "$stage" --insecure --skip-version-check --disable-telemetry --download-db-only --db-repository "$DB_REPOSITORY"
mkdir "$stage/empty-root"
trivy rootfs --quiet --cache-dir "$stage" --offline-scan --skip-db-update --skip-java-db-update --skip-check-update --skip-version-check --disable-telemetry --scanners vuln --format json "$stage/empty-root" >/dev/null
rmdir "$stage/empty-root"
printf '%s\n' "$DATABASE_BUNDLE_ID" > "$stage/.first-install-bundle"
if [ -e "$final" ] || [ -L "$final" ]; then
  echo 'Bootstrap destination appeared during initialization; stopping.' >&2
  exit 1
fi
mv "$stage" "$final"
stage=''
echo 'First library staged. No previous library existed; no rollback is claimed.'
cat "$final/db/metadata.json"
'''


def render(statefulset, status, registry_host):
    if statefulset.get('kind') != 'StatefulSet' or statefulset.get('metadata', {}).get('name') != 'trivy-server':
        raise ValueError('target must be the installed trivy-server StatefulSet')
    namespace = statefulset['metadata'].get('namespace', '')
    if not re.fullmatch(r'[a-z0-9](?:[-a-z0-9]*[a-z0-9])?', namespace):
        raise ValueError('target namespace is required')
    spec = statefulset.get('spec', {})
    if spec.get('replicas') != 0 or statefulset.get('status', {}).get('replicas', 0) != 0:
        raise ValueError('stop the Server and wait for its Pod to terminate before rendering')
    if spec.get('ordinals', {}).get('start', 0) != 0:
        raise ValueError('the supported server ordinal is zero')
    template = spec.get('template', {})
    containers = template.get('spec', {}).get('containers', [])
    servers = [item for item in containers if item.get('name') == 'trivy-server']
    if len(servers) != 1 or not servers[0].get('image'):
        raise ValueError('reuse the installed, offline-provisioned Trivy scanner image')
    server = servers[0]
    if any(item.get('name') == 'security-database-prepare' for item in template.get('spec', {}).get('initContainers', [])):
        raise ValueError('an active update initializer must not be a first-install baseline')
    if 'security.rainbond.io/database-bundle' in template.get('metadata', {}).get('annotations', {}):
        raise ValueError('source active bundle annotations must not enter a cold-install template')
    env = {item['name']: item.get('value', '') for item in server.get('env', [])}
    if '/managed/slot-' in env.get('TRIVY_CACHE_DIR', '') or '/security/' in env.get('TRIVY_DB_REPOSITORY', ''):
        raise ValueError('source active cache/repository must not enter a cold-install template')
    claims = [item for item in spec.get('volumeClaimTemplates', []) if item.get('metadata', {}).get('name') == 'trivy-cache']
    if len(claims) != 1:
        raise ValueError('first install requires a trivy-cache volumeClaimTemplate')
    claim_spec = copy.deepcopy(claims[0]['spec'])
    if claim_spec.get('storageClassName') is not None or any(claim_spec.get(key) for key in ['volumeName', 'selector', 'dataSource', 'dataSourceRef']):
        raise ValueError('render from a portable VCT, without source storage class or bound data')
    claim_spec.pop('storageClassName', None)
    if claim_spec.get('accessModes') != ['ReadWriteOnce'] or not claim_spec.get('resources', {}).get('requests', {}).get('storage'):
        raise ValueError('a sized ReadWriteOnce cache volume is required')
    claim_name = 'trivy-cache-trivy-server-0'
    explicit = [item for item in template.get('spec', {}).get('volumes', []) if item.get('name') == 'trivy-cache']
    if len(explicit) != 1 or explicit[0].get('persistentVolumeClaim', {}).get('claimName') != claim_name or explicit[0].get('persistentVolumeClaim', {}).get('readOnly', False) or any(value is not None for key, value in explicit[0].items() if key not in ['name', 'persistentVolumeClaim']):
        raise ValueError('an explicit same-claim writable trivy-cache PVC volume is required for Apply takeover')
    mounts = [item for item in server.get('volumeMounts', []) if item.get('name') == 'trivy-cache']
    if len(mounts) != 1 or mounts[0].get('mountPath') != '/home/scanner/.cache/trivy' or mounts[0].get('readOnly', False) or mounts[0].get('subPath') or mounts[0].get('subPathExpr'):
        raise ValueError('a writable root cache mount at /home/scanner/.cache/trivy is required for Apply takeover')
    if 'data' in status and 'phase' not in status:
        status = status['data']
    pending = status.get('pending') or {}
    bundle_id = pending.get('id', '')
    if status.get('phase') != 'ready' or status.get('active') or status.get('previous') or pending.get('scanner_version') != '0.71.1' or not re.fullmatch(r'[0-9a-f]{64}', bundle_id):
        raise ValueError('a verified pending first package is required; upgrades use the product API')
    parsed = urllib.parse.urlparse('http://' + registry_host)
    if not parsed.hostname or parsed.netloc != registry_host or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
        raise ValueError('registry must be the target backend host[:port], without credentials')
    parsed.port  # validate a numeric port, if present
    pvc = {'apiVersion': 'v1', 'kind': 'PersistentVolumeClaim', 'metadata': {'name': claim_name, 'namespace': namespace, 'labels': {'app.kubernetes.io/managed-by': 'security-center-first-install'}}, 'spec': claim_spec}
    container = {
        'name': 'seed-first-library', 'image': server['image'], 'imagePullPolicy': 'IfNotPresent',
        'command': ['/bin/sh', '-ec'], 'args': [BOOTSTRAP_SCRIPT],
        'env': [{'name': 'CACHE_PARENT', 'value': '/cache'}, {'name': 'DATABASE_BUNDLE_ID', 'value': bundle_id}, {'name': 'DB_REPOSITORY', 'value': registry_host + '/security/' + bundle_id + '/db:2'}, {'name': 'NO_PROXY', 'value': '*'}],
        'volumeMounts': [{'name': 'trivy-cache', 'mountPath': '/cache'}, {'name': 'bootstrap-tmp', 'mountPath': '/tmp'}],
    }
    if server.get('resources') is not None:
        container['resources'] = copy.deepcopy(server['resources'])
    if server.get('securityContext') is not None:
        container['securityContext'] = copy.deepcopy(server['securityContext'])
    pod = {'restartPolicy': 'Never', 'automountServiceAccountToken': False, 'containers': [container], 'volumes': [{'name': 'trivy-cache', 'persistentVolumeClaim': {'claimName': claim_name}}, {'name': 'bootstrap-tmp', 'emptyDir': {'sizeLimit': '1Gi'}}]}
    for key in ['securityContext', 'imagePullSecrets', 'nodeSelector', 'tolerations']:
        if template.get('spec', {}).get(key) is not None:
            pod[key] = copy.deepcopy(template['spec'][key])
    job = {'apiVersion': 'batch/v1', 'kind': 'Job', 'metadata': {'name': 'security-center-first-library', 'namespace': namespace, 'labels': {'app.kubernetes.io/managed-by': 'security-center-first-install'}}, 'spec': {'backoffLimit': 0, 'activeDeadlineSeconds': 600, 'template': {'spec': pod}}}
    return pvc, job


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--statefulset', required=True)
    parser.add_argument('--pending-state', required=True)
    parser.add_argument('--registry-host', required=True)
    parser.add_argument('--output-directory', required=True)
    parser.add_argument('--confirm-no-old-library', action='store_true', required=True)
    args = parser.parse_args()
    pvc, job = render(json.loads(pathlib.Path(args.statefulset).read_text()), json.loads(pathlib.Path(args.pending_state).read_text()), args.registry_host)
    output = pathlib.Path(args.output_directory)
    output.mkdir(parents=True, exist_ok=False)
    (output / 'cache-pvc.json').write_text(json.dumps(pvc, indent=2) + '\n')
    (output / 'first-library-job.json').write_text(json.dumps(job, indent=2) + '\n')
    print('Rendered installation-only resources. No cluster mutations performed; no old-library rollback exists.')


if __name__ == '__main__':
    main()
