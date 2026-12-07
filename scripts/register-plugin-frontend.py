#!/usr/bin/env python3
"""Register a plugin and regenerate the GitHub Actions plugin choice list."""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path
from typing import Any


PLUGIN_RE = re.compile(r"^rainbond-[a-z0-9-]+$")
NODE_VERSION_RE = re.compile(r"^[0-9]+(?:\.[0-9]+){0,2}$")
OUTPUT_DIR_RE = re.compile(r"^[A-Za-z0-9._/-]+$")
BEGIN_MARKER = "# BEGIN PLUGIN OPTIONS"
END_MARKER = "# END PLUGIN OPTIONS"


class RegistrationError(RuntimeError):
    """A safe validation error that must not leave partial configuration."""


def load_json(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise RegistrationError(f"{label} not found: {path}") from None
    except json.JSONDecodeError as error:
        raise RegistrationError(f"{label} is invalid JSON: {error}") from None
    if not isinstance(value, dict):
        raise RegistrationError(f"{label} must contain a JSON object")
    return value


def resolve_config_path(repo_root: Path, value: str) -> Path:
    path = Path(value)
    resolved = path.resolve() if path.is_absolute() else (repo_root / path).resolve()
    try:
        resolved.relative_to(repo_root)
    except ValueError:
        raise RegistrationError("configuration paths must stay inside the repository root") from None
    return resolved


def validate_relative_path(value: str, label: str) -> str:
    path = Path(value)
    if path.is_absolute() or ".." in path.parts or value in {"", "."}:
        raise RegistrationError(f"{label} must be a safe repository-relative path")
    normalized = path.as_posix().rstrip("/")
    if not OUTPUT_DIR_RE.fullmatch(normalized):
        raise RegistrationError(f"{label} contains unsupported characters")
    return normalized


def infer_package_manager(frontend_dir: Path, requested: str | None) -> str:
    lock_files = {
        "yarn": frontend_dir / "yarn.lock",
        "npm": frontend_dir / "package-lock.json",
    }
    if requested:
        lock_file = lock_files[requested]
        if not lock_file.is_file():
            raise RegistrationError(f"{requested} lock file not found: {lock_file}")
        return requested

    detected = [manager for manager, lock_file in lock_files.items() if lock_file.is_file()]
    if not detected:
        raise RegistrationError(f"package manager lock file not found in {frontend_dir}")
    if len(detected) > 1:
        raise RegistrationError(
            f"multiple package manager lock files found in {frontend_dir}; specify --package-manager"
        )
    return detected[0]


def validate_frontend(
    repo_root: Path,
    plugin_id: str,
    directory: str,
    frontend_type: str,
    package_manager: str | None,
    output_dir: str,
    node_version: str,
) -> dict[str, Any]:
    normalized_directory = validate_relative_path(directory, "frontend directory")
    frontend_dir = (repo_root / normalized_directory).resolve()
    try:
        frontend_dir.relative_to(repo_root)
    except ValueError:
        raise RegistrationError("frontend directory escapes the repository root") from None
    if not frontend_dir.is_dir():
        raise RegistrationError(f"frontend directory not found: {normalized_directory}")

    package_json_path = frontend_dir / "package.json"
    package_json = load_json(package_json_path, "package.json")
    scripts = package_json.get("scripts")
    if not isinstance(scripts, dict) or not isinstance(scripts.get("build"), str):
        raise RegistrationError(f"package.json is missing scripts.build: {package_json_path}")

    resolved_manager = infer_package_manager(frontend_dir, package_manager)
    normalized_output = validate_relative_path(output_dir, "output directory")
    if not NODE_VERSION_RE.fullmatch(node_version):
        raise RegistrationError("node version must be numeric, for example 22 or 20.11.1")

    if frontend_type == "plugin-js":
        plugin_data_path = frontend_dir / "src" / "pluginData.json"
        plugin_data = load_json(plugin_data_path, "pluginData.json")
        if plugin_data.get("id") != plugin_id:
            raise RegistrationError(
                f"pluginData.json id must equal {plugin_id}: {plugin_data_path}"
            )

    return {
        "enabled": True,
        "type": frontend_type,
        "directory": normalized_directory,
        "package_manager": resolved_manager,
        "output_dir": normalized_output,
        "node_version": node_version,
    }


def regenerate_workflow(workflow_text: str, enabled_plugins: list[str]) -> str:
    lines = workflow_text.splitlines(keepends=True)
    begin_indexes = [index for index, line in enumerate(lines) if BEGIN_MARKER in line]
    end_indexes = [index for index, line in enumerate(lines) if END_MARKER in line]
    if len(begin_indexes) != 1 or len(end_indexes) != 1:
        raise RegistrationError("workflow must contain exactly one plugin option marker block")
    begin = begin_indexes[0]
    end = end_indexes[0]
    if end <= begin:
        raise RegistrationError("workflow plugin option markers are out of order")

    indent = lines[begin][: len(lines[begin]) - len(lines[begin].lstrip())]
    option_lines = [f"{indent}- {plugin_id}\n" for plugin_id in sorted(enabled_plugins)]
    return "".join(lines[: begin + 1] + option_lines + lines[end:])


def stage_atomic_file(target: Path, content: str) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, stat.S_IMODE(target.stat().st_mode))
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def write_configuration(catalog_path: Path, catalog_text: str, workflow_path: Path, workflow_text: str) -> None:
    original_catalog = catalog_path.read_text(encoding="utf-8")
    original_workflow = workflow_path.read_text(encoding="utf-8")
    staged_catalog: Path | None = None
    staged_workflow: Path | None = None
    workflow_replaced = False
    try:
        staged_catalog = stage_atomic_file(catalog_path, catalog_text)
        staged_workflow = stage_atomic_file(workflow_path, workflow_text)
        os.replace(staged_workflow, workflow_path)
        workflow_replaced = True
        os.replace(staged_catalog, catalog_path)
    except Exception:
        if workflow_replaced:
            rollback_workflow = stage_atomic_file(workflow_path, original_workflow)
            os.replace(rollback_workflow, workflow_path)
        rollback_catalog = stage_atomic_file(catalog_path, original_catalog)
        os.replace(rollback_catalog, catalog_path)
        raise
    finally:
        if staged_catalog is not None:
            staged_catalog.unlink(missing_ok=True)
        if staged_workflow is not None:
            staged_workflow.unlink(missing_ok=True)


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    root.add_argument("--repo-root", default=Path(__file__).resolve().parents[1])
    root.add_argument("--catalog", default="build/plugin-catalog.json")
    root.add_argument("--workflow", default=".github/workflows/build-plugin-frontend.yml")
    root.add_argument("--plugin-id", required=True)
    root.add_argument("--display-name", required=True)
    root.add_argument("--distribution", required=True, choices=["opensource", "enterprise"])
    root.add_argument("--no-frontend", action="store_true")
    root.add_argument("--directory")
    root.add_argument("--type", choices=["plugin-js", "spa"])
    root.add_argument("--package-manager", choices=["yarn", "npm"])
    root.add_argument("--output-dir", default="dist")
    root.add_argument("--node-version", default="22")
    root.add_argument("--dry-run", action="store_true")
    root.add_argument("--update", action="store_true", help="Update an existing frontend, preserving other metadata")
    root.add_argument("--runtime-directory", help="Go runtime bundled into the frontend image")
    root.add_argument("--release-enabled", action="store_true", help="Enable the centralized release workflow")
    return root


