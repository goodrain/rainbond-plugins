#!/usr/bin/env python3
"""Read configured plugin deployments and market versions without changing them."""
import argparse
import ast
import json
import os
from pathlib import Path
import re

from rainbond_release import McpClient, RainbondError, market_versions, parse_version, resolve_market_name, safe_http_status


ROOT = Path(__file__).resolve().parents[2]
PLATFORM_FIELDS = (
    "installed", "status", "installed_version", "latest_version", "selected_arch",
    "installed_arch", "plugin_type", "plugin_views", "frontend_component", "entry_path",
    "catalog_available", "app_id", "team_name", "app_level",
)


def highest_version(versions):
    valid = [(parse_version(value), value) for value in versions if parse_version(value)]
    return max(valid, key=lambda pair: pair[0])[1] if valid else None


def source_summary(response):
    """Never retain build envs, usernames, repository auth, or the raw response."""
    source = response.get("build_source") or {}
    result = {}
    for key in ("service_source", "image", "arch", "app_version"):
        value = source.get(key)
        if isinstance(value, (str, int, bool)) or value is None:
            result[key] = value
    image = result.get("image")
    if image and (not isinstance(image, str) or "://" in image or any(char.isspace() for char in image)
                  or ("@" in image and not re.fullmatch(r"[^@\s]+@sha256:[a-fA-F0-9]{64}", image))):
        result["image"] = None
    return result


# These exact messages come from the local versions path in Console 2d4dc0b.
# RbdAppNotFound inherits BOTH default status_code=400 and error_code=400.
# Do not infer a missing parent from status 400 alone or arbitrary substrings.
LOCAL_READBACK_ERRORS = {
    "未找到该应用": "parent_model_missing",
    "invalid enterprise_id": "invalid_enterprise_id",
    "invalid app_model_id": "invalid_app_model_id",
    "invalid source": "invalid_source",
    "invalid pagination": "invalid_pagination",
}


def numeric_error_code(value):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    text = str(value)
    if not re.fullmatch(r"-?[0-9]{1,10}", text):
        return None
    number = int(text)
    return number if -(2 ** 31) <= number < 2 ** 31 else None


def readback_failure_summary(error):
    """Parse client diagnostics privately; emit only numbers and fixed enums.

    McpClient caps retained response text at 500 chars. Truncated/ambiguous
    bodies remain unknown; this function never scrapes substrings for clues.
    """
    status = safe_http_status(getattr(error, "status_code", None))
    data, status_source = {}, "unknown"
    prefix = "rainbond_query_app_model_versions: "
    raw = str(error)
    if raw.startswith(prefix) and len(raw) <= 1024:
        payload = raw[len(prefix):]
        http = re.fullmatch(r"HTTP ([1-5][0-9]{2}): (.*)", payload, re.DOTALL)
        if http:
            reported_status = int(http.group(1))
            if status in (None, reported_status):
                status, status_source, payload = reported_status, "http", http.group(2)
            else:
                payload = ""
        try:
            def unique_pairs(pairs):
                result = {}
                for key, value in pairs:
                    if key in result:
                        raise ValueError("ambiguous error object")
                    result[key] = value
                return result
            try:
                parsed = json.loads(payload, object_pairs_hook=unique_pairs)
            except json.JSONDecodeError:
                # JSON-RPC envelope errors are rendered as a Python dict repr
                # by the existing client. literal_eval never executes code.
                tree = ast.parse(payload, mode="eval")
                for node in ast.walk(tree):
                    if isinstance(node, ast.Dict):
                        unique_pairs([(ast.literal_eval(key), None) for key in node.keys])
                parsed = ast.literal_eval(tree)
            if isinstance(parsed, dict):
                data = parsed
        except (ValueError, TypeError, SyntaxError, RecursionError, MemoryError):
            pass
    tool_status = safe_http_status(data.get("status_code"))
    ambiguous = status_source == "http" and tool_status is not None and tool_status != status
    if status_source != "http" and tool_status is not None:
        if status in (None, tool_status):
            status, status_source = tool_status, "tool"
        else:
            data = {}  # Conflicting evidence cannot identify a domain failure.
    domain = numeric_error_code(data.get("error_code", data.get("code")))
    envelope_code = numeric_error_code(data.get("code"))
    if "error_code" in data and domain is not None and envelope_code is not None and domain != envelope_code:
        ambiguous = True
    rpc = numeric_error_code(data.get("code"))
    rpc = rpc if rpc in {-32600, -32601, -32602, -32603} else None
    if domain is not None and domain < 0:
        domain = None
    classification = "unknown"
    if status == 401:
        classification = "authentication_required"
    elif status == 403:
        classification = "permission_denied"
    elif status == 400 and domain == 400 and isinstance(data.get("msg"), str):
        classification = LOCAL_READBACK_ERRORS.get(data["msg"], "unknown")
    elif status == 404 and data.get("msg") == "tool not found":
        classification = "tool_unavailable"
    if classification == "unknown" and status_source == "http" and status == 400:
        detail = data.get("detail")
        if isinstance(detail, str):
            classification = {"Invalid JSON-RPC payload.": "rpc_payload_invalid",
                              "Mcp-Session-Id header is required.": "mcp_session_required"}.get(detail, "unknown")
    if classification == "unknown" and rpc is not None:
        classification = {-32600: "rpc_request_invalid", -32601: "rpc_method_unavailable",
                          -32602: "rpc_parameters_invalid", -32603: "rpc_internal_error"}[rpc]
    if ambiguous:
        classification = "unknown"
    return {"read_available": False, "parent_exists": False if classification == "parent_model_missing" else None,
            "row_count": None, "classification": classification, "status_code": status,
            "status_source": status_source, "domain_error_code": domain, "rpc_error_code": rpc}


