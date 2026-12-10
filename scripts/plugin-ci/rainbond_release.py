#!/usr/bin/env python3
"""Deploy a plugin release to the staging Rainbond and publish its template.

Talks to the Rainbond console MCP endpoint (POST <url>/console/mcp/query,
JSON-RPC "tools/call") with an MCP-scoped JWT. Optional portable resource
packaging lazily loads the pinned PyYAML dependency; other commands use stdlib.

Environment:
  RAINBOND_URL            staging console base URL, e.g. http://host:7071
  RAINBOND_TOKEN          MCP-scoped JWT issued by that console (GitHub secret)
  PLUGIN_STAGING_TARGETS  JSON object keyed by plugin id, see docs/plugin-ci.md
  RELEASE_ARCHITECTURE   amd64 (default) or arm64; must match the target's arch

The workflow selects the URL, token and targets for one architecture together.
ARM targets must explicitly declare arch=arm64; older targets without arch are
treated as amd64. Snapshots and market app IDs stay local to that target.

Commands:
  validate-target --plugin P
      Validate the selected architecture's target without contacting Rainbond.

  deploy-staging  --plugin P --version V --components-json JSON
  deploy-staging  --plugin P --version V --backend-image IMG --frontend-image IMG
      Switch the staging app's components to the new images, deploy them, wait
      until every deployment succeeds and the platform plugin reports RUNNING,
      then create an app snapshot named V. JSON is the release plan's component
      list (changed_plugins.py --release-plan): each {"component", "image"} is
      deployed to the staging component of that name, and one with
      "env": {"component": C, "name": N} is written to component C as env N
      instead (C is then redeployed). Prints the snapshot version id (and
      writes snapshot_version_id to $GITHUB_OUTPUT).

  publish  --plugin P --version V [--snapshot-version-id N]
      Publish the staging snapshot named V (or snapshot id N) to the market
      configured for the plugin, as a new version of the existing market app
      (store_app_id), through the console's normal publish flow with
      both the plugin category and platform_plugin template metadata set.
      Refuses when no such snapshot exists, i.e.
      the version never passed deploy-staging.
"""
import argparse
import ast
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TERMINAL_OK = "success"
TERMINAL_FAIL = "failure"
TRANSIENT_HTTP_STATUSES = {502, 503, 504}


def safe_http_status(value):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    return int(value) if str(value).isdigit() and 100 <= int(value) <= 599 else None


class RainbondError(RuntimeError):
    def __init__(self, message, *, retryable=False, status_code=None):
        super().__init__(message)
        self.retryable = retryable
        self.status_code = safe_http_status(status_code)


class McpClient:
    def __init__(self, base_url, token, opener=None, timeout=150):
        if not base_url or not token:
            raise RainbondError("RAINBOND_URL and RAINBOND_TOKEN must be set")
        self.endpoint = base_url.rstrip("/") + "/console/mcp/query"
        self.token = token
        self.timeout = timeout
        self.opener = opener or urllib.request.urlopen
        self._id = 0

    def call(self, tool, arguments):
        self._id += 1
        body = json.dumps({
            "jsonrpc": "2.0",
            "id": self._id,
            "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        }, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(
            self.endpoint,
            data=body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "Authorization": "Bearer " + self.token,
            },
        )
        # CRD-heavy snapshots can take minutes to upload from a hosted runner.
        # Keep ordinary calls bounded while allowing this larger write to finish.
        request_timeout = self.timeout
        if tool == "rainbond_create_app_version_snapshot":
            request_timeout = max(request_timeout, 1500)
            log(f"snapshot request: {len(body)} bytes, timeout {request_timeout}s")
        try:
            with self.opener(request, timeout=request_timeout) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:500]
            raise RainbondError(f"{tool}: HTTP {exc.code}: {detail}",
                                retryable=exc.code in TRANSIENT_HTTP_STATUSES, status_code=exc.code) from None
        except urllib.error.URLError as exc:
            raise RainbondError(f"{tool}: cannot reach {self.endpoint}: {exc.reason}",
                                retryable=isinstance(exc.reason, (TimeoutError, ConnectionError))) from None
        except (TimeoutError, ConnectionError) as exc:
            raise RainbondError(f"{tool}: connection failed: {type(exc).__name__}", retryable=True) from None

        if payload.get("error"):
            raise RainbondError(f"{tool}: {payload['error']}")
        result = payload.get("result") or {}
        data = result.get("structuredContent")
        if data is None:
            content = result.get("content") or []
            text = content[0].get("text", "{}") if content else "{}"
            try:
                data = json.loads(text)
            except ValueError:
                data = {"text": text}
        if result.get("isError"):
            details = data.get("details") if isinstance(data, dict) else None
            retryable = (isinstance(data, dict)
                         and str(data.get("status_code")) in {str(code) for code in TRANSIENT_HTTP_STATUSES}
                         and isinstance(details, dict) and details.get("retryable") is True)
            # Calls are never replayed here: a failed write may already have applied.
            raise RainbondError(f"{tool}: {json.dumps(data, ensure_ascii=False)[:500]}", retryable=retryable,
                                status_code=data.get("status_code") if isinstance(data, dict) else None)
        return data


