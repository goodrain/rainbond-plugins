"""Read-only checks of Base's actual, pre-sync prepared market export.

The source snapshot is a runtime baseline, never a substitute for the prepared
row. Allowed differences follow Console's cleanup_publish_template converter
and ShareService's image delivery/stable component UUID transformations.
"""
import copy
import json

BASE_PLUGIN = 'rainbond-enterprise-base'
PROTOCOL_ANNOTATION = 'rainbond.io/cleanup-installation-protocol'


def require(condition):
    if not condition:
        raise ValueError('unverified cleanup export')


def owned_name(name):
    return isinstance(name, str) and (name.startswith((
        'enterprise-base-disk-', 'rainbond-disk-', 'enterprise-base-license-reader'))
        or name in ('enterprise-base-registry-auth', 'rainbond-enterprise-base',
                    'rainbond-disk', 'rainbond-disk-cleanup'))


def parse_json(raw):
    # JSON duplicate keys are ambiguous evidence; do not silently select one.
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result)
            result[key] = value
        return result
    require(isinstance(raw, str) and bool(raw) and len(raw) <= 16 * 1024 * 1024)
    return json.loads(raw, object_pairs_hook=unique_pairs,
                      parse_constant=lambda value: require(False))


def attrs_map(component, load_yaml):
    attrs = component.get('component_k8s_attributes', [])
    require(isinstance(attrs, list))
    result = {}
    for attr in attrs:
        require(isinstance(attr, dict) and isinstance(attr.get('name'), str) and attr['name'] not in result)
        item = copy.deepcopy(attr)
        raw = item.get('attribute_value')
        if item['name'] in ('volumes', 'volumeMounts', 'nodeSelector'):
            item['attribute_value'] = load_yaml(raw) if isinstance(raw, str) else raw
        result[item['name']] = item
    return result


def portable_source_component(component, load_yaml):
    """Project only the SOURCE into the documented converter's expected result."""
    expected = copy.deepcopy(component)
    for key in ('service_env_map_list', 'service_connect_info_map_list'):
        if key in expected:
            require(isinstance(expected[key], list))
            require(all(isinstance(env, dict) and isinstance(env.get('attr_name'), str) for env in expected[key]))
            # This exact filter is Console's converter contract, not a heuristic
            # for all env/args or arbitrary PVC/Secret references.
            expected[key] = [env for env in expected[key] if not env['attr_name'].startswith('CLEANUP_')
                             and env['attr_name'] not in ('REGION_NAME', 'ENTERPRISE_DISK_CLEANUP')]
    attrs = attrs_map(expected, load_yaml)
    mounts = attrs.get('volumeMounts', {}).get('attribute_value', [])
    volumes = attrs.get('volumes', {}).get('attribute_value', [])
    require(isinstance(mounts, list) and isinstance(volumes, list))
    require(all(isinstance(item, dict) and isinstance(item.get('name'), str) for item in [*mounts, *volumes]))
    removed = {mount['name'] for mount in mounts if mount.get('mountPath') in ('/registry', '/data/disk-cleanup')
               or str(mount.get('mountPath', '')).startswith('/var/run/enterprise-registry-auth')}
    for volume in volumes:
        reference = (volume.get('persistentVolumeClaim') or {}).get('claimName') or (volume.get('secret') or {}).get('secretName')
        if owned_name(reference):
            removed.add(volume['name'])
    for key, values in (('volumes', volumes), ('volumeMounts', mounts)):
        if key in attrs:
            attrs[key]['attribute_value'] = [item for item in values if item['name'] not in removed]
    if 'nodeSelector' in attrs:
        selector = attrs['nodeSelector']['attribute_value']
        require(isinstance(selector, dict))
        selector.pop('kubernetes.io/hostname', None)
    attrs.pop('nodeName', None)
    expected['component_k8s_attributes'] = attrs
    expected['extend_method'] = 'state'
    require(isinstance(expected.setdefault('extend_method_map', {}), dict))
    expected['extend_method_map']['min_node'] = 1
    return expected


def portable_resources(resources, load_yaml):
    require(isinstance(resources, list))
    result = []
    for resource in resources:
        require(isinstance(resource, dict))
        document = resource.get('content')
        document = load_yaml(document) if isinstance(document, str) else document
        require(isinstance(document, dict))
        metadata = document.get('metadata') or {}
        require(isinstance(metadata, dict) and isinstance(metadata.get('labels') or {}, dict))
        if (owned_name(resource.get('name')) or owned_name(metadata.get('name'))
                or (metadata.get('labels') or {}).get('cleanup.rainbond.io/managed-by') == 'enterprise-base-installer'):
            continue
        result.append({**resource, 'content': document})
    return result