def cleanup_export_readback_audit(client, target):
    """One bounded GET-equivalent probe, never evidence for a prepared share."""
    enterprise = target.get("enterprise_id")
    sku = (target.get("market") or {}).get("store_app_id")
    if (not isinstance(enterprise, str) or not re.fullmatch(r"[0-9a-f]{32}", enterprise)
            or not isinstance(sku, str) or not sku):
        return {"read_available": False, "parent_exists": None, "row_count": None,
                "classification": "invalid_configuration"}
    try:
        # page=1/page_size=100 are accepted by the reference schema and runtime
        # (MAX_PAGE_SIZE=200). This probe does not assume the deployed version.
        result = client.call("rainbond_query_app_model_versions", {
            "enterprise_id": enterprise, "source": "local", "app_model_id": sku,
            "page": 1, "page_size": 100,
        })
    except Exception as error:
        return readback_failure_summary(error)
    if (not isinstance(result, dict) or result.get("enterprise_id") != enterprise
            or result.get("source") != "local" or not isinstance(result.get("app_model"), dict)
            or result["app_model"].get("app_id") != sku or not isinstance(result.get("items"), list)
            or not all(isinstance(row, dict) for row in result["items"])):
        return {"read_available": False, "parent_exists": None, "row_count": None,
                "classification": "response_invalid"}
    return {"read_available": True, "parent_exists": True, "row_count": len(result["items"])}


