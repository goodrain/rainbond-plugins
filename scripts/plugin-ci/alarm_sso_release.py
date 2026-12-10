"""Opt-in Alarm SSO staging and public-export checks. No platform SDK required."""
import json
import re

ALARM_PLUGIN = 'rainbond-enterprise-alarm'
PROTOCOL_ANNOTATION = 'rainbond.io/alarm-host-sso-protocol'
STATUS_TOOL = 'rainbond_get_alarm_host_sso_status'
PREPARE_TOOL = 'rainbond_prepare_alarm_host_sso'
_IDENTIFIER = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$')
_IDENTITY_FIELDS = frozenset({
    'protocol', 'phase', 'binding_matches', 'enterprise_id', 'team_name', 'region_name',
    'plugin_id', 'app_id', 'region_app_id', 'backend_service_id',
})


def _status(value):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    text = str(value)
    return int(text) if text.isdigit() and 100 <= int(text) <= 599 else None


class AlarmSSOError(RuntimeError):
    """Fixed diagnostic codes only; never include source data or upstream errors."""
    def __init__(self, code, status_code=None):
        self.code = code
        self.status_code = _status(status_code)
        super().__init__('alarm SSO UNVERIFIED [{}]; deployment/publication is blocked'.format(code))


def _require(condition, code):
    if not condition:
        raise AlarmSSOError(code)


def _identifier(value):
    return isinstance(value, str) and _IDENTIFIER.fullmatch(value) is not None


def validate_target(plugin, target):
    """Return the opted-in role, or None without changing legacy targets."""
    _require(isinstance(target, dict), 'target')
    if 'alarm_host_sso' not in target:
        return None
    config = target['alarm_host_sso']
    _require(plugin == ALARM_PLUGIN and target.get('platform_plugin_id', plugin) == plugin
             and isinstance(config, dict) and set(config) == {'protocol', 'component'}, 'target')
    _require(type(config['protocol']) is int and config['protocol'] == 1, 'target')
    components = target.get('components')
    role = config['component']
    _require(isinstance(components, dict) and isinstance(role, str) and role in components, 'target')
    _require(all(_identifier(name) and _identifier(service_id) for name, service_id in components.items()), 'target')
    service_id = components[role]
    _require(sum(value.lower() == service_id.lower() for value in components.values()) == 1
             and role not in target.get('staging_build_only_components', []), 'target')
    enterprise = target.get('enterprise_id')
    _require(isinstance(enterprise, str) and re.fullmatch(r'[0-9a-f]{32}', enterprise) is not None
             and _identifier(target.get('team_name')) and _identifier(target.get('region_name')), 'target')
    app_id = target.get('app_id')
    _require(not isinstance(app_id, bool) and isinstance(app_id, (str, int))
             and str(app_id).isdigit() and int(app_id) > 0, 'target')
    return role


def _validate_plan(target, role, switch, env_updates):
    _require(isinstance(switch, (list, tuple)) and isinstance(env_updates, (list, tuple)), 'plan')
    _require(all(isinstance(item, (list, tuple)) and len(item) == 3 for item in switch), 'plan')
    selected = [item for item in switch if item[0] == role]
    service_id = target['components'][role]
    _require(len(selected) == 1 and selected[0][1] == service_id
             and isinstance(selected[0][2], str) and bool(selected[0][2])
             and sum(item[1] == service_id for item in switch) == 1, 'plan')
    for item in env_updates:
        _require(isinstance(item, (list, tuple)) and len(item) == 5 and isinstance(item[2], str), 'plan')
        _require(not item[2].startswith('RAINBOND_SSO_')
                 and item[0] != role and item[1] != service_id, 'plan')


def validate_plan(target, role, switch, env_updates):
    """Validate intent before the caller performs any port, stop or binding writes."""
    _require(role is not None and role == validate_target(ALARM_PLUGIN, target), 'plan')
    _validate_plan(target, role, switch, env_updates)


def _checked_identity(response, target, role, expected_region_app=None, prepared=False):
    _require(isinstance(response, dict) and set(response) == _IDENTITY_FIELDS, 'source_identity')
    _require(type(response['protocol']) is int and response['protocol'] == 1
             and response['phase'] in ('prepared', 'unprepared') and type(response['binding_matches']) is bool
             and (response['phase'] == 'prepared') == response['binding_matches'], 'source_identity')
    _require(response['enterprise_id'] == target['enterprise_id']
             and response['team_name'] == target['team_name'] and response['region_name'] == target['region_name']
             and response['plugin_id'] == ALARM_PLUGIN
             and type(response['app_id']) is int and response['app_id'] == int(target['app_id'])
             and response['backend_service_id'] == target['components'][role]
             and _identifier(response['region_app_id']), 'source_identity')
    if expected_region_app is not None:
        _require(response['region_app_id'] == expected_region_app, 'source_identity')
    if prepared:
        _require(response['phase'] == 'prepared' and response['binding_matches'] is True, 'prepare_unverified')
    return response


