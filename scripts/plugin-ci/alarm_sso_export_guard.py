"""Verify the actual record-bound Alarm delivery template, never the restore snapshot."""
import copy
import json
import re
from urllib.parse import urlsplit

from alarm_sso_release import ALARM_PLUGIN, PROTOCOL_ANNOTATION, AlarmSSOError, validate_export, validate_target


def require(value, code):
    if not value:
        raise AlarmSSOError(code)


def parse_template(raw):
    require(isinstance(raw, str) and 0 < len(raw) <= 16 * 1024 * 1024, 'export_format')

    def unique(pairs):
        value = {}
        for key, item in pairs:
            require(key not in value, 'export_format')
            value[key] = item
        return value

    def invalid(_value):
        raise AlarmSSOError('export_format')

    return json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)


def attributes(component, load_yaml, strip=False):
    result = {}
    values = component.get('component_k8s_attributes', [])
    require(isinstance(values, list), 'export_runtime')
    for value in values:
        require(
            isinstance(value, dict) and isinstance(value.get('name'), str) and value['name'] not in result,
            'export_runtime')
        item = copy.deepcopy(value)
        if item['name'] in ('env', 'volumes', 'volumeMounts', 'nodeSelector'):
            raw = item.get('attribute_value')
            raw = load_yaml(raw) if isinstance(raw, str) else raw
            if item['name'] == 'env':
                require(
                    isinstance(raw, list)
                    and all(isinstance(env, dict) and isinstance(env.get('name'), str) for env in raw),
                    'export_runtime')
                if strip:
                    raw = [env for env in raw if not env['name'].startswith('RAINBOND_SSO_')]
            item['attribute_value'] = raw
        result[item['name']] = item
    return result


def source_binding(component, target, identity):
    values = {}
    for key in ('service_env_map_list', 'service_connect_info_map_list'):
        for env in component.get(key, []):
            require(isinstance(env, dict) and isinstance(env.get('attr_name'), str), 'source_binding')
            if env['attr_name'].startswith('RAINBOND_SSO_'):
                require(env['attr_name'] not in values and isinstance(env.get('attr_value'), str), 'source_binding')
                values[env['attr_name']] = env['attr_value']
    names = {
        'RAINBOND_SSO_ENABLED', 'RAINBOND_SSO_PROTOCOL', 'RAINBOND_SSO_CONTEXT_URL', 'RAINBOND_SSO_ENTERPRISE_ID',
        'RAINBOND_SSO_REGION_NAME', 'RAINBOND_SSO_REGION_APP_ID'
    }
    require(
        set(values) == names and values['RAINBOND_SSO_ENABLED'] == 'true' and values['RAINBOND_SSO_PROTOCOL'] == '1'
        and values['RAINBOND_SSO_ENTERPRISE_ID'] == target['enterprise_id']
        and values['RAINBOND_SSO_REGION_NAME'] == target['region_name']
        and values['RAINBOND_SSO_REGION_APP_ID'] == identity['region_app_id']
        and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', values['RAINBOND_SSO_REGION_APP_ID']) is not None,
        'source_binding')
    origin = urlsplit(values['RAINBOND_SSO_CONTEXT_URL'])
    require(
        origin.scheme == 'http' and origin.port == 7070 and not origin.username and not origin.password
        and not origin.query and not origin.fragment and re.fullmatch(
            r'rbd-app-ui\.[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\.svc\.cluster\.local', origin.hostname or '') is not None
        and origin.path
        == '/console/regions/' + target['region_name'] + '/plugins/' + ALARM_PLUGIN + '/session-context',
        'source_binding')