def vm_bootstrap_contract(client, ctx, version):
    """Export only image/port/SA/RBAC facts from the exact released snapshot."""
    records = client.call("rainbond_list_app_version_snapshots", ctx).get("items") or []
    snapshot = next((row for row in records if row.get("version") == version), None)
    if not snapshot:
        return {"status": "unavailable", "reason": "matching_snapshot_missing"}
    detail = client.call("rainbond_get_app_version_snapshot_detail", {
        **ctx, "version_id": int(snapshot["version_id"]),
    }).get("detail") or {}
    template = detail.get("template") or {}
    contract = {"status": "available", "snapshot_version": version, "arch": template.get("arch"),
                "components": [], "rbac_resources": []}
    for service in template.get("apps") or []:
        row = {key: service.get(key) for key in ("service_cname", "service_alias", "arch") if key in service}
        for key in ("deploy_image", "image", "docker_image"):
            if isinstance(service.get(key), str):
                row[key] = source_summary({"build_source": {"image": service[key]}}).get("image")
        row["ports"] = [{key: port.get(key) for key in ("container_port", "port", "protocol", "is_inner_service", "is_outer_service", "port_alias") if key in port}
                        for port in service.get("port_map_list", service.get("ports")) or [] if isinstance(port, dict)]
        accounts = set()

        def account_names(value):
            if isinstance(value, dict):
                for key, nested in value.items():
                    if key in {"serviceAccountName", "service_account", "service_account_name"} and isinstance(nested, str):
                        accounts.add(nested)
                    elif key == "attr_name" and nested in {"service_account", "service_account_name", "serviceAccountName"}:
                        candidate = value.get("attr_value")
                        if isinstance(candidate, str):
                            accounts.add(candidate)
                    elif isinstance(nested, (dict, list)):
                        account_names(nested)
            elif isinstance(value, list):
                for nested in value:
                    account_names(nested)

        account_names(service)
        row["service_accounts"] = sorted(accounts)
        contract["components"].append(row)
    allowed = {"ServiceAccount", "Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding"}
    for resource in template.get("k8s_resources") or []:
        content = resource.get("content")
        if isinstance(content, str):
            try:
                content = json.loads(content)
            except ValueError:
                continue
        if not isinstance(content, dict) or content.get("kind") not in allowed:
            continue
        metadata = content.get("metadata") or {}
        row = {"apiVersion": content.get("apiVersion"), "kind": content["kind"],
               "metadata": {key: metadata[key] for key in ("name", "namespace") if key in metadata}}
        if content["kind"] in {"Role", "ClusterRole"}:
            row["rules"] = [{key: rule[key] for key in ("apiGroups", "resources", "verbs", "resourceNames", "nonResourceURLs") if key in rule}
                            for rule in content.get("rules") or [] if isinstance(rule, dict)]
        elif content["kind"] in {"RoleBinding", "ClusterRoleBinding"}:
            row["roleRef"] = {key: content.get("roleRef", {}).get(key) for key in ("apiGroup", "kind", "name")}
            row["subjects"] = [{key: subject[key] for key in ("apiGroup", "kind", "name", "namespace") if key in subject}
                               for subject in content.get("subjects") or [] if isinstance(subject, dict)]
        elif isinstance(content.get("automountServiceAccountToken"), bool):
            row["automountServiceAccountToken"] = content["automountServiceAccountToken"]
        contract["rbac_resources"].append(row)
    return contract