def _read_status(client, arguments, error_type):
    try:
        return client.call(STATUS_TOOL, arguments)
    except error_type as exc:
        raise AlarmSSOError('status_read', getattr(exc, 'status_code', None)) from None
    except Exception:
        raise AlarmSSOError('status_read') from None


def read_source_status(client, plugin, target, *, error_type, require_prepared=False):
    """Read and verify current source ownership; never prepare or replay a write."""
    role = validate_target(plugin, target)
    if role is None:
        return None
    _require(type(require_prepared) is bool, 'target')
    arguments = {'team_name': target['team_name'], 'region_name': target['region_name'], 'app_id': int(target['app_id'])}
    return _checked_identity(_read_status(client, arguments, error_type), target, role, prepared=require_prepared)


def prepare_source(client, plugin, target, switch, env_updates, *, error_type):
    """Verify source ownership, prepare once, and only READ after an unknown write.

    The caller supplies its classified MCP error type to avoid a circular import.
    No writes or reads are made for targets without the explicit Alarm capability.
    """
    role = validate_target(plugin, target)
    if role is None:
        return None
    _validate_plan(target, role, switch, env_updates)
    arguments = {'team_name': target['team_name'], 'region_name': target['region_name'], 'app_id': int(target['app_id'])}
    before = _checked_identity(_read_status(client, arguments, error_type), target, role)
    try:
        result = client.call(PREPARE_TOOL, arguments)
    except error_type as exc:
        status = _status(getattr(exc, 'status_code', None))
        unknown = (status is not None and status >= 500) or (
            status is None and getattr(exc, 'retryable', False) is True)
        if not unknown:
            raise AlarmSSOError('prepare_rejected', status) from None
        result = _read_status(client, arguments, error_type)
    except Exception:
        # Unclassified failures are not evidence that a write may be recovered.
        raise AlarmSSOError('prepare_rejected') from None
    return _checked_identity(result, target, role, before['region_app_id'], prepared=True)


def _unique_json_pairs(pairs):
    value = {}
    for key, item in pairs:
        _require(key not in value, 'export_environment')
        value[key] = item
    return value


def _invalid_json_constant(_value):
    raise AlarmSSOError('export_environment')


def _environment_list(value, key):
    _require(isinstance(value, list), 'export_environment')
    for item in value:
        _require(isinstance(item, dict) and isinstance(item.get(key), str) and bool(item[key])
                 and not item[key].startswith('RAINBOND_SSO_'), 'export_environment')


def validate_export(target, template):
    """Check the actual frozen public export; do not rebuild or mutate it.

    Console's portable converter emits JSON for Kubernetes env attributes. YAML
    or malformed values are unverified here, rather than parsed permissively.
    Runtime fingerprints remain the caller's separate responsibility.
    """
    role = validate_target(ALARM_PLUGIN, target)
    if role is None:
        return None
    _require(isinstance(template, dict), 'export_identity')
    plugin = template.get('platform_plugin')
    annotations = template.get('annotations')
    _require(isinstance(plugin, dict) and plugin.get('is_platform_plugin') is True
             and plugin.get('plugin_id') == ALARM_PLUGIN and isinstance(annotations, dict)
             and annotations.get(PROTOCOL_ANNOTATION) == '1', 'export_protocol')
    components = template.get('apps')
    _require(isinstance(components, list) and all(isinstance(item, dict) for item in components), 'export_identity')
    _require(sum(item.get('service_id') == target['components'][role] for item in components) == 1, 'export_identity')
    for component in components:
        for name in ('service_env_map_list', 'service_connect_info_map_list'):
            if name in component:
                _environment_list(component[name], 'attr_name')
        attributes = component.get('component_k8s_attributes', [])
        _require(isinstance(attributes, list) and all(isinstance(item, dict) for item in attributes), 'export_environment')
        for attribute in attributes:
            if attribute.get('name') != 'env':
                continue
            value = attribute.get('attribute_value')
            if isinstance(value, str):
                try:
                    value = json.loads(value, object_pairs_hook=_unique_json_pairs, parse_constant=_invalid_json_constant)
                except (ValueError, TypeError):
                    raise AlarmSSOError('export_environment') from None
            _environment_list(value, 'name')
    return True
