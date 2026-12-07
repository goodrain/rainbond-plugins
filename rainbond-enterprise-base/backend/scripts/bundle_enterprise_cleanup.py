"""Add the bundled runtime's installation resources to an exported base template."""
import argparse
import copy
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def bundle(template, namespace):
    result = copy.deepcopy(template)
    plugin = result.get('platform_plugin') or {}
    if plugin.get('plugin_id') not in ('rainbond-enterprise-base', 'rainbond-enterprise-base-ARM64',
                                       'rainbond-enterprise-base-AMD64'):
        raise ValueError('enterprise base platform plugin required')
    if len(namespace) > 63 or not re.fullmatch(r'[a-z0-9](?:[-a-z0-9]*[a-z0-9])?', namespace):
        raise ValueError('invalid installation namespace')
    components = [c for c in result.get('apps', []) if c.get('service_cname') == plugin.get('frontend_component')]
    if len(components) != 1:
        raise ValueError('exactly one enterprise base component required')
    plugin['bundled_disk_cleanup'] = True
    plugin['is_platform_plugin'] = True
    plugin['plugin_type'] = 'JSInject'
    plugin.setdefault('entry_path', '/static/main.js')
    result['platform_plugin'] = plugin
    resources = json.loads((ROOT / 'deploy/enterprise-cleanup-resources.json').read_text())['items']
    existing = {(r['name'], r['kind']): r for r in result.get('k8s_resources', [])}
    for resource in resources:
        metadata = resource['metadata']
        if metadata.get('namespace') == 'rbd-plugins':
            metadata['namespace'] = namespace
        if resource['kind'].endswith('Binding'):
            for subject in resource.get('subjects', []):
                subject['namespace'] = namespace
        # Namespaced license-reader bindings share rbd-system across installations.
        if resource['kind'] in ('Role', 'RoleBinding', 'ClusterRoleBinding'):
            metadata['name'] += '-' + namespace
        if resource['kind'] == 'RoleBinding':
            resource['roleRef']['name'] += '-' + namespace
        record = dict(name=metadata['name'], kind=resource['kind'], content=json.dumps(resource, ensure_ascii=False))
        existing[(record['name'], record['kind'])] = record
    result['k8s_resources'] = list(existing.values())
    component = components[0]
    component.setdefault('extend_method_map', {})['min_node'] = 1
    component['extend_method'] = 'state'
    attrs = {a['name']: a for a in component.get('component_k8s_attributes', [])}
    def set_attribute(name, value):
        attrs[name] = dict(name=name, save_type='yaml', attribute_value=json.dumps(value))
    def merge_list(name, additions):
        value = attrs.get(name, {}).get('attribute_value', '[]')
        value = json.loads(value) if isinstance(value, str) else value
        if not isinstance(value, list):
            raise ValueError(name + ' must be an array')
        merged = {item['name']: item for item in value}
        merged.update({item['name']: item for item in additions})
        set_attribute(name, list(merged.values()))
    set_attribute('serviceAccountName', 'rainbond-enterprise-base')
    args = attrs.get('args', {}).get('attribute_value', '[]')
    args = json.loads(args) if isinstance(args, str) else args
    if not isinstance(args, list) or not all(isinstance(value, str) for value in args):
        raise ValueError('args must be a string array')
    filtered = []
    index = 0
    while index < len(args):
        if args[index] in ('-plugin-id', '--plugin-id'):
            index += 2
            continue
        if not args[index].startswith(('-plugin-id=', '--plugin-id=')):
            filtered.append(args[index])
        index += 1
    set_attribute('args', filtered + ['-plugin-id', plugin['plugin_id']])
    merge_list('volumes', [dict(name='enterprise-disk-state', persistentVolumeClaim={'claimName': 'enterprise-base-disk-state'})])
    merge_list('volumeMounts', [dict(name='enterprise-disk-state', mountPath='/data/disk-cleanup')])
    if 'podSecurityContext' not in attrs:
        set_attribute('podSecurityContext', dict(runAsUser=1000, runAsGroup=1000, fsGroup=1000))
    component['component_k8s_attributes'] = list(attrs.values())
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--template', type=Path, required=True)
    parser.add_argument('--namespace', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = bundle(json.loads(args.template.read_text()), args.namespace)
    with args.output.open('x') as stream:
        json.dump(output, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