def audit_targets(client, targets, plugin_ids, architecture):
    report = {"architecture": architecture, "read_only": True, "plugins": []}
    inventories = {}
    for plugin in plugin_ids:
        target = targets.get(plugin)
        item = {"plugin_id": plugin, "architecture": architecture, "checks": {}, "components": []}
        report["plugins"].append(item)
        if not isinstance(target, dict):
            item["status"] = "not_configured"
            continue
        target_arch = target.get("arch") or "amd64"
        market = target.get("market") or {}
        if target_arch != architecture or (market.get("arch") or "amd64") != architecture:
            item["status"] = "architecture_mismatch"
            continue
        ctx = {key: target.get(key) for key in ("team_name", "region_name", "app_id")}
        if (not isinstance(ctx["team_name"], str) or not ctx["team_name"] or
                not isinstance(ctx["region_name"], str) or not ctx["region_name"] or
                isinstance(ctx["app_id"], bool) or not str(ctx["app_id"]).isdigit() or int(ctx["app_id"]) < 1):
            item["status"] = "invalid_target"
            continue
        ctx["app_id"] = int(ctx["app_id"])
        item.update(ctx)
        if plugin == "rainbond-enterprise-base" and target.get("require_cleanup_export_validation") is True:
            probe = cleanup_export_readback_audit(client, target)
            item["cleanup_export_readback"] = probe
            item["checks"]["cleanup_export_readback"] = "available" if probe["read_available"] else "unavailable"
        region = ctx["region_name"]
        if region not in inventories:
            try:
                inventories[region] = client.call("rainbond_list_platform_plugins", {"region_name": region}).get("items")
                if not isinstance(inventories[region], list) or not all(isinstance(row, dict) for row in inventories[region]):
                    inventories[region] = None
            except RainbondError:
                inventories[region] = None
        inventory = inventories[region]
        identity = target.get("platform_plugin_id") or plugin
        item["platform_plugin_id"] = identity
        if inventory is None:
            item["checks"]["platform_inventory"] = "unavailable"
        else:
            matches = [entry for entry in inventory if entry.get("plugin_id") == identity]
            item["checks"]["platform_inventory"] = "available"
            if len(matches) == 1:
                item["platform"] = {key: matches[0].get(key) for key in PLATFORM_FIELDS if key in matches[0]}
                item["checks"]["platform_state"] = (
                    "not_installed" if matches[0].get("installed") is not True else
                    "ready" if matches[0].get("status") == "RUNNING" else "not_running"
                )
                item["checks"]["platform_binding"] = (
                    "matches" if str(matches[0].get("app_id")) == str(ctx["app_id"])
                    and matches[0].get("team_name") == ctx["team_name"] else "mismatch"
                )
            else:
                item["checks"]["platform_binding"] = "absent" if not matches else "ambiguous"
        try:
            health = client.call("rainbond_get_app_health_overview", ctx)
            components = health.get("components")
            if not isinstance(components, list) or not all(isinstance(row, dict) for row in components):
                raise RainbondError("component health unavailable")
            item["app_status"] = health.get("app_status")
            item["checks"]["app_health"] = "available"
            item["checks"]["runtime_state"] = "running" if components and str(health.get("app_status", "")).lower() == "running" and all(
                str(row.get("status", "")).lower() == "running" and not row.get("critical_blocker") for row in components
            ) else "not_running"
        except RainbondError:
            item["checks"]["app_health"] = "unavailable"
            components = []
        roles = target.get("components") or {}
        if not isinstance(roles, dict):
            roles = {}
        actual_ids = {component.get("service_id") for component in components}
        item["checks"]["component_mapping"] = (
            "matches" if components and roles and all(value in actual_ids for value in roles.values())
            else "unverified" if item["checks"]["app_health"] == "unavailable" else "mismatch"
        )
        for component in components:
            service_id = component.get("service_id")
            if not isinstance(service_id, str) or not service_id:
                continue
            row = {
                "service_id": service_id, "name": component.get("service_cname") or component.get("name"),
                "status": component.get("status"),
                "roles": [role for role, value in roles.items() if value == service_id],
            }
            try:
                row.update(source_summary(client.call("rainbond_get_component_build_source", {**ctx, "service_id": service_id})))
                row["source_status"] = "available"
            except RainbondError:
                row["source_status"] = "unavailable"
            item["components"].append(row)
        item["checks"]["image_sources"] = "available" if item["components"] and all(
            row.get("source_status") == "available" and row.get("image") for row in item["components"]
        ) else "unavailable"
        if market.get("store_app_id") and market.get("market_id"):
            try:
                market_name = resolve_market_name(client, market)
                versions = market_versions(client, market, market_name)
                item["market"] = {"name": market_name, "app_name": market.get("app_name"),
                                  "highest_version": highest_version(versions)}
                item["checks"]["market"] = "available"
                if plugin == "rainbond-vm" and item["market"]["highest_version"]:
                    item["bootstrap_contract"] = vm_bootstrap_contract(client, ctx, item["market"]["highest_version"])
            except RainbondError:
                item["checks"]["market"] = "unavailable"
        else:
            item["checks"]["market"] = "not_configured"
        failures = {"unavailable", "unverified", "mismatch", "ambiguous", "absent", "not_configured", "not_running", "not_installed"}
        item["status"] = "review_required" if any(value in failures for value in item["checks"].values()) else "checked"
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plugin", default="all")
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)
    architecture = os.environ.get("RELEASE_ARCHITECTURE", "amd64")
    if architecture not in {"amd64", "arm64"}:
        parser.error("architecture must be amd64 or arm64")
    catalog = json.loads((ROOT / "build/plugin-catalog.json").read_text())["plugins"]
    enabled = sorted(key for key, value in catalog.items() if (value.get("release") or {}).get("enabled"))
    selected = args.plugin.strip() or "all"
    if selected != "all" and selected not in enabled:
        parser.error("plugin is not release-enabled")
    targets = json.loads(os.environ.get("PLUGIN_STAGING_TARGETS", "{}"))
    if not isinstance(targets, dict):
        parser.error("PLUGIN_STAGING_TARGETS must be an object")
    client = McpClient(os.environ.get("RAINBOND_URL", ""), os.environ.get("RAINBOND_TOKEN", ""))
    report = audit_targets(client, targets, enabled if selected == "all" else [selected], architecture)
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    for item in report["plugins"]:
        print(f"{item['plugin_id']}: {item['status']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