def run(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(args.repo_root).resolve()
    if not repo_root.is_dir():
        raise RegistrationError(f"repository root not found: {repo_root}")
    if not PLUGIN_RE.fullmatch(args.plugin_id):
        raise RegistrationError("plugin ID must match rainbond-[a-z0-9-]+")
    display_name = args.display_name.strip()
    if not display_name or len(display_name) > 80:
        raise RegistrationError("display name must contain 1 to 80 characters")

    catalog_path = resolve_config_path(repo_root, args.catalog)
    workflow_path = resolve_config_path(repo_root, args.workflow)
    catalog = load_json(catalog_path, "plugin catalog")
    if catalog.get("schema_version") != 1:
        raise RegistrationError("plugin catalog schema_version must be 1")
    plugins = catalog.get("plugins")
    if not isinstance(plugins, dict):
        raise RegistrationError("plugin catalog is missing the plugins object")
    if args.plugin_id in plugins and not args.update:
        raise RegistrationError(f"plugin already exists: {args.plugin_id}")
    if args.update and args.plugin_id not in plugins:
        raise RegistrationError(f"plugin does not exist: {args.plugin_id}")

    if args.no_frontend:
        if args.directory or args.type or args.package_manager or args.runtime_directory:
            raise RegistrationError("frontend arguments cannot be used with --no-frontend")
        frontend = {"enabled": False}
    else:
        if not args.directory or not args.type:
            raise RegistrationError("--directory and --type are required for a frontend plugin")
        frontend = validate_frontend(
            repo_root,
            args.plugin_id,
            args.directory,
            args.type,
            args.package_manager,
            args.output_dir,
            args.node_version,
        )

    if args.runtime_directory:
        existing = plugins.get(args.plugin_id, {})
        if existing.get('backends') or (existing.get('backend') or {}).get('enabled'):
            raise RegistrationError("bundled runtime cannot also declare independent backends")
        runtime = validate_relative_path(args.runtime_directory, "runtime directory")
        if not runtime.startswith(args.plugin_id + '/'):
            raise RegistrationError("runtime directory must belong to this plugin")
        runtime_path = resolve_config_path(repo_root, runtime)
        if args.type != "plugin-js" or args.distribution != "enterprise":
            raise RegistrationError("bundled runtimes require an enterprise plugin-js frontend")
        for name in ("go.mod", "go.sum", "Dockerfile", "public.pem", "cmd/plugin/main.go"):
            if not (runtime_path / name).is_file():
                raise RegistrationError(f"bundled runtime is missing {name}")
        frontend["runtime_directory"] = runtime

    plugins[args.plugin_id] = {
        **plugins.get(args.plugin_id, {}),
        "plugin_id": args.plugin_id,
        "display_name": display_name,
        "distribution": args.distribution,
        "frontend": frontend,
    }
    if args.release_enabled:
        plugins[args.plugin_id]["release"] = {"enabled": True}
    catalog["plugins"] = dict(sorted(plugins.items()))
    enabled_plugins = [
        plugin_id
        for plugin_id, entry in catalog["plugins"].items()
        if isinstance(entry, dict)
        and isinstance(entry.get("frontend"), dict)
        and entry["frontend"].get("enabled") is True
    ]

    workflow_text = workflow_path.read_text(encoding="utf-8")
    updated_workflow = regenerate_workflow(workflow_text, enabled_plugins)
    updated_catalog = json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"

    result = {
        "plugin_id": args.plugin_id,
        "frontend_enabled": frontend["enabled"],
        "catalog": str(catalog_path),
        "workflow": str(workflow_path),
        "dry_run": args.dry_run,
    }
    if not args.dry_run:
        write_configuration(catalog_path, updated_catalog, workflow_path, updated_workflow)
    return result


def main() -> int:
    args = parser().parse_args()
    try:
        result = run(args)
    except (RegistrationError, OSError) as error:
        print(f"register-plugin-frontend: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