def verify_template(template, source, target, version, config, load_yaml, identity):
    role = validate_target(ALARM_PLUGIN, target)
    require(isinstance(template, dict) and isinstance(source, dict), 'export_format')
    validate_export(target, template)
    architecture = target.get('arch', 'amd64')
    require(
        architecture in ('amd64', 'arm64') and target['market'].get('arch', 'amd64') == architecture
        and template.get('arch') == source.get('arch') == architecture, 'export_runtime')
    require(
        template.get('group_key') == target['market']['store_app_id'] and template.get('group_version') == version,
        'export_identity')
    require(
        isinstance(config, dict) and config.get('plugin_id') == ALARM_PLUGIN
        and all(template['platform_plugin'].get(key) == value for key, value in config.items()), 'export_protocol')
    require(
        template.get('annotations') == {
            **(source.get('annotations') or {}), PROTOCOL_ANNOTATION: '1'
        }, 'export_runtime')
    original_apps, actual_apps = source.get('apps'), template.get('apps')
    require(
        isinstance(original_apps, list) and isinstance(actual_apps, list) and len(original_apps) == len(actual_apps) > 0
        and all(isinstance(app, dict) for app in original_apps + actual_apps), 'export_runtime')
    original = {app.get('service_id'): app for app in original_apps}
    actual = {app.get('service_id'): app for app in actual_apps}
    require(
        len(original) == len(original_apps) and len(actual) == len(actual_apps) and set(original) == set(actual)
        and set(target['components'].values()) <= set(original), 'export_runtime')
    source_binding(original[target['components'][role]], target, identity)
    uuid_map = {}
    for sid, app in original.items():
        require(
            app.get('service_region') == target['region_name'] and all(
                isinstance(app.get(key), str) and app[key]
                for key in ('service_id', 'service_key', 'service_cname', 'service_alias', 'tenant_id',
                            'deploy_version', 'image', 'share_image', 'service_share_uuid')), 'export_runtime')
        require(
            all(key in app for key in ('cmd', 'probes', 'memory', 'port_map_list', 'service_volume_map_list',
                                       'mnt_relation_list')), 'export_runtime')
        observed = actual[sid]
        require(
            isinstance(observed.get('service_share_uuid'), str) and bool(observed['service_share_uuid'])
            and isinstance(observed.get('service_image'), dict) and bool(observed['service_image'])
            and observed.get('share_type') == 'image' and 'service_slug' not in observed
            and 'share_slug_path' not in observed, 'export_runtime')
        uuid_map[app['service_share_uuid']] = observed['service_share_uuid']
    for sid, app in original.items():
        expected = copy.deepcopy(app)
        observed = copy.deepcopy(actual[sid])
        for key in ('service_env_map_list', 'service_connect_info_map_list'):
            if key in expected:
                expected[key] = [env for env in expected[key] if not env['attr_name'].startswith('RAINBOND_SSO_')]
        expected['component_k8s_attributes'] = attributes(app, load_yaml, strip=True)
        observed['component_k8s_attributes'] = attributes(actual[sid], load_yaml)
        for item in (expected, observed):
            for key in ('service_image', 'service_slug', 'share_slug_path', 'share_type', 'service_share_uuid'):
                item.pop(key, None)
        expected.setdefault('service_related_plugin_config', [])
        for dep in expected.get('dep_service_map_list', []):
            if dep.get('dep_service_key') in uuid_map:
                dep['dep_service_key'] = uuid_map[dep['dep_service_key']]
        require(expected == observed, 'export_runtime')
    for key, value in source.items():
        if key not in ('apps', 'platform_plugin', 'annotations', 'group_key', 'group_name', 'group_version',
                       'group_dev_status', 'template_version', 'governance_mode'):
            require(template.get(key) == value, 'export_runtime')


def verify_prepared_receipt(result, target, version, share_id, source, config, load_yaml, source_identity):
    """Require the authenticated pending-record receipt; never fall back to a SKU query."""
    if validate_target(ALARM_PLUGIN, target) is None:
        return None
    try:
        role = validate_target(ALARM_PLUGIN, target)
        require(
            isinstance(source_identity, dict) and type(source_identity.get('protocol')) is int
            and source_identity['protocol'] == 1 and source_identity.get('phase') == 'prepared'
            and source_identity.get('binding_matches') is True
            and source_identity.get('enterprise_id') == target['enterprise_id']
            and source_identity.get('team_name') == target['team_name']
            and source_identity.get('region_name') == target['region_name']
            and source_identity.get('plugin_id') == ALARM_PLUGIN and type(source_identity.get('app_id')) is int
            and source_identity['app_id'] == int(target['app_id'])
            and source_identity.get('backend_service_id') == target['components'][role]
            and isinstance(source_identity.get('region_app_id'), str) and source_identity['region_app_id'],
            'source_identity')
        require(
            isinstance(result, dict) and result.get('prepared_export_supported') is True
            and result.get('prepared_export_available') is True and result.get('prepared_export_status') == 'available'
            and 'prepared_export_reason' not in result, 'export_receipt')
        row = result.get('prepared_export_version')
        require(
            isinstance(row, dict) and type(row.get('ID')) is int and row['ID'] > 0 and type(row.get('record_id')) is int
            and row['record_id'] == share_id and type(row.get('share_user')) is int and row['share_user'] > 0
            and 'region_name' in row and row['region_name'] in (None, '', target['region_name'])
            and row.get('app_id') == target['market']['store_app_id'] and row.get('version') == version
            and str(row.get('group_id')) == str(target['app_id']) and row.get('share_team') == target['team_name']
            and row.get('enterprise_id') == target['enterprise_id'] and row.get('source') == 'local'
            and row.get('scope') == 'goodrain' and row.get('arch') == target.get('arch', 'amd64')
            and row.get('is_complete') is False and not row.get('truncated'), 'export_identity')
        verify_template(parse_template(row.get('app_template')), source, target, version, config, load_yaml,
                        source_identity)
        return True
    except AlarmSSOError:
        raise
    except Exception:
        raise AlarmSSOError('export_runtime') from None