def verify_template(template, source, target, version, config, load_yaml):
    require(isinstance(template, dict) and isinstance(source, dict))
    require(template.get('group_key') == target['market']['store_app_id'] and template.get('group_version') == version)
    require(template.get('arch') == source.get('arch') == 'amd64')
    plugin = template.get('platform_plugin')
    require(isinstance(plugin, dict) and plugin.get('is_platform_plugin') is True)
    require(config.get('plugin_id') == BASE_PLUGIN and config.get('plugin_type') == 'JSInject'
            and config.get('inject_position') == [])
    require(all(plugin.get(key) == value for key, value in config.items()))
    require(plugin.get('bundled_disk_cleanup') is True
            and type(plugin.get('cleanup_installation_protocol')) is int
            and plugin['cleanup_installation_protocol'] == 1)
    annotations = template.get('annotations')
    require(isinstance(annotations, dict) and annotations.get(PROTOCOL_ANNOTATION) == '1')
    require(annotations == {**source.get('annotations', {}), PROTOCOL_ANNOTATION: '1'})
    source_apps, actual_apps = source.get('apps'), template.get('apps')
    require(isinstance(source_apps, list) and isinstance(actual_apps, list) and len(source_apps) == len(actual_apps) == 1)
    original, actual = source_apps[0], actual_apps[0]
    require(isinstance(original, dict) and isinstance(actual, dict))
    require(original.get('service_id') == target['components']['frontend']
            and original.get('service_cname') == config.get('frontend_component')
            and original.get('service_region') == target['region_name']
            and original.get('arch') == 'amd64')
    require(all(isinstance(original.get(key), str) and original[key] for key in (
        'service_id', 'tenant_id', 'service_key', 'service_cname', 'service_alias', 'deploy_version', 'image',
        'share_image', 'service_share_uuid')))
    require(all(key in original for key in ('cmd', 'probes', 'memory', 'port_map_list',
                                           'service_volume_map_list', 'mnt_relation_list')))
    for volume in actual.get('service_volume_map_list', []):
        require(isinstance(volume, dict) and not owned_name(volume.get('volume_name'))
                and volume.get('volume_path') not in ('/registry', '/data/disk-cleanup')
                and not str(volume.get('volume_path', '')).startswith('/var/run/enterprise-registry-auth'))
    for mount in actual.get('mnt_relation_list', []):
        require(isinstance(mount, dict) and not owned_name(mount.get('mnt_name'))
                and mount.get('mnt_dir') not in ('/registry', '/data/disk-cleanup'))
    require(isinstance(actual.get('service_image'), dict) and bool(actual['service_image']))
    require(actual.get('share_type') == 'image' and 'service_slug' not in actual and 'share_slug_path' not in actual)
    require(isinstance(actual.get('service_share_uuid'), str) and bool(actual['service_share_uuid']))
    expected = portable_source_component(original, load_yaml)
    observed = copy.deepcopy(actual)
    observed['component_k8s_attributes'] = attrs_map(actual, load_yaml)
    # Console rewrites ONLY these delivery fields/UUIDs before creating sync
    # events. image/share_image/deploy_version and every other runtime field
    # must remain identical to the frozen snapshot at this pre-sync boundary.
    for item in (expected, observed):
        for key in ('service_image', 'service_slug', 'share_slug_path', 'share_type', 'service_share_uuid'):
            item.pop(key, None)
    expected.setdefault('service_related_plugin_config', [])
    for dep in expected.get('dep_service_map_list', []):
        if dep.get('dep_service_key') == original['service_share_uuid']:
            dep['dep_service_key'] = actual['service_share_uuid']
    require(expected == observed)
    expected_resources = portable_resources(source.get('k8s_resources', []), load_yaml)
    actual_resources = portable_resources(template.get('k8s_resources', []), load_yaml)
    require(len(actual_resources) == len(template.get('k8s_resources', [])))
    require(actual_resources == expected_resources)
    # No other software content may disappear during portability conversion.
    for key, value in source.items():
        if key not in ('apps', 'k8s_resources', 'platform_plugin', 'annotations',
                       'group_key', 'group_name', 'group_version', 'group_dev_status',
                       'template_version', 'governance_mode'):
            require(template.get(key) == value)


def verify_prepared_result(result, target, version, share_id, source, config, load_yaml):
    require(isinstance(result, dict) and result.get('enterprise_id') == target['enterprise_id']
            and result.get('source') == 'local' and not result.get('truncated'))
    model = result.get('app_model')
    require(isinstance(model, dict) and model.get('app_id') == target['market']['store_app_id'])
    items = result.get('items')
    require(isinstance(items, list) and bool(items) and len(items) <= 100
            and all(isinstance(item, dict) for item in items))
    require(type(result.get('total')) is int and result['total'] == len(items))
    require(result.get('page', 1) == 1 and result.get('page_size', 100) == 100)
    require(not result.get('has_more') and not result.get('next_cursor'))
    matches = [item for item in items if isinstance(item, dict) and type(item.get('record_id')) is int
               and item['record_id'] == share_id]
    require(len(matches) == 1)
    row = matches[0]
    require(row.get('app_id') == target['market']['store_app_id'] and row.get('version') == version
            and str(row.get('group_id')) == str(target['app_id']) and row.get('share_team') == target['team_name']
            and row.get('enterprise_id') == target['enterprise_id'] and row.get('source') == 'local'
            and row.get('scope') == 'goodrain' and row.get('arch') == 'amd64' and not row.get('truncated'))
    # is_plugin is set by complete; false here is normal and not evidence of an
    # invalid template. is_complete must still identify the prepared window.
    require(row.get('is_complete') is False)
    verify_template(parse_json(row.get('app_template')), source, target, version, config, load_yaml)