def load_target(plugin):
    architecture = os.environ.get("RELEASE_ARCHITECTURE", "amd64")
    if architecture not in {"amd64", "arm64"}:
        raise RainbondError(f"unsupported release architecture: {architecture!r}; choose amd64 or arm64")
    raw = os.environ.get("PLUGIN_STAGING_TARGETS", "").strip()
    if not raw:
        raise RainbondError("PLUGIN_STAGING_TARGETS is not set (repository variable)")
    try:
        targets = json.loads(raw)
    except ValueError as exc:
        raise RainbondError(f"PLUGIN_STAGING_TARGETS is not valid JSON: {exc}") from None
    if not isinstance(targets, dict):
        raise RainbondError("PLUGIN_STAGING_TARGETS must be a JSON object keyed by plugin id")
    target = targets.get(plugin)
    if not target:
        raise RainbondError(f"PLUGIN_STAGING_TARGETS has no entry for {plugin}")
    if not isinstance(target, dict):
        raise RainbondError(f"staging target for {plugin} must be a JSON object")
    target_architecture = target.get("arch", "amd64")
    if target_architecture != architecture:
        raise RainbondError(
            f"staging target for {plugin} has architecture {target_architecture!r}, "
            f"but the release selected {architecture}; configure a separate {architecture} target with matching arch"
        )
    market = target.get("market") or {}
    if not isinstance(market, dict) or market.get("arch", "amd64") != architecture:
        raise RainbondError(f"staging target for {plugin} needs market architecture {architecture!r}")
    required = ["team_name", "region_name", "app_id", "components"]
    missing = [key for key in required if not target.get(key)]
    if missing:
        raise RainbondError(f"staging target for {plugin} is missing: {', '.join(missing)}")
    if any(not isinstance(target[key], str) or not target[key].strip() for key in ("team_name", "region_name")):
        raise RainbondError(f"staging target for {plugin} needs nonempty team_name and region_name strings")
    app_id = target["app_id"]
    if isinstance(app_id, bool) or not isinstance(app_id, (int, str)) or not str(app_id).isdigit() or int(app_id) < 1:
        raise RainbondError(f"staging target for {plugin} needs a positive app_id")
    components = target["components"]
    if not isinstance(components, dict) or any(
        not isinstance(role, str) or not role.strip() or not isinstance(service_id, str) or not service_id.strip()
        for role, service_id in components.items()
    ):
        raise RainbondError(f"staging target for {plugin} needs a components object mapping roles to service IDs")
    if "staging_recreate_components" in target:
        roles = target["staging_recreate_components"]
        if (not isinstance(roles, list) or not roles
                or any(not isinstance(role, str) or role not in components for role in roles)
                or len(set(roles)) != len(roles)
                or any(list(components.values()).count(components[role]) != 1 for role in roles)):
            raise RainbondError("staging_recreate_components must be nonempty unique component roles with unaliased service IDs")
    if "staging_http_ports" in target:
        ports = target["staging_http_ports"]
        if (not isinstance(ports, dict) or not ports
                or any(not isinstance(role, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", role)
                       or role not in components or type(port) is not int or not 1 <= port <= 65535
                       or list(components.values()).count(components[role]) != 1 for role, port in ports.items())):
            raise RainbondError("staging HTTP port contract failed [target]")
    if "staging_build_only_components" in target:
        roles = target["staging_build_only_components"]
        if (not isinstance(roles, list)
                or any(not isinstance(role, str) or role not in components for role in roles)
                or len(set(roles)) != len(roles)
                or len({components[role] for role in roles}) != len(roles)):
            raise RainbondError("staging_build_only_components must be unique component roles with unique service IDs")
    if "plugin_views" in target:
        views = target["plugin_views"]
        if (not isinstance(views, list) or
                any(not isinstance(view, str) or view not in {"Platform", "Team", "Application", "Component"}
                    for view in views) or len(set(views)) != len(views)):
            raise RainbondError(f"staging target for {plugin} needs a unique valid plugin_views list")
        if views and not components.get("frontend"):
            raise RainbondError(f"staging target for {plugin} needs a frontend component for nonempty plugin_views")
    if "snapshot_resource_allowlist" in target:
        allowlist = target["snapshot_resource_allowlist"]
        message = f"staging target for {plugin} needs a nonempty, unique valid snapshot_resource_allowlist"
        if not isinstance(allowlist, list) or not allowlist:
            raise RainbondError(message)
        seen = set()
        for item in allowlist:
            if not isinstance(item, dict) or set(item) != {"kind", "name"}:
                raise RainbondError(message)
            kind, name = item["kind"], item["name"]
            if (not isinstance(kind, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9]*", kind)
                    or not isinstance(name, str) or not name or len(name) > 253
                    or any(len(label) > 63 or not re.fullmatch(r"[a-z0-9](?:[-a-z0-9]*[a-z0-9])?", label)
                           for label in name.split("."))):
                raise RainbondError(message)
            identity = (kind, name)
            if identity in seen:
                raise RainbondError(message)
            seen.add(identity)
    if "snapshot_resource_normalize_metadata" in target:
        normalize = target["snapshot_resource_normalize_metadata"]
        if not isinstance(normalize, bool):
            raise RainbondError(f"staging target for {plugin} needs a boolean snapshot_resource_normalize_metadata")
        if normalize and not target.get("snapshot_resource_allowlist"):
            raise RainbondError("snapshot_resource_normalize_metadata requires snapshot_resource_allowlist")
    if "require_cleanup_export_validation" in target and not isinstance(target["require_cleanup_export_validation"], bool):
        raise RainbondError("require_cleanup_export_validation must be a boolean")
    if target.get("require_cleanup_export_validation"):
        if (plugin != "rainbond-enterprise-base" or target.get("platform_plugin_id", plugin) != plugin
                or target.get("arch") != architecture or market.get("arch") != architecture
                or not components.get("frontend")
                or len(set(components.values())) != 1 or target.get("plugin_views") != []
                or not isinstance(target.get("enterprise_id"), str)
                or not re.fullmatch(r"[0-9a-f]{32}", target["enterprise_id"])):
            raise RainbondError("cleanup export validation requires a single-component Base target, explicit matching target/market arch, plugin_views=[] and enterprise_id")
    from alarm_sso_release import AlarmSSOError, validate_target as validate_alarm_target
    try:
        validate_alarm_target(plugin, target)
    except AlarmSSOError as exc:
        raise RainbondError(str(exc), status_code=exc.status_code) from None
    return target


def log(message):
    print(message, file=sys.stderr, flush=True)


def wait_for_event(client, ctx, service_id, event_id, deadline, sleep=time.sleep):
    while True:
        result = client.call("rainbond_wait_for_build_completion", {
            **ctx, "service_id": service_id, "event_id": event_id, "timeout": 120,
        })
        status = (result.get("status") or "").lower()
        if status == TERMINAL_OK:
            return result
        if status == TERMINAL_FAIL:
            reason = result.get("error_summary") or result.get("classified_reason") or result
            raise RainbondError(f"deployment of {service_id} failed: {reason}")
        if time.monotonic() > deadline:
            raise RainbondError(f"deployment of {service_id} did not finish in time (event {event_id})")
        sleep(5)


def wait_for_plugin(client, region_name, plugin, deadline, sleep=time.sleep):
    last = None
    while True:
        try:
            items = client.call("rainbond_list_platform_plugins", {"region_name": region_name}).get("items") or []
        except RainbondError as exc:
            if not exc.retryable:
                raise
            last = "plugin status read temporarily unavailable"
            log(f"warning: {last}; retrying within the deployment deadline")
        else:
            item = next((i for i in items if i.get("plugin_id") == plugin), None)
            last = item and {k: item.get(k) for k in ("installed", "status", "installed_version")}
            if item and item.get("installed") and item.get("status") == "RUNNING":
                return item
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sleep(min(10, remaining))
        if time.monotonic() >= deadline:
            break
    raise RainbondError(f"platform plugin {plugin} is not RUNNING: {last}")


def wait_for_components(client, ctx, targets, deadline, sleep=time.sleep):
    """Do not let a healthy old pod or aggregate plugin state hide an active rollout."""
    last = None
    known_statuses = {"running", "upgrade", "starting", "building", "waiting", "abnormal",
                      "some_abnormal", "closed", "undeploy", "stopping", "unknown"}
    while True:
        try:
            components = client.call("rainbond_get_app_health_overview", ctx).get("components") or []
        except RainbondError as exc:
            if not exc.retryable:
                raise
            last = "component health read temporarily unavailable"
            log(f"warning: {last}; retrying within the deployment deadline")
        else:
            states = {}
            for role, service_id in targets.items():
                matches = [item for item in components
                           if isinstance(item, dict) and item.get("service_id") == service_id]
                item = matches[0] if len(matches) == 1 else {}
                status = str(item.get("status") or "unknown").lower()
                states[role] = {"status": status if status in known_statuses else "unknown",
                                "critical_blocker": bool(item.get("critical_blocker"))}
            if states != last:
                log(f"target component health: {states}")
            last = states
            if states and all(state["status"] == "running" and not state["critical_blocker"]
                              for state in states.values()):
                return states
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        sleep(min(10, remaining))
        if time.monotonic() >= deadline:
            break
    raise RainbondError(f"target components are not running: {last}")


def staging_context(target):
    return {
        "team_name": target["team_name"],
        "region_name": target["region_name"],
        "app_id": int(target["app_id"]),
    }


def require_architecture(value, architecture, description):
    if isinstance(value, str):
        # The market can prepend a comma when adding an app's first architecture.
        values = {item.strip() for item in re.split(r"[,&]", value) if item.strip()}
    elif isinstance(value, list) and all(isinstance(item, str) for item in value):
        values = set(value)
    else:
        values = set()
    if values != {architecture}:
        raise RainbondError(f"{description} architecture does not match {architecture}")


def read_release_component_detail(client, ctx, service_id):
    try:
        detail = client.call("rainbond_get_component_detail", {**ctx, "service_id": service_id})
    except Exception:
        # Detail/tool errors may contain source configuration. Never print it.
        raise RainbondError(f"cannot verify build source and architecture for component {service_id}") from None
    if not isinstance(detail, dict):
        raise RainbondError(f"cannot verify build source and architecture for component {service_id}")
    return detail


def verify_component_architectures(client, ctx, target):
    # Keep legacy amd64 environments compatible; ARM is explicitly opt-in and
    # must prove its live components are ARM before any image/env mutation.
    details = {}
    if target.get("arch", "amd64") != "arm64":
        return details
    for role, service_id in target["components"].items():
        if service_id not in details:
            details[service_id] = read_release_component_detail(client, ctx, service_id)
        require_architecture(details[service_id].get("arch"), "arm64", f"component {role}")
    return details


def verify_component_image_sources(client, ctx, owners, details):
    for role, service_id in owners.items():
        if service_id not in details:
            details[service_id] = read_release_component_detail(client, ctx, service_id)
        source = details[service_id].get("service_source")
        if source == "source_code":
            raise RainbondError(f"component {role} uses source_code; configure its image build source before releasing")
        if not isinstance(source, str) or source not in {"docker_image", "docker_run", "docker_compose", "market"}:
            raise RainbondError(f"component {role} has no verified image build source; configure it before releasing")


def staging_http_components(target, switch):
    selected = {}
    for role in target.get("staging_http_ports", {}):
        matches = [service_id for owner, service_id, _ in switch if owner == role]
        if (matches != [target["components"][role]]
                or role in target.get("staging_build_only_components", [])):
            raise RainbondError("staging HTTP port contract failed [owner]")
        selected[role] = target["components"][role]
    return selected


def read_http_port_summary(client, ctx, service_id, number):
    try:
        result = client.call("rainbond_manage_component_ports", {
            **ctx, "service_id": service_id, "operation": "summary",
        })
    except Exception:
        raise RainbondError("staging HTTP port contract failed [summary]") from None
    ports = result.get("ports") if isinstance(result, dict) else None
    items = ports.get("items") if isinstance(ports, dict) else None
    total = ports.get("total") if isinstance(ports, dict) else None
    if (not isinstance(result, dict) or result.get("service_id") != service_id or not isinstance(items, list)
            or type(total) is not int or total != len(items)
            or any(not isinstance(item, dict) or type(item.get("ID")) is not int or item["ID"] < 1
                   or type(item.get("container_port")) is not int or not 1 <= item["container_port"] <= 65535
                   or item.get("service_id") != service_id for item in items)
            or len({item["ID"] for item in items}) != len(items)):
        raise RainbondError("staging HTTP port contract failed [summary]")
    matches = [item for item in items if type(item.get("container_port")) is int and item["container_port"] == number]
    if len(matches) != 1:
        raise RainbondError("staging HTTP port contract failed [summary]")
    port = matches[0]
    if (not isinstance(port.get("tenant_id"), str) or not port["tenant_id"].strip()
            or type(port.get("mapping_port")) is not int or not 0 <= port["mapping_port"] <= 65535
            or not isinstance(port.get("protocol"), str) or port["protocol"] not in {"http", "tcp", "stream"}
            or not isinstance(port.get("port_alias"), str) or port.get("is_inner_service") is not True
            or type(port.get("is_outer_service")) is not bool
            or not isinstance(port.get("k8s_service_name"), str) or not port["k8s_service_name"].strip()):
        raise RainbondError("staging HTTP port contract failed [unsafe]")
    if port["protocol"] != "http" and port["is_outer_service"] is not False:
        raise RainbondError("staging HTTP port contract failed [unsafe]")
    try:
        json.dumps(items, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError):
        raise RainbondError("staging HTTP port contract failed [summary]") from None
    return {item["ID"]: item for item in items}, port


def ensure_staging_http_ports(client, ctx, target, owners, details):
    """Verify every selected port first, then change only a proven private protocol once."""
    configured = target.get("staging_http_ports", {})
    if not configured:
        return {}
    if any(owners.get(role) != target["components"][role] for role in configured):
        raise RainbondError("staging HTTP port contract failed [owner]")
    try:
        components = client.call("rainbond_get_app_health_overview", ctx).get("components")
    except Exception:
        raise RainbondError("staging HTTP port contract failed [identity]") from None
    if not isinstance(components, list):
        raise RainbondError("staging HTTP port contract failed [identity]")
    verified = {}
    for role, number in configured.items():
        service_id = owners[role]
        matches = [item for item in components if isinstance(item, dict) and item.get("service_id") == service_id]
        detail = details.get(service_id)
        if detail is None:
            try:
                detail = read_release_component_detail(client, ctx, service_id)
            except Exception:
                raise RainbondError("staging HTTP port contract failed [identity]") from None
            details[service_id] = detail
        if (len(matches) != 1 or not isinstance(detail, dict) or detail.get("service_id") != service_id
                or detail.get("app_id", ctx["app_id"]) != ctx["app_id"]
                or detail.get("service_source") not in {"docker_image", "docker_run", "docker_compose", "market"}):
            raise RainbondError("staging HTTP port contract failed [identity]")
        verified[role] = read_http_port_summary(client, ctx, service_id, number)
    # No write can occur until all selected roles have a safe, uniquely identified port.
    result = {}
    for role, (before, port) in verified.items():
        if port["protocol"] == "http":
            result[role] = port
            continue
        try:
            client.call("rainbond_manage_component_ports", {
                **ctx, "service_id": owners[role], "operation": "update_protocol",
                "port": configured[role], "protocol": "http",
            })
        except Exception:
            # An unknown write may already have applied. Stop without replay or raw payloads.
            raise RainbondError("staging HTTP port contract failed [write_unknown]; "
                                "inspect port state before retrying") from None
        try:
            after, updated = read_http_port_summary(client, ctx, owners[role], configured[role])
        except Exception:
            raise RainbondError("staging HTTP port contract failed [readback]") from None
        expected = {identity: ({**item, "protocol": "http"} if identity == port["ID"] else item)
                    for identity, item in before.items()}
        try:
            unchanged = json.dumps(after, sort_keys=True, allow_nan=False) == json.dumps(
                expected, sort_keys=True, allow_nan=False)
        except (TypeError, ValueError):
            raise RainbondError("staging HTTP port contract failed [readback]") from None
        if not unchanged:
            raise RainbondError("staging HTTP port contract failed [readback]")
        result[role] = updated
    return result


def verify_snapshot_http_ports(client, ctx, version_id, target, expected=None):
    """Reject an incompatible frozen port; never repair source or snapshot while publishing."""
    configured = target.get("staging_http_ports", {})
    if not configured:
        return
    try:
        if expected is None:
            expected = {role: read_http_port_summary(client, ctx, target["components"][role], number)[1]
                        for role, number in configured.items()}
        if (set(expected) != set(configured)
                or any(port.get("protocol") != "http" for port in expected.values())):
            raise ValueError()
        detail = client.call("rainbond_get_app_version_snapshot_detail", {
            **ctx, "version_id": int(version_id),
        })
        components = detail["detail"]["template"]["apps"]
        if not isinstance(components, list) or any(not isinstance(item, dict) for item in components):
            raise ValueError()
        fields = ("container_port", "protocol", "port_alias", "is_inner_service", "is_outer_service", "k8s_service_name")
        for role, number in configured.items():
            matches = [item for item in components if item.get("service_id") == target["components"][role]]
            if len(matches) != 1:
                raise ValueError()
            ports = matches[0].get("port_map_list")
            if not isinstance(ports, list):
                raise ValueError()
            if any(not isinstance(item, dict) or type(item.get("container_port")) is not int for item in ports):
                raise ValueError()
            selected = [port for port in ports if port["container_port"] == number]
            if len(selected) != 1:
                raise ValueError()
            port = selected[0]
            if (port.get("protocol") != "http" or port.get("is_inner_service") is not True
                    or type(port.get("is_outer_service")) is not bool
                    or not isinstance(port.get("port_alias"), str)
                    or not isinstance(port.get("k8s_service_name"), str) or not port["k8s_service_name"].strip()
                    or any(port.get(field) != expected[role].get(field) for field in fields)):
                raise ValueError()
    except Exception:
        # Snapshot errors can carry complete templates and source configuration.
        raise RainbondError("staging HTTP port contract failed [snapshot]") from None


def verify_snapshot_architecture(client, ctx, snapshot, architecture):
    if "arch" in snapshot:
        require_architecture(snapshot["arch"], architecture, "snapshot")
    if architecture != "arm64":
        return
    detail = client.call("rainbond_get_app_version_snapshot_detail", {
        **ctx, "version_id": int(snapshot["version_id"]),
    }).get("detail") or {}
    template = detail.get("template") or {}
    require_architecture(template.get("arch"), architecture, "snapshot template")
    components = template.get("apps") or []
    if not isinstance(components, list) or not components:
        raise RainbondError("snapshot has no components to verify architecture")
    for component in components:
        # Console derives the market architecture from each frozen service and
        # defaults a missing service.arch to amd64. Never silently accept that.
        require_architecture(component.get("arch"), architecture, "snapshot component")


def find_snapshot(client, ctx, version, architecture="amd64"):
    items = client.call("rainbond_list_app_version_snapshots", ctx).get("items") or []
    match = next((i for i in items if i.get("version") == version), None)
    if match:
        verify_snapshot_architecture(client, ctx, match, architecture)
    return match and match.get("version_id")


K8S_RESOURCE_FIELDS = ("name", "kind", "content", "state", "error_overview")


def parse_k8s_resources(value):
    """Normalize share_k8s_resources from rainbond_get_app_share_info.

    Console versions up to at least v6.10.2 return the app's k8s resources
    as the repr of a Django QuerySet (raw datetime values included), because
    the MCP serializer cannot encode them. Accept either a real list or that
    repr, and keep only the fields an app template needs.
    """
    if isinstance(value, str):
        text = value.strip()
        text = re.sub(r"^<QuerySet\s*", "", text)
        text = re.sub(r">$", "", text)
        text = re.sub(r"datetime\.datetime\([^)]*\)", "None", text)
        try:
            value = ast.literal_eval(text) if text else []
        except (ValueError, SyntaxError) as exc:
            raise RainbondError(f"cannot parse the app's k8s resources: {exc}") from None
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise RainbondError(f"unexpected k8s resources value: {type(value).__name__}")
    return [{k: item.get(k) for k in K8S_RESOURCE_FIELDS if k in item} for item in value]


def select_snapshot_resources(resources, allowlist, *, exact=False):
    selected = []
    for required in allowlist:
        matches = [item for item in resources
                   if item.get("kind") == required["kind"] and item.get("name") == required["name"]]
        if len(matches) != 1:
            raise RainbondError(f"snapshot resource {required['kind']}/{required['name']} must match exactly once")
        content = matches[0].get("content")
        if not isinstance(content, str) or not content.strip():
            raise RainbondError(f"snapshot resource {required['kind']}/{required['name']} has no valid content")
        selected.append(matches[0])
    if exact and len(resources) != len(selected):
        raise RainbondError("frozen snapshot resources do not match snapshot_resource_allowlist")
    return selected


# Only root object metadata is changed. Nonempty ownerReferences are rejected
# rather than silently discarding functional ownership. Finalizers, labels,
# functional annotations, data and nested workload metadata retain their semantics.
SNAPSHOT_GENERATED_METADATA = frozenset({
    "namespace", "uid", "resourceVersion", "generation", "creationTimestamp",
    "deletionTimestamp", "deletionGracePeriodSeconds", "managedFields", "selfLink",
})
LAST_APPLIED_ANNOTATION = "kubectl.kubernetes.io/last-applied-configuration"


def snapshot_yaml():
    """Load the optional safe parser only for explicitly enabled targets."""
    try:
        import yaml
    except ImportError:
        raise RainbondError("portable snapshot resources require the pinned PyYAML dependency") from None

    class SnapshotLoader(yaml.SafeLoader):
        def compose_node(self, parent, index):
            # Aliases can couple metadata and payload objects. Reject ambiguous
            # input rather than risk changing payload while removing metadata.
            if self.check_event(yaml.AliasEvent):
                raise yaml.YAMLError("snapshot resource aliases are not supported")
            return super().compose_node(parent, index)

        def construct_mapping(self, node, deep=False):
            mapping = {}
            for key_node, value_node in node.value:
                key = self.construct_object(key_node, deep=deep)
                if not isinstance(key, str) or key in mapping:
                    raise yaml.YAMLError("snapshot resource keys must be unique strings")
                mapping[key] = self.construct_object(value_node, deep=deep)
            return mapping

    return yaml, SnapshotLoader


def snapshot_resource_document(resource):
    yaml, loader = snapshot_yaml()
    try:
        document = yaml.load(resource["content"], Loader=loader)
    except (yaml.YAMLError, ValueError, TypeError, RecursionError):
        # Parser exceptions include raw source snippets; never expose those.
        raise RainbondError("snapshot resource content is not unambiguous safe YAML") from None
    if not isinstance(document, dict) or not isinstance(document.get("metadata"), dict):
        raise RainbondError("snapshot resource content needs an object with root metadata")
    metadata = document["metadata"]
    if (not isinstance(document.get("apiVersion"), str) or not document["apiVersion"]
            or document.get("kind") != resource.get("kind")
            or metadata.get("name") != resource.get("name")):
        raise RainbondError("snapshot resource content identity does not match its wrapper")
    if document["kind"] == "Secret":
        raise RainbondError("Secret resources cannot use portable snapshot normalization")
    if metadata.get("ownerReferences"):
        raise RainbondError("snapshot resource is not portable: nonempty ownerReferences "
                            "require explicit ownership resolution")
    for field in ("labels", "annotations"):
        values = metadata.get(field, {})
        if (not isinstance(values, dict)
                or any(not isinstance(key, str) or not isinstance(value, str) for key, value in values.items())):
            raise RainbondError(f"snapshot resource metadata {field} must map strings to strings")
    if document["kind"] == "ConfigMap":
        for field in ("data", "binaryData"):
            values = document.get(field, {})
            if (not isinstance(values, dict)
                    or any(not isinstance(key, str) or not isinstance(value, str) for key, value in values.items())):
                raise RainbondError(f"snapshot ConfigMap {field} must map strings to strings")
    return document


def normalize_snapshot_resources(resources, *, verify_only=False):
    """Prepare selected source resources, or strictly check frozen portability.

    Verification never cleans the frozen content: even null generated fields
    mean a snapshot is not portable and must be recreated through staging.
    """
    yaml, _ = snapshot_yaml()
    result = []
    for resource in resources:
        document = snapshot_resource_document(resource)
        metadata = document["metadata"]
        annotations = metadata.get("annotations", {})
        dirty = SNAPSHOT_GENERATED_METADATA.intersection(metadata) or LAST_APPLIED_ANNOTATION in annotations
        if verify_only:
            if dirty:
                raise RainbondError("frozen snapshot resource is not portable; recreate the snapshot through staging")
            result.append(resource)
            continue
        metadata = {key: value for key, value in metadata.items() if key not in SNAPSHOT_GENERATED_METADATA}
        if LAST_APPLIED_ANNOTATION in annotations:
            metadata["annotations"] = {key: value for key, value in annotations.items()
                                       if key != LAST_APPLIED_ANNOTATION}
        document = {**document, "metadata": metadata}
        try:
            content = yaml.safe_dump(document, allow_unicode=True, sort_keys=False)
        except (yaml.YAMLError, ValueError, TypeError, RecursionError):
            raise RainbondError("cannot serialize portable snapshot resource content") from None
        normalized = {**resource, "content": content}
        if snapshot_resource_document(normalized) != document:
            raise RainbondError("portable snapshot resource roundtrip changed its content")
        result.append(normalized)
    return result


def verify_snapshot_resources(client, ctx, version_id, allowlist, expected=None, *, normalize_metadata=False):
    try:
        detail = client.call("rainbond_get_app_version_snapshot_detail", {
            **ctx, "version_id": int(version_id),
        }).get("detail") or {}
        resources = (detail.get("template") or {}).get("k8s_resources")
    except Exception:
        raise RainbondError("cannot verify frozen snapshot resources") from None
    selected = select_snapshot_resources(parse_k8s_resources(resources), allowlist, exact=True)
    if normalize_metadata:
        normalize_snapshot_resources(selected, verify_only=True)
    if expected is not None:
        # The opt-in parser verifies identity and payload semantics, allowing
        # harmless YAML formatting changes by the platform. Legacy targets keep
        # their previous byte-for-byte content comparison.
        content = snapshot_resource_document if normalize_metadata else lambda item: item["content"]
        contents = {(item["kind"], item["name"]): content(item) for item in expected}
        if any(content(item) != contents[(item["kind"], item["name"])] for item in selected):
            raise RainbondError("frozen snapshot resource content differs from the selected app resources")


def snapshot_share_info(client, ctx):
    """Read canonical app resource and component specs through a share draft.

    rainbond_create_app_version_snapshot without share data serializes the
    raw k8s resource rows and fails with "Object of type datetime is not JSON
    serializable" for any app that has k8s resources (every platform plugin
    ships RBAC). Passing the resources explicitly avoids that code path. The
    draft is always given up afterwards.
    """
    record = client.call("rainbond_create_app_share_record", {**ctx, "snapshot_mode": True})
    share_id = (record.get("share_record") or {}).get("record_id")
    if not share_id:
        raise RainbondError(f"snapshot share draft was not created: {record}")
    try:
        info = client.call("rainbond_get_app_share_info", {
            "team_name": ctx["team_name"], "region_name": ctx["region_name"], "share_id": share_id,
        })
        share_info = info.get("share_info") or {}
        if not isinstance(share_info, dict):
            raise RainbondError("snapshot share draft returned no source information")
        return share_info
    finally:
        try:
            client.call("rainbond_giveup_app_share", {"team_name": ctx["team_name"], "share_id": share_id})
        except RainbondError as exc:
            log(f"warning: could not give up share draft {share_id}: {exc}")


def snapshot_k8s_resources(client, ctx):
    return parse_k8s_resources(snapshot_share_info(client, ctx).get("share_k8s_resources") or [])


def build_only_components(target):
    return {role: target["components"][role] for role in target.get("staging_build_only_components", [])}


def verify_build_only_state(client, ctx, target, build_only, *, owners=None, expected_ids=None, closed=False):
    """Read-only guard before writes and after real builds; never start/stop here."""
    if set(build_only.values()) & set((owners or {}).values()):
        raise RainbondError("build-only service IDs overlap ordinary release owners")
    try:
        components = client.call("rainbond_get_app_health_overview", ctx).get("components")
    except Exception:
        raise RainbondError("cannot verify build-only application membership and state") from None
    if not isinstance(components, list) or not components:
        raise RainbondError("build-only application health has no components")
    health = {}
    for item in components:
        service_id = item.get("service_id") if isinstance(item, dict) else None
        if not isinstance(service_id, str) or not service_id.strip() or service_id in health:
            raise RainbondError("build-only application health has ambiguous component identities")
        health[service_id] = item
    if expected_ids is not None and set(health) != expected_ids:
        raise RainbondError("build-only application component membership changed")
    details = {}
    for role, service_id in {**(owners or {}), **build_only}.items():
        detail = read_release_component_detail(client, ctx, service_id)
        expected_flag = role not in build_only
        if (detail.get("service_id") != service_id or detail.get("app_id", ctx["app_id"]) != ctx["app_id"]
                or detail.get("build_upgrade") is not expected_flag):
            raise RainbondError("build-only mode requires verified component identity and boolean build_upgrade policy")
        require_architecture(detail.get("arch"), target.get("arch", "amd64"), f"component {role}")
        details[service_id] = detail
        if role not in build_only:
            continue
        if (detail.get("service_source") not in {"docker_image", "docker_run", "docker_compose"}
                or not isinstance(detail.get("image"), str) or not detail["image"].strip()):
            raise RainbondError("build-only staging supports verified image-source components only")
        item = health.get(service_id, {})
        allowed = {"closed"} if closed else {"closed", "undeploy"}
        if (not isinstance(item.get("status"), str) or item["status"].lower() not in allowed
                or not isinstance(detail.get("status"), str) or detail["status"] != item["status"]):
            raise RainbondError("build-only source runtime status must be explicit, stopped and consistent")
        try:
            pods = client.call("rainbond_get_component_pods", {**ctx, "service_id": service_id})
        except Exception:
            raise RainbondError("cannot verify absence of build-only source Pods") from None
        if (not isinstance(pods, dict) or type(pods.get("total")) is not int
                or pods["total"] != 0 or pods.get("items") != []):
            raise RainbondError("build-only source component has Pods or unverifiable runtime state")
        # Console 2d4 classifies every non-running component. Empty warnings
        # produce literal "unknown", also used when its best-effort query fails.
        # It is an empty classification only after the independent status and
        # successful zero-Pod reads above; it never permits unknown runtime state.
        blocker = item.get("critical_blocker")
        if ("critical_blocker" not in item
                or not (blocker is None or (isinstance(blocker, str) and blocker == "unknown"))):
            raise RainbondError("build-only source has a classified or unverifiable runtime blocker")
    return set(health), details


def build_only_event(client, ctx, service_id, deadline, sleep):
    # is_deploy=True submits the real builder request. The saved False policy
    # makes Console use action=deploy, which does not auto-start the workload.
    result = client.call("rainbond_build_component", {**ctx, "service_id": service_id, "is_deploy": True})
    if not isinstance(result, dict):
        raise RainbondError("build-only component returned no build receipt")
    event_id = result.get("event_id")
    if (not isinstance(event_id, str) or not event_id.strip()
            or type(result.get("app_id")) is not int or result["app_id"] != ctx["app_id"]
            or result.get("service_id") != service_id
            or result.get("built") is not True or result.get("is_deploy") is not True):
        raise RainbondError("build-only component did not return a verified real build event")
    while True:
        result = client.call("rainbond_wait_for_build_completion", {
            **ctx, "service_id": service_id, "event_id": event_id, "timeout": 120,
        })
        if (not isinstance(result, dict) or type(result.get("app_id")) is not int
                or result["app_id"] != ctx["app_id"] or result.get("service_id") != service_id
                or result.get("event_id") != event_id or not isinstance(result.get("status"), str)
                or result["status"].lower() not in {"running", "success", "failure"}):
            raise RainbondError("build-only completion event identity or status could not be verified")
        if result["status"].lower() == "success":
            return
        if result["status"].lower() == "failure":
            raise RainbondError("build-only source build failed; inspect its operation event")
        if time.monotonic() >= deadline:
            raise RainbondError("build-only source build did not finish in time")
        sleep(5)


SNAPSHOT_DELIVERY_FIELDS = frozenset({"service_image", "share_image", "share_type", "service_slug", "share_slug_path"})
SNAPSHOT_SOURCE_POLICY_FIELDS = frozenset({"build_upgrade", "status", "is_deploy"})


def snapshot_component_map(components, expected_ids):
    if not isinstance(components, list) or any(not isinstance(item, dict) for item in components):
        raise RainbondError("build-only snapshot source has no complete component list")
    result = {}
    for item in components:
        service_id = item.get("service_id")
        if (not isinstance(service_id, str) or not service_id.strip() or service_id in result
                or SNAPSHOT_SOURCE_POLICY_FIELDS.intersection(item)):
            raise RainbondError("build-only snapshot contains ambiguous identity or source runtime policy")
        if any(not isinstance(item.get(field), str) or not item[field].strip()
               for field in ("deploy_version", "image", "service_source", "extend_method")):
            raise RainbondError("build-only snapshot component has no valid version, image or workload source")
        result[service_id] = item
    if set(result) != expected_ids:
        raise RainbondError("build-only snapshot components do not cover the complete source application")
    return result


def build_only_source_specs(share_info, expected_ids, build_only, details):
    source = snapshot_component_map(share_info.get("share_service_list"), expected_ids)
    for service_id in build_only.values():
        spec = source[service_id]
        if any(spec.get(field) != details[service_id].get(field)
               for field in ("image", "service_source", "extend_method")):
            raise RainbondError("build-only source snapshot differs from the current component image and workload")
        for field in ("service_env_map_list", "service_connect_info_map_list", "service_volume_map_list", "port_map_list", "probes"):
            if not isinstance(spec.get(field), list):
                raise RainbondError("build-only source snapshot lacks required runtime configuration")
        if not isinstance(spec.get("cmd"), str) or not isinstance(spec.get("extend_method_map"), dict):
            raise RainbondError("build-only source snapshot lacks command or workload configuration")
        attrs = spec.get("component_k8s_attributes")
        if (not isinstance(attrs, list) or not attrs or any(
                not isinstance(attr, dict) or any(not isinstance(attr.get(field), str) or not attr[field].strip()
                                                for field in ("name", "save_type", "attribute_value")) for attr in attrs)):
            raise RainbondError("build-only source snapshot lacks complete Kubernetes attributes")
    return source


def verify_build_only_snapshot(client, ctx, version_id, source):
    try:
        detail = client.call("rainbond_get_app_version_snapshot_detail", {**ctx, "version_id": int(version_id)}).get("detail")
        components = detail["template"]["apps"]
    except Exception:
        raise RainbondError("cannot verify frozen build-only snapshot components") from None
    frozen = snapshot_component_map(components, set(source))
    for service_id, spec in frozen.items():
        image_info = spec.get("service_image")
        delivered = image_info.get("image_url") if isinstance(image_info, dict) else None
        if (not isinstance(delivered, str) or not delivered.strip()
                or spec.get("share_image") != delivered or spec.get("share_type") != "image"
                or spec.get("service_slug") or spec.get("share_slug_path")):
            raise RainbondError("frozen build-only snapshot has no consistent successful image delivery")
        def canonical(item):
            try:
                return json.dumps({key: value for key, value in item.items() if key not in SNAPSHOT_DELIVERY_FIELDS},
                                  sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
            except (ValueError, TypeError):
                raise RainbondError("cannot verify build-only snapshot component semantics") from None
        if canonical(spec) != canonical(source[service_id]):
            raise RainbondError("frozen build-only snapshot component spec differs from its source")


def normalize_components(images):
    """Accept {component: image} or the release plan's component list."""
    if isinstance(images, dict):
        return [{"component": role, "image": image} for role, image in images.items()]
    return [{"component": c["component"], "image": c["image"], "env": c.get("env"),
             "deploy": c.get("deploy", True)} for c in images]


def start_closed_dependencies(client, ctx, owned_service_ids, architecture):
    """Start stopped third-party components in this app without rebuilding them."""
    health = client.call("rainbond_get_app_health_overview", ctx)
    components = health.get("components")
    if not isinstance(components, list):
        raise RainbondError("app health returned no component list before dependency startup")
    closed = []
    for component in components:
        if not isinstance(component, dict) or str(component.get("status") or "").lower() != "closed":
            continue
        service_id = component.get("service_id")
        if not isinstance(service_id, str) or not service_id.strip():
            raise RainbondError("closed app component has no service_id")
        if service_id not in owned_service_ids and service_id not in closed:
            closed.append(service_id)
    if not closed:
        return []
    if architecture == "arm64":
        for service_id in closed:
            detail = client.call("rainbond_get_component_detail", {**ctx, "service_id": service_id})
            require_architecture(detail.get("arch"), architecture, f"dependency {service_id}")
    log(f"starting {len(closed)} closed dependency components in app {ctx['app_id']}")
    result = client.call("rainbond_operate_app", {**ctx, "action": "start", "service_ids": closed})
    events = result.get("event_ids")
    if (not isinstance(events, list) or len(events) != len(closed)
            or any(not isinstance(event, dict) or event.get("service_id") not in closed
                   or not isinstance(event.get("event_id"), str) or not event["event_id"].strip()
                   for event in events)
            or {event["service_id"] for event in events} != set(closed)):
        # The write may have applied: stop for caller read-back, never replay it.
        raise RainbondError("dependency start returned missing or unexpected event_ids; inspect app state before retrying")
    return [(f"dependency:{event['service_id']}", event["service_id"], event["event_id"]) for event in events]


def staging_recreate_components(target, switch):
    selected = {}
    for role in target.get("staging_recreate_components", []):
        if (sum(owner == role for owner, _, _ in switch) != 1
                or role in target.get("staging_build_only_components", [])):
            raise RainbondError("staging recreate requires a direct image deployment owned by this release")
        selected[role] = target["components"][role]
    return selected


def read_recreate_state(client, ctx, selected, architecture, *, stopped=False):
    """Verify scoped membership and independent runtime evidence without payload logs."""
    try:
        health = client.call("rainbond_get_app_health_overview", ctx)
        components = health.get("components")
    except Exception:
        raise RainbondError("cannot verify staging recreate application membership") from None
    if not isinstance(components, list):
        raise RainbondError("staging recreate application has no component list")
    known = {"running", "upgrade", "starting", "building", "waiting", "abnormal",
             "some_abnormal", "closed", "undeploy", "stopping"}
    closed = True
    for role, service_id in selected.items():
        matches = [item for item in components if isinstance(item, dict) and item.get("service_id") == service_id]
        if len(matches) != 1:
            raise RainbondError("staging recreate component membership is missing or ambiguous")
        detail = read_release_component_detail(client, ctx, service_id)
        if (detail.get("service_id") != service_id or detail.get("app_id", ctx["app_id"]) != ctx["app_id"]
                or detail.get("build_upgrade") is not True):
            raise RainbondError("staging recreate requires verified component identity and build_upgrade=true")
        require_architecture(detail.get("arch"), architecture, f"recreate component {role}")
        status, independent = matches[0].get("status"), detail.get("status")
        if (not isinstance(status, str) or status.lower() not in known
                or not isinstance(independent, str) or independent.lower() not in known):
            raise RainbondError("staging recreate component runtime state is unknown")
        if not stopped:
            if status.lower() != independent.lower():
                raise RainbondError("staging recreate component runtime states disagree before stop")
            continue
        try:
            pods = client.call("rainbond_get_component_pods", {**ctx, "service_id": service_id})
        except Exception:
            raise RainbondError("cannot verify staging recreate component Pods") from None
        if (not isinstance(pods, dict) or type(pods.get("total")) is not int or pods["total"] < 0
                or not isinstance(pods.get("items"), list)
                or (pods["total"] == 0) != (pods["items"] == [])):
            raise RainbondError("staging recreate component Pod state is unverifiable")
        closed = closed and status.lower() == independent.lower() == "closed" and pods["total"] == 0
    return closed


def stop_recreate_components(client, ctx, selected, architecture, deadline, sleep):
    if not selected:
        return
    read_recreate_state(client, ctx, selected, architecture)
    if time.monotonic() >= deadline:
        raise RainbondError("staging recreate ran out of time before stop")
    log(f"stopping {len(selected)} explicitly selected staging components in app {ctx['app_id']}")
    try:
        result = client.call("rainbond_operate_app", {**ctx, "action": "stop", "service_ids": list(selected.values())})
    except Exception:
        # A failed write may have applied. Never retry it or expose its payload.
        raise RainbondError("staging recreate stop failed; inspect app state before retrying") from None
    events = result.get("event_ids") if isinstance(result, dict) else None
    if (not isinstance(events, list) or len(events) != len(selected)
            or any(not isinstance(event, dict) or event.get("service_id") not in selected.values()
                   or not isinstance(event.get("event_id"), str) or not event["event_id"].strip() for event in events)
            or {event["service_id"] for event in events} != set(selected.values())):
        raise RainbondError("staging recreate stop returned unverified event_ids; inspect app state before retrying")
    while time.monotonic() < deadline:
        closed = read_recreate_state(client, ctx, selected, architecture, stopped=True)
        remaining = deadline - time.monotonic()
        if closed and remaining > 0:
            return
        if remaining <= 0:
            break
        sleep(min(10, remaining))
    raise RainbondError("staging recreate components did not become CLOSED with zero Pods in time")


def deploy_staging(client, plugin, version, images, timeout=900, sleep=time.sleep):
    target = load_target(plugin)
    normalize_metadata = target.get("snapshot_resource_normalize_metadata", False)
    if normalize_metadata:
        snapshot_yaml()  # Fail before deployment writes if the optional parser is unavailable.
    ctx = staging_context(target)
    components = target["components"]
    deadline = time.monotonic() + timeout
    plan = normalize_components(images)

    switch = []        # (role, service_id, image)
    redeploy = []      # roles whose image is unchanged but whose env changed
    env_updates = []
    for item in plan:
        # Build-only runtime images have already passed the workflow's image
        # gate. Their consumer configuration is part of the app template.
        if item.get("deploy") is False:
            continue
        env = item.get("env")
        owner = env["component"] if env else item["component"]
        service_id = components.get(owner)
        if not service_id:
            raise RainbondError(f"staging target for {plugin} has no '{owner}' component")
        if env:
            env_updates.append((owner, service_id, env["name"], item["image"], item["component"]))
            redeploy.append(owner)
        else:
            switch.append((item["component"], service_id, item["image"]))
    switched = {role for role, _, _ in switch}
    redeploy = [role for role in dict.fromkeys(redeploy) if role not in switched]

    owners = {role: service_id for role, service_id, _ in switch}
    owners.update({role: components[role] for role in redeploy})
    recreate = staging_recreate_components(target, switch)
    http_owners = staging_http_components(target, switch)
    details = verify_component_architectures(client, ctx, target)
    verify_component_image_sources(client, ctx, owners, details)
    build_only = build_only_components(target)
    source_ids = None
    if build_only:
        source_ids, _ = verify_build_only_state(client, ctx, target, build_only, owners=owners)
    from alarm_sso_release import (AlarmSSOError, prepare_source, read_source_status,
                                   validate_plan as validate_alarm_plan, validate_target as validate_alarm_target)
    try:
        alarm_role = validate_alarm_target(plugin, target)
        if alarm_role is not None:
            validate_alarm_plan(target, alarm_role, switch, env_updates)
            backend = components[alarm_role]
            require_architecture(details.get(backend, {}).get("arch"), target.get("arch", "amd64"), "Alarm SSO backend")
            read_source_status(client, plugin, target, error_type=RainbondError)
    except AlarmSSOError as exc:
        raise RainbondError(str(exc), status_code=exc.status_code) from None
    http_ports = ensure_staging_http_ports(client, ctx, target, http_owners, details)
    # Exclude physical IDs, including any alternative role names for them.
    owned_service_ids = set(owners.values()) | set(build_only.values())
    stop_recreate_components(client, ctx, recreate, target.get("arch", "amd64"), deadline, sleep)
    try:
        prepare_source(client, plugin, target, switch, env_updates, error_type=RainbondError)
    except AlarmSSOError as exc:
        raise RainbondError(str(exc), status_code=exc.status_code) from None
    events = start_closed_dependencies(client, ctx, owned_service_ids, target.get("arch", "amd64"))
    for owner, service_id, name, image, component in env_updates:
        log(f"[{owner}] setting {name}={image} ({component} image)")
        client.call("rainbond_manage_component_envs", {
            **ctx, "service_id": service_id, "operation": "upsert",
            "attr_name": name, "name": name, "attr_value": image,
        })
    for role, service_id, image in switch:
        log(f"[{role}] switching {service_id} to {image}")
        client.call("rainbond_change_component_image", {**ctx, "service_id": service_id, "image": image})
        result = client.call("rainbond_build_component", {**ctx, "service_id": service_id, "is_deploy": True})
        event_id = result.get("event_id")
        if not event_id:
            raise RainbondError(f"[{role}] deploy returned no event_id: {result}")
        events.append((role, service_id, event_id))
    for role in redeploy:
        service_id = components[role]
        log(f"[{role}] redeploying {service_id} for its new environment")
        result = client.call("rainbond_build_component", {**ctx, "service_id": service_id, "is_deploy": True})
        event_id = result.get("event_id")
        if not event_id:
            raise RainbondError(f"[{role}] deploy returned no event_id: {result}")
        events.append((role, service_id, event_id))

    for role, service_id, event_id in events:
        log(f"[{role}] waiting for deployment event {event_id}")
        wait_for_event(client, ctx, service_id, event_id, deadline, sleep=sleep)

    if build_only:
        for role, service_id in build_only.items():
            verify_build_only_state(client, ctx, target, build_only, owners=owners, expected_ids=source_ids)
            log(f"[{role}] building source component without auto-upgrade; consumer readiness requires market validation")
            build_only_event(client, ctx, service_id, deadline, sleep)
        _, source_details = verify_build_only_state(client, ctx, target, build_only, owners=owners,
                                                   expected_ids=source_ids, closed=True)
        for role in build_only:
            log(f"[{role}] real source build succeeded; source remains CLOSED with zero Pods")

    platform_plugin = target.get("platform_plugin_id") or plugin
    log(f"waiting for platform plugin {platform_plugin} to report RUNNING")
    plugin_state = wait_for_plugin(client, ctx["region_name"], platform_plugin, deadline, sleep=sleep)
    log(f"plugin status: {plugin_state.get('status')}")

    wait_for_components(client, ctx, {role: service_id for role, service_id, _ in events}, deadline, sleep=sleep)

    source_specs = None
    source_info = None
    if build_only:
        _, source_details = verify_build_only_state(client, ctx, target, build_only, owners=owners,
                                                   expected_ids=source_ids, closed=True)
        source_info = snapshot_share_info(client, ctx)
        source_specs = build_only_source_specs(source_info, source_ids, build_only, source_details)
    existing = find_snapshot(client, ctx, version, target.get("arch", "amd64"))
    allowlist = target.get("snapshot_resource_allowlist")
    if existing:
        verify_snapshot_http_ports(client, ctx, existing, target, http_ports)
        if allowlist:
            resources = (parse_k8s_resources(source_info.get("share_k8s_resources") or []) if build_only
                         else snapshot_k8s_resources(client, ctx))
            selected = select_snapshot_resources(resources, allowlist)
            if normalize_metadata:
                selected = normalize_snapshot_resources(selected)
            verify_snapshot_resources(client, ctx, existing, allowlist, selected, normalize_metadata=normalize_metadata)
        if build_only:
            verify_build_only_snapshot(client, ctx, existing, source_specs)
            verify_build_only_state(client, ctx, target, build_only, owners=owners, expected_ids=source_ids, closed=True)
        # Re-run of the same tag: images are versioned, so the snapshot taken
        # the first time already describes this release.
        log(f"snapshot {version} already exists (id {existing}); reusing it")
        return existing

    description = f"{plugin} {version}: images {', '.join(item['image'] for item in plan)}"
    # Older consoles store snapshot notes in a 255-character column. The
    # frozen template already retains every component and downstream image.
    if len(description) > 255:
        description = f"{plugin} {version}"
    arguments = {
        **ctx,
        "version": version,
        "version_alias": f"{plugin} {version}",
        "app_version_info": description,
    }
    k8s_resources = (parse_k8s_resources(source_info.get("share_k8s_resources") or []) if build_only
                     else snapshot_k8s_resources(client, ctx))
    if allowlist:
        k8s_resources = select_snapshot_resources(k8s_resources, allowlist)
        if normalize_metadata:
            k8s_resources = normalize_snapshot_resources(k8s_resources)
    if k8s_resources:
        log(f"snapshot includes {len(k8s_resources)} k8s resources: "
            + ", ".join(f"{r.get('kind')}/{r.get('name')}" for r in k8s_resources))
        arguments["share_k8s_resources"] = k8s_resources
    snapshot = client.call("rainbond_create_app_version_snapshot", arguments).get("snapshot") or {}
    version_id = snapshot.get("version_id")
    if not version_id:
        raise RainbondError(f"snapshot was not created: {snapshot}")
    verify_snapshot_architecture(client, ctx, snapshot, target.get("arch", "amd64"))
    verify_snapshot_http_ports(client, ctx, version_id, target, http_ports)
    if allowlist:
        verify_snapshot_resources(client, ctx, version_id, allowlist, k8s_resources, normalize_metadata=normalize_metadata)
    if build_only:
        verify_build_only_snapshot(client, ctx, version_id, source_specs)
        verify_build_only_state(client, ctx, target, build_only, owners=owners, expected_ids=source_ids, closed=True)
    if snapshot.get("created") is False:
        log("warning: template is unchanged since the previous snapshot; reusing it")
    return version_id


def find_snapshot_item(client, ctx, version=None, version_id=None):
    items = client.call("rainbond_list_app_version_snapshots", ctx).get("items") or []
    for item in items:
        if version_id and str(item.get("version_id")) == str(version_id):
            return item
        if not version_id and item.get("version") == version:
            return item
    return None


def resolve_market_name(client, market):
    """The share flow addresses a market by name; targets store its numeric id."""
    if market.get("market_name"):
        return market["market_name"]
    enterprises = client.call("rainbond_query_enterprises", {}).get("items") or []
    for enterprise in enterprises:
        markets = client.call("rainbond_query_cloud_markets", {
            "enterprise_id": enterprise.get("enterprise_id"),
        }).get("items") or []
        for item in markets:
            if str(item.get("ID")) == str(market["market_id"]):
                return item.get("name")
    raise RainbondError(f"market {market['market_id']} is not configured on staging")


def parse_version(value):
    """'3.2' -> (3, 2, 0); None for versions that are not plain numbers."""
    parts = str(value or "").split("-")[0].split(".")
    if not parts or not all(p.isdigit() for p in parts):
        return None
    nums = [int(p) for p in parts]
    return tuple(nums + [0] * (3 - len(nums)))


def market_versions(client, market, market_name):
    """Versions of the plugin's app already in the market."""
    for enterprise in client.call("rainbond_query_enterprises", {}).get("items") or []:
        result = client.call("rainbond_query_app_model_versions", {
            "enterprise_id": enterprise.get("enterprise_id"),
            "source": "cloud",
            "market_name": market_name,
            "app_model_id": market["store_app_id"],
            "query_all": True,
        })
        verify_market_architecture(client, enterprise["enterprise_id"], market, market_name, result)
        return [item.get("version") for item in result.get("items") or [] if item.get("version")]
    raise RainbondError("staging has no enterprise to query the market with")


def verify_market_architecture(client, enterprise_id, market, market_name, versions):
    architecture = market.get("arch", "amd64")
    model = versions.get("app_model") or {}
    model_versions = model.get("versions") or model.get("versions_info") or []
    claims = [item.get("arch") for item in [model, *model_versions, *(versions.get("items") or [])]
              if item.get("arch")]
    if not claims and architecture == "arm64":
        # Older versions DTOs flatten items down to version strings. Prefer
        # app_model.versions above: legacy ARM SKUs may not be plugin-classified
        # yet and therefore absent from the plugin-filtered cloud catalog.
        page = 1
        while True:
            result = client.call("rainbond_query_cloud_app_models", {
                "enterprise_id": enterprise_id, "market_name": market_name,
                "query": market["app_name"], "query_all": True, "is_plugin": True,
                "page": page, "page_size": 100,
            })
            items = result.get("items") or []
            match = next((item for item in items if market["store_app_id"] in
                          {item.get("app_id"), item.get("app_key"), item.get("appKeyID")}), None)
            if match:
                children = match.get("versions") or match.get("versions_info") or []
                claims = [item.get("arch") for item in [match, *children] if item.get("arch")]
                break
            total = result.get("total") or len(items)
            if not items or page * 100 >= total:
                break
            page += 1
        if not claims:
            raise RainbondError("cannot verify market app architecture from cloud catalog")
    for claim in claims:
        require_architecture(claim, architecture, "market app")


def check_version(client, plugin, version):
    """Refuse a version that is not newer than every version in the market.

    Users only see an upgrade when the new version is higher, so the release
    version must continue from the market (e.g. 3.2 -> 3.2.1), not from an
    image tag or a missing git tag.
    """
    target = load_target(plugin)
    market = target.get("market") or {}
    if not market.get("store_app_id"):
        raise RainbondError(f"staging target for {plugin} has no market.store_app_id")
    market_name = resolve_market_name(client, market)
    existing = [v for v in market_versions(client, market, market_name) if parse_version(v)]
    if not existing:
        return None
    latest = max(existing, key=parse_version)
    wanted = parse_version(version)
    if wanted is None or wanted <= parse_version(latest):
        raise RainbondError(
            f"{plugin} {version} is not newer than market version {latest}; "
            f"release a version above {latest} (for example {latest}.1 or the next minor)"
        )
    return latest


def wait_for_share_events(client, ctx, share_id, deadline, sleep=time.sleep):
    """Run every share sync event (image push to the market) and wait for all."""
    base = {"team_name": ctx["team_name"], "region_name": ctx["region_name"], "share_id": share_id}
    events = client.call("rainbond_list_app_share_events", {
        "team_name": ctx["team_name"], "share_id": share_id,
    }).get("event_list") or []
    pending = []
    for event in events:
        event_id = event.get("ID") or event.get("id")
        event_type = event.get("type") or "service"
        name = event.get("service_name") or event.get("plugin_name") or event_id
        if event.get("event_status") == TERMINAL_OK:
            continue
        log(f"[share] syncing {event_type} {name}")
        client.call("rainbond_start_app_share_event", {**base, "event_id": event_id, "event_type": event_type})
        pending.append((event_id, event_type, name))
    while pending:
        still = []
        for event_id, event_type, name in pending:
            event = client.call("rainbond_get_app_share_event", {
                **base, "event_id": event_id, "event_type": event_type,
            }).get("event") or {}
            status = event.get("event_status")
            if status == TERMINAL_OK:
                log(f"[share] {event_type} {name} synced")
            elif status == TERMINAL_FAIL:
                raise RainbondError(f"share sync of {event_type} {name} failed: {event}")
            else:
                still.append((event_id, event_type, name))
        pending = still
        if pending:
            if time.monotonic() > deadline:
                raise RainbondError(f"share sync did not finish in time: {[n for _, _, n in pending]}")
            sleep(10)


def platform_plugin_config(client, plugin, target, ctx):
    """Use configured views when provided and bind the actual frontend name."""
    plugin_id = target.get("platform_plugin_id") or plugin
    items = client.call("rainbond_list_platform_plugins", {"region_name": ctx["region_name"]}).get("items") or []
    installed = next((item for item in items if item.get("plugin_id") == plugin_id
                      and item.get("installed") and item.get("app_id") == ctx["app_id"]), None)
    if not installed:
        raise RainbondError(f"cannot resolve installed platform plugin {plugin_id} for app {ctx['app_id']}")
    views = target["plugin_views"] if "plugin_views" in target else installed.get("plugin_views")
    frontend_id = target["components"].get("frontend")
    if views is None and "plugin_views" not in target:
        if frontend_id:
            raise RainbondError(f"cannot resolve injection positions for platform plugin {plugin_id}")
        views = []
    if not isinstance(views, list) or any(not isinstance(v, str) or v not in {"Platform", "Team", "Application", "Component"}
                                          for v in views):
        raise RainbondError(f"invalid injection positions for platform plugin {plugin_id}")
    name = target["market"]["app_name"]
    frontend_name = ""
    if frontend_id:
        frontend_name = client.call("rainbond_get_component_detail", {
            **ctx, "service_id": frontend_id,
        }).get("service_cname") or ""
        if not frontend_name:
            raise RainbondError(f"cannot resolve frontend component name for {plugin_id}")
    plugin_type = installed.get("plugin_type")
    if plugin_type not in {"JSInject", "Iframe"}:
        raise RainbondError(f"cannot resolve plugin type for {plugin_id}")
    if views and not frontend_name:
        raise RainbondError(f"platform plugin {plugin_id} has views but no frontend component")
    return {
        "is_platform_plugin": True,
        "plugin_id": plugin_id,
        "plugin_name": installed.get("plugin_name") if installed.get("plugin_name") not in (None, "", plugin_id) else name,
        "plugin_type": plugin_type,
        "frontend_component": frontend_name,
        "entry_path": (installed.get("entry_path") or "/static/main.js") if frontend_id else "",
        "inject_position": list(views),
        "menu_title": (installed.get("menu_title") or (name if views else "")) if frontend_id else "",
        "route_path": (installed.get("route_path") or (f"/plugins/{plugin_id}" if views else "")) if frontend_id else "",
    }


class NoMarketRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward a configured market's credentials to another location.
        return None


def read_market_platform_catalog(client, market, market_name):
    """Read the original platform directory, bypassing Console's SKU projection.

    Keep the market's own credential in memory and suppress all remote error
    details: HTTP errors may otherwise include its URL, headers or body.
    """
    try:
        configured = None
        for enterprise in client.call("rainbond_query_enterprises", {}).get("items") or []:
            markets = client.call("rainbond_query_cloud_markets", {
                "enterprise_id": enterprise["enterprise_id"], "extend": False,
            }).get("items") or []
            configured = next((item for item in markets
                               if str(item.get("ID")) == str(market["market_id"])
                               and item.get("name") == market_name), None)
            if configured:
                break
        if not configured:
            raise ValueError
        url = configured["url"]
        parsed = urllib.parse.urlsplit(url)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.port == 0
                or parsed.username is not None or parsed.password is not None
                or "?" in url or "#" in url or "\\" in url
                or any(ord(char) <= 32 or ord(char) == 127 for char in url)):
            raise ValueError
        domain = configured["domain"]
        if not isinstance(domain, str) or not domain:
            raise ValueError
        headers = {"Accept": "application/json", "Cache-Control": "no-cache"}
        access_key = configured.get("access_key")
        if access_key:
            if not isinstance(access_key, str) or "\r" in access_key or "\n" in access_key:
                raise ValueError
            headers["Authorization"] = access_key
        query = urllib.parse.urlencode({"marketDomain": domain, "page": 1, "pageSize": -1})
        request = urllib.request.Request(
            url.rstrip("/") + "/app-server/openapi/apps/platform-plugins?" + query, headers=headers)
        opener = urllib.request.build_opener(NoMarketRedirect())
        with opener.open(request, timeout=15) as response:
            if response.status != 200:
                raise ValueError
            limit = 2 * 1024 * 1024
            body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError
        result = json.loads(body.decode("utf-8"))
        if (not isinstance(result, dict) or not isinstance(result.get("plugins"), list)
                or any(not isinstance(item, dict) for item in result["plugins"])):
            raise ValueError
        return result["plugins"]
    except Exception:
        raise RainbondError("cannot verify fresh market platform plugin catalog") from None


def verify_market_plugin(client, ctx, plugin_id, version, deadline, sleep=time.sleep, store_app_id=None,
                         market=None, market_name=None):
    """A completed share is insufficient: require the platform market catalog."""
    deadline = min(deadline, time.monotonic() + 180)
    while True:
        items = client.call("rainbond_list_platform_plugins", {"region_name": ctx["region_name"]}).get("items") or []
        if any(item.get("plugin_id") == plugin_id and item.get("catalog_available") is not False
               and item.get("latest_version") == version
               and (store_app_id is None or item.get("app_key") == store_app_id) for item in items):
            log(f"platform plugin {plugin_id} {version} is discoverable in the market catalog")
            return
        architecture = (market or {}).get("arch", "amd64")
        # Console locks latest_version to installed_version when the installed
        # app came from another source. Only that explicit projection may use
        # the original market directory; an installed-only row is insufficient.
        projected = (market and market_name and store_app_id
                     and market.get("store_app_id") == store_app_id
                     and architecture in {"amd64", "arm64"}
                     and ctx.get("app_id") and ctx.get("team_name")
                     and any(item.get("plugin_id") == plugin_id and item.get("catalog_available") is not False
                             and item.get("app_key") == store_app_id and item.get("installed") is True
                             and "installed_arch" in item and item["installed_arch"] is None
                             and item.get("selected_arch") == architecture
                             and item.get("app_id") == ctx["app_id"] and item.get("team_name") == ctx["team_name"]
                             and item.get("latest_version") == item.get("installed_version")
                             and parse_version(item.get("installed_version")) is not None
                             and parse_version(version) is not None
                             and parse_version(item["installed_version"]) < parse_version(version) for item in items))
        if projected:
            fresh = read_market_platform_catalog(client, market, market_name)
            # is_plugin on an ordinary cloud version is not platform metadata.
            # The original platform endpoint validates the newest RAM template;
            # querying it directly also avoids pairing a new version with a
            # cached Console row from an older valid platform template.
            if any(item.get("appKeyID") == store_app_id and item.get("plugin_id") == plugin_id
                   and item.get("latest_version") == version and item.get("arch") == architecture for item in fresh):
                log(f"platform plugin {plugin_id} {version} is discoverable in the fresh market catalog")
                return
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RainbondError(f"published {plugin_id} {version} is not discoverable in the platform plugin catalog")
        sleep(min(10, remaining))


def cleanup_validation_error(phase, exc, default_code):
    from cleanup_export_guard import CleanupExportValidationError
    code = exc.code if isinstance(exc, CleanupExportValidationError) else default_code
    status = safe_http_status(getattr(exc, "status_code", None))
    classification = f" (HTTP {status})" if status else ""
    return RainbondError(f"cleanup {phase} UNVERIFIED [{code}]{classification}; complete is blocked", status_code=status)


def cleanup_source_snapshot(client, target, ctx, snapshot, version):
    """Read the frozen runtime baseline without treating it as export evidence."""
    try:
        from cleanup_export_guard import require
        response = client.call("rainbond_get_app_version_snapshot_detail", {
            **ctx, "version_id": int(snapshot["version_id"]),
        })
        require(isinstance(response, dict) and str(response.get("app_id")) == str(target["app_id"]), "baseline_identity")
        detail = response.get("detail")
        require(isinstance(detail, dict) and str(detail.get("version_id")) == str(snapshot["version_id"])
                and detail.get("version") == version and snapshot.get("version") == version, "baseline_identity")
        source = detail.get("template")
        require(isinstance(source, dict) and source.get("group_version") == version
                and source.get("group_key") == snapshot.get("app_model_id"), "baseline_identity")
        return source
    except Exception as exc:
        raise cleanup_validation_error("frozen runtime baseline", exc, "baseline_identity") from None


def verify_cleanup_prepared_export(client, target, version, share_id, source, config,
                                   submit_result=None, recover_unknown=False, require_submit=False):
    """Prefer private receipts; only a wholly old server may use local versions."""
    try:
        from cleanup_export_guard import verify_prepared_result, verify_prepared_receipt, require
        yaml, loader = snapshot_yaml()

        def load_yaml(raw):
            return yaml.load(raw, Loader=loader)

        has_receipt = False
        if not recover_unknown and (require_submit or submit_result is not None):
            require(isinstance(submit_result, dict) and submit_result.get("submitted") is True, "readback_identity")
            has_receipt = verify_prepared_receipt(submit_result, target, version, share_id, source, config, load_yaml)
        if not has_receipt and (recover_unknown or submit_result is not None):
            readback = client.call("rainbond_get_app_share_record", {
                "team_name": target["team_name"], "region_name": target["region_name"],
                "app_id": target["app_id"], "record_id": share_id,
            })
            has_receipt = verify_prepared_receipt(readback, target, version, share_id, source, config, load_yaml)
            # An unknown write needs the new record-bound payload, never legacy
            # metadata or a replayed submit. Errors/refusals above never fallback.
            require(has_receipt or not recover_unknown, "receipt_unavailable")
        if not has_receipt:
            result = client.call("rainbond_query_app_model_versions", {
                "enterprise_id": target["enterprise_id"], "source": "local",
                "app_model_id": target["market"]["store_app_id"], "page": 1, "page_size": 100,
            })
            verify_prepared_result(result, target, version, share_id, source, config, load_yaml)
    except Exception as exc:
        # Fixed codes only: never log template/env/args/registry/error excerpts.
        raise cleanup_validation_error("prepared export", exc, "readback_read") from None
    log("cleanup prepared export verified for the current share record")


def alarm_source_snapshot(client, target, ctx, snapshot, version):
    """Read the immutable restore baseline; it is not a portable delivery template."""
    from alarm_sso_release import AlarmSSOError
    try:
        result = client.call("rainbond_get_app_version_snapshot_detail", {
            **ctx, "version_id": int(snapshot["version_id"]),
        })
        if not isinstance(result, dict) or str(result.get("app_id")) != str(target["app_id"]):
            raise AlarmSSOError("source_snapshot")
        detail = result.get("detail")
        if (not isinstance(detail, dict) or str(detail.get("version_id")) != str(snapshot["version_id"])
                or detail.get("version") != version or snapshot.get("version") != version):
            raise AlarmSSOError("source_snapshot")
        source = detail.get("template")
        if (not isinstance(source, dict) or source.get("group_version") != version
                or source.get("group_key") != snapshot.get("app_model_id")):
            raise AlarmSSOError("source_snapshot")
        return source
    except Exception:
        raise RainbondError("alarm SSO UNVERIFIED [source_snapshot]; publication is blocked") from None


def verify_alarm_prepared_export(client, target, version, share_id, source, config,
                                 submit_result=None, recover_unknown=False, require_submit=False, source_identity=None):
    """Require the actual pending receipt; unknown writes use one owner GET, never replay."""
    from alarm_sso_export_guard import verify_prepared_receipt
    from alarm_sso_release import AlarmSSOError
    try:
        yaml, loader = snapshot_yaml()

        def load_yaml(raw):
            return yaml.load(raw, Loader=loader)

        result = submit_result
        if require_submit and (not isinstance(result, dict) or result.get("submitted") is not True):
            raise AlarmSSOError("export_identity")
        receipt_fields = {"prepared_export_supported", "prepared_export_available", "prepared_export_status",
                          "prepared_export_reason", "prepared_export_version"}
        if recover_unknown or not isinstance(result, dict) or not receipt_fields.intersection(result):
            result = client.call("rainbond_get_app_share_record", {
                "team_name": target["team_name"], "region_name": target["region_name"],
                "app_id": target["app_id"], "record_id": share_id,
            })
        verify_prepared_receipt(result, target, version, share_id, source, config, load_yaml, source_identity)
    except Exception as exc:
        code = exc.code if isinstance(exc, AlarmSSOError) else "export_read"
        raise RainbondError("alarm SSO UNVERIFIED [{}]; publication is blocked".format(code),
                            status_code=getattr(exc, "status_code", None)) from None
    log("alarm SSO prepared export verified for the current share record")


def publish(client, plugin, version, version_id=None, timeout=3600, sleep=time.sleep, repair_metadata=False):
    """Publish a staging snapshot through the console's normal publish flow.

    This is the same flow as 发布到应用市场 in the console UI (share record ->
    share info -> sync events -> complete), so the market version is created
    with the platform plugin identity, views and frontend binding in the
    template. is_plugin alone only selects the ordinary plugin category.
    """
    target = load_target(plugin)
    normalize_metadata = target.get("snapshot_resource_normalize_metadata", False)
    cleanup_validation = target.get("require_cleanup_export_validation", False)
    alarm_validation = "alarm_host_sso" in target
    alarm_identity = None
    if normalize_metadata or cleanup_validation or alarm_validation:
        snapshot_yaml()
    if alarm_validation:
        from alarm_sso_release import AlarmSSOError, read_source_status
        try:
            alarm_identity = read_source_status(client, plugin, target, error_type=RainbondError, require_prepared=True)
        except AlarmSSOError as exc:
            raise RainbondError(str(exc), status_code=exc.status_code) from None
    ctx = staging_context(target)
    deadline = time.monotonic() + timeout
    snapshot = find_snapshot_item(client, ctx, version=version, version_id=version_id)
    if not snapshot:
        raise RainbondError(
            f"no staging snapshot named {version}; run the release for this tag first "
            "so it is deployed and verified on staging"
        )
    verify_snapshot_architecture(client, ctx, snapshot, target.get("arch", "amd64"))
    verify_snapshot_http_ports(client, ctx, snapshot["version_id"], target)
    if target.get("snapshot_resource_allowlist"):
        verify_snapshot_resources(client, ctx, snapshot["version_id"], target["snapshot_resource_allowlist"],
                                  normalize_metadata=normalize_metadata)
    build_only = build_only_components(target)
    if build_only:
        source_ids, details = verify_build_only_state(client, ctx, target, build_only, closed=True)
        source = build_only_source_specs(snapshot_share_info(client, ctx), source_ids, build_only, details)
        verify_build_only_snapshot(client, ctx, snapshot["version_id"], source)
        verify_build_only_state(client, ctx, target, build_only, expected_ids=source_ids, closed=True)
    market = target.get("market") or {}
    missing = [k for k in ("market_id", "store_app_id", "app_name") if not market.get(k)]
    if missing:
        raise RainbondError(f"staging target for {plugin} has no market.{', market.'.join(missing)}")
    market_name = resolve_market_name(client, market)
    if repair_metadata:
        versions = [v for v in market_versions(client, market, market_name) if parse_version(v)]
        latest = max(versions, key=parse_version) if versions else None
        if latest != version or snapshot.get("version") != version:
            raise RainbondError("metadata repair requires the latest market version and its matching staging snapshot")
    else:
        check_version(client, plugin, version)
    platform_config = platform_plugin_config(client, plugin, target, ctx)
    source = cleanup_source_snapshot(client, target, ctx, snapshot, version) if cleanup_validation else None
    if alarm_validation:
        source = alarm_source_snapshot(client, target, ctx, snapshot, version)
    scope_target = {"store_id": market_name}
    description = snapshot.get("app_version_info") or f"{plugin} {version}"
    # ShareRecord.share_app_version_info is limited to 255 characters, whereas
    # snapshot notes can contain the full image list for a multi-component app.
    if len(description) > 255:
        description = f"{market['app_name']} {version}"

    record = client.call("rainbond_create_app_share_record", {
        **ctx,
        "scope": "goodrain",
        "target": scope_target,
        "snapshot_app_id": snapshot.get("app_model_id"),
        "snapshot_version": snapshot.get("version"),
    })
    share_id = (record.get("share_record") or {}).get("record_id")
    if not share_id:
        raise RainbondError(f"share record was not created: {record}")
    log(f"publishing snapshot {snapshot.get('version')} (id {snapshot.get('version_id')}) "
        f"to market {market_name} as {market['app_name']} {version}, share record {share_id}")
    completed = False
    try:
        submit_arguments = {
            "team_name": ctx["team_name"],
            "region_name": ctx["region_name"],
            "share_id": share_id,
            "is_plugin": True,
            "app_version_info": {
                "app_model_id": market["store_app_id"],
                "version": version,
                "version_alias": f"{plugin} {version}",
                "describe": description,
                "scope": "goodrain",
                "scope_target": scope_target,
                "market_id": market_name,
                "template_type": "RAM",
                "is_plugin": True,
                **platform_config,
            },
        }
        try:
            submitted = client.call("rainbond_submit_app_share_info", submit_arguments)
        except Exception as exc:
            if not cleanup_validation and not alarm_validation:
                raise
            status = safe_http_status(getattr(exc, "status_code", None))
            unknown = (isinstance(exc, RainbondError)
                       and ((status is not None and status >= 500)
                            or (status is None and exc.retryable is True)))
            if not unknown:
                # Explicit 4xx (including retryable-marked 408/429) and
                # unclassified failures are refusals, never recovery signals.
                if alarm_validation:
                    raise RainbondError("alarm SSO UNVERIFIED [submit_rejected]; publication is blocked",
                                        status_code=status) from None
                raise cleanup_validation_error("share submit", exc, "submit_rejected") from None
            # Do not repeat the unknown write. Only current persisted evidence
            # from the owner's GET can recover it, with the same strong guard.
            if alarm_validation:
                verify_alarm_prepared_export(client, target, version, share_id, source, platform_config,
                                             recover_unknown=True, source_identity=alarm_identity)
            else:
                verify_cleanup_prepared_export(client, target, version, share_id, source, platform_config,
                                               recover_unknown=True)
        else:
            if cleanup_validation:
                verify_cleanup_prepared_export(client, target, version, share_id, source, platform_config,
                                               submit_result=submitted, require_submit=True)
            if alarm_validation:
                verify_alarm_prepared_export(client, target, version, share_id, source, platform_config,
                                             submit_result=submitted, require_submit=True, source_identity=alarm_identity)
        wait_for_share_events(client, ctx, share_id, deadline, sleep=sleep)
        result = client.call("rainbond_complete_app_share", {
            "team_name": ctx["team_name"],
            "region_name": ctx["region_name"],
            "share_id": share_id,
            # 作为平台插件: without it the market keeps an ordinary template.
            "is_plugin": True,
        })
        completed = True
        verify_market_plugin(client, ctx, platform_config["plugin_id"], version, deadline, sleep=sleep,
                             store_app_id=market["store_app_id"], market=market, market_name=market_name)
        return result
    finally:
        if not completed:
            try:
                client.call("rainbond_giveup_app_share", {"team_name": ctx["team_name"], "share_id": share_id})
            except RainbondError as exc:
                if cleanup_validation:
                    log("warning: could not give up the uncompleted cleanup share record")
                elif alarm_validation:
                    log("warning: could not give up the uncompleted alarm SSO share record")
                else:
                    log(f"warning: could not give up share record {share_id}: {exc}")


def write_output(name, value):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(f"{name}={value}\n")


def main(argv=None):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    val = sub.add_parser("validate-target")
    val.add_argument("--plugin", required=True)
    dep = sub.add_parser("deploy-staging")
    dep.add_argument("--plugin", required=True)
    dep.add_argument("--version", required=True)
    dep.add_argument("--components-json")
    dep.add_argument("--backend-image")
    dep.add_argument("--frontend-image")
    dep.add_argument("--timeout", type=int, default=900)
    pub = sub.add_parser("publish")
    pub.add_argument("--plugin", required=True)
    pub.add_argument("--version", required=True)
    pub.add_argument("--snapshot-version-id")
    pub.add_argument("--timeout", type=int, default=3600)
    pub.add_argument("--repair-platform-metadata", action="store_true",
                     help="republish the latest version's matching snapshot to repair platform plugin metadata")
    chk = sub.add_parser("check-version")
    chk.add_argument("--plugin", required=True)
    chk.add_argument("--version", required=True)
    args = parser.parse_args(argv)

    try:
        if args.command == "validate-target":
            target = load_target(args.plugin)
            print(f"{args.plugin}: {target.get('arch', 'amd64')} target is configured")
            return 0
        client = McpClient(os.environ.get("RAINBOND_URL", ""), os.environ.get("RAINBOND_TOKEN", ""))
        if args.command == "deploy-staging":
            if args.components_json:
                images = json.loads(args.components_json)
            elif args.backend_image and args.frontend_image:
                images = {"backend": args.backend_image, "frontend": args.frontend_image}
            else:
                parser.error("give --components-json, or --backend-image and --frontend-image")
            version_id = deploy_staging(client, args.plugin, args.version, images, timeout=args.timeout)
            write_output("snapshot_version_id", version_id)
            print(version_id)
        elif args.command == "check-version":
            latest = check_version(client, args.plugin, args.version)
            print(f"{args.plugin} {args.version} is newer than market version {latest or '(none)'}")
        else:
            result = publish(client, args.plugin, args.version, args.snapshot_version_id, timeout=args.timeout,
                             repair_metadata=args.repair_platform_metadata)
            print(json.dumps(result, ensure_ascii=False))
    except RainbondError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
