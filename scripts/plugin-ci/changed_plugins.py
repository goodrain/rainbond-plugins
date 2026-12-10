#!/usr/bin/env python3
"""Work out which plugins a change touches and what CI must run for them.

Usage:
  changed_plugins.py --base <sha> --head <sha>      # diff two commits
  changed_plugins.py --files-from <file>            # one path per line (tests)
  changed_plugins.py --all                          # every catalog plugin
  changed_plugins.py --release-plan <plugin> --version <v>   # images one release builds

Prints one JSON object:
  {
    "plugins":  ["rainbond-observability", ...],
    "backend":  [{"plugin": ..., "component": ..., "cache_key": ..., "directory": ..., "dockerfile": ...,
                  "image_name": ..., "smoke_command": ..., "env": ..., "go_files": [...]}],
    "frontend": [{"plugin": ..., "directory": ..., "package_manager": ..., "node_version": ..., "lock_file": ...}],
    "runtime": [{"plugin": ..., "component": ..., "directory": ..., "dockerfile": ..., "smoke_command": ...}],
    "infra":    true/false   # build/, scripts/, tests/, docker/ or .github/ changed
  }

A plugin is "touched" when a file under its top-level directory changes, or
when its entry in build/plugin-catalog.json changes.

A catalog entry has either one "backend" (component name "backend") or a
"backends" list for multi-component plugins, each with its own "component"
name, which is the key of that component in PLUGIN_STAGING_TARGETS. A backend
with "env": {"component": C, "name": N} is not a Rainbond component of its
own: its image is passed to component C as environment variable N (for
example the pipeline executor image, which the operator starts as jobs).
Docker-only images use runtime_images and do not add Go backend checks.
They specify env to inject an image, deploy=true for a standalone component,
or deploy=false to build only.
An optional version fixes the runtime tag independently of the plugin version.
frontend.runtime_directory bundles a Go module into the frontend image: its Go
code receives backend checks but the release produces one frontend component.

--release-plan prints {"plugin", "version", "components": [...]} where each
component has "component", "kind" (backend, runtime or frontend) and "image".
"""
import argparse
import json
import os
import re
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CATALOG_PATH = "build/plugin-catalog.json"
INFRA_PREFIXES = ("build/", "scripts/", "tests/", "docker/", ".github/")


def git(*args):
    return subprocess.run(
        ["git", *args], cwd=ROOT, check=True, capture_output=True, text=True
    ).stdout


def load_catalog(text):
    return json.loads(text)["plugins"]


def changed_files(base, head):
    out = git("diff", "--name-only", "--no-renames", f"{base}...{head}")
    return [line for line in out.splitlines() if line.strip()]


def catalog_changes(base, current):
    """Plugins whose catalog entry differs between base and the working tree."""
    try:
        old = load_catalog(git("show", f"{base}:{CATALOG_PATH}"))
    except subprocess.CalledProcessError:
        return set(current)
    return {key for key in set(old) | set(current) if old.get(key) != current.get(key) and key in current}


def plugin_for_path(path, catalog):
    top = path.split("/", 1)[0]
    return top if top in catalog else None


def under(path, directory):
    directory = directory.rstrip("/") + "/"
    return path.startswith(directory)


def backend_entries(key, entry):
    """Enabled backends of one catalog entry, normalized to a list."""
    runtime = (entry.get("frontend") or {}).get("runtime_directory")
    if runtime:
        if (not isinstance(runtime, str) or os.path.isabs(runtime) or '..' in runtime.split('/')
                or not runtime.startswith(key + '/') or not entry['frontend'].get('enabled')
                or entry['frontend'].get('type') != 'plugin-js' or entry.get('distribution') != 'enterprise'
                or entry.get('backends') or (entry.get('backend') or {}).get('enabled')):
            raise ValueError(f'{key} has an invalid bundled runtime')
        return [{'component': 'frontend', 'directory': runtime, 'dockerfile': 'Dockerfile',
                 'image_name': key, 'smoke_command': '/bin/plugin -public-key /app/public.pem -check',
                 'bundled': True}]
    single = entry.get("backend") or {}
    if single.get("enabled"):
        backends = [{**single, "component": "backend"}]
    else:
        backends = [be for be in entry.get("backends") or [] if be.get("enabled", True)]
    for backend in backends:
        if 'context' not in backend:
            continue
        context = backend['context']
        directory = backend['directory']
        if (not isinstance(context, str) or os.path.isabs(context) or '\\' in context
                or any(part in {'', '.', '..'} for part in context.split('/'))
                or (context != key and not context.startswith(key + '/'))
                or (directory != context and not directory.startswith(context + '/'))):
            raise ValueError(f'{key} has an invalid backend build context')
    return backends


def cache_key(key, component):
    # "backend" keeps the plugin's existing cache scope.
    return key if component == "backend" else f"{key}-{component}"


def runtime_entries(key, entry):
    """Docker-only images: injected, explicitly standalone, or built only."""
    backends = {item["component"] for item in backend_entries(key, entry)}
    names = backends | {"frontend"}
    result = []
    for image in entry.get("runtime_images") or []:
        if image.get("enabled", True) is False:
            continue
        component = image.get("component", "")
        if not isinstance(component, str) or not re.fullmatch(r"[a-z][a-z0-9-]*", component) or component in names:
            raise ValueError(f"{key} has an invalid or duplicate runtime component")
        names.add(component)
        directory, dockerfile = image.get("directory", ""), image.get("dockerfile", "Dockerfile")
        if any(not isinstance(path, str) or not path or os.path.isabs(path) or ".." in path.split("/")
               for path in (directory, dockerfile)):
            raise ValueError(f"{key}/{component} has an invalid build context")
        image_name, smoke = image.get("image_name", ""), image.get("smoke_command", "")
        if (not isinstance(image_name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", image_name) or
                not isinstance(smoke, str) or not smoke):
            raise ValueError(f"{key}/{component} needs an image name and smoke command")
        fixed_version = image.get("version", "")
        if "version" in image and (not isinstance(fixed_version, str) or
                                   not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", fixed_version)):
            raise ValueError(f"{key}/{component} has an invalid fixed image version")
        env = image.get("env")
        if env:
            if (not isinstance(env, dict) or env.get("component") not in backends or
                    not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", env.get("name", "")) or
                    image.get("deploy") is False):
                raise ValueError(f"{key}/{component} has an invalid runtime environment target")
        elif image.get("deploy") is not False and image.get("deploy") is not True:
            raise ValueError(f"{key}/{component} needs an environment target or an explicit deploy boolean")
        result.append({"component": component, "directory": directory, "dockerfile": dockerfile,
                       "image_name": image["image_name"], "smoke_command": image["smoke_command"],
                       "fixed_version": fixed_version, "env": env, "deploy": bool(env) or image.get("deploy") is True})
    return result


def frontend_entry(entry):
    fe = entry.get("frontend") or {}
    if not fe.get("enabled"):
        return None
    manager = fe["package_manager"]
    lock = "yarn.lock" if manager == "yarn" else "package-lock.json"
    return {
        **({'runtime_directory': fe['runtime_directory']} if fe.get('runtime_directory') else {}),
        "directory": fe["directory"],
        "type": fe.get("type", "plugin-js"),
        "entry_path": "/static/main.js" if fe.get("type", "plugin-js") == "plugin-js" else "/",
        "package_manager": manager,
        "node_version": fe["node_version"],
        "lock_file": f"{fe['directory']}/{lock}",
    }


def release_plan(key, catalog, registry, version):
    """Images one release of the plugin builds, in deploy order (backends first)."""
    entry = catalog.get(key)
    if not entry:
        raise ValueError(f"unknown plugin {key}")
    if not (entry.get("release") or {}).get("enabled"):
        raise ValueError(f"{key} is not release-enabled in {CATALOG_PATH}")
    frontend = frontend_entry(entry)
    components = []
    for be in backend_entries(key, entry):
        if be.get('bundled'):
            continue  # One image/component contains both the UI and this Go runtime.
        components.append({
            "component": be["component"],
            "kind": "backend",
            "cache_key": cache_key(key, be["component"]),
            "directory": be["directory"],
            **({"context": be["context"]} if "context" in be else {}),
            "dockerfile": be.get("dockerfile", "Dockerfile"),
            "image_name": be["image_name"],
            "image": f"{registry}/{be['image_name']}:{version}",
            "smoke_command": be.get("smoke_command", ""),
            "env": be.get("env"),
        })
    for image in runtime_entries(key, entry):
        image_version = image["fixed_version"] or version
        components.append({**image, "kind": "runtime", "cache_key": cache_key(key, image["component"]),
                           "version": image_version,
                           "image": f"{registry}/{image['image_name']}:{image_version}"})
    if frontend:
        components.append({
            "component": "frontend",
            "kind": "frontend",
            "cache_key": key,
            "image": f"{registry}/{key}:{version}",
            **frontend,
        })
    if not components:
        raise ValueError(f"{key} has no buildable components")
    return {"plugin": key, "version": version, "components": components}


def build_matrix(files, catalog, extra_plugins=()):
    plugins = set(extra_plugins)
    for path in files:
        key = plugin_for_path(path, catalog)
        if key:
            plugins.add(key)

    backend, frontend, runtime = [], [], []
    for key in sorted(plugins):
        entry = catalog[key]
        for be in backend_entries(key, entry):
            directory = be["directory"]
            backend.append({
                "plugin": key,
                "component": be["component"],
                "cache_key": cache_key(key, be["component"]),
                "directory": directory,
                **({"context": be["context"]} if "context" in be else {}),
                "dockerfile": be.get("dockerfile", "Dockerfile"),
                "image_name": be["image_name"],
                "smoke_command": be.get("smoke_command", ""),
                "env": be.get("env"),
                "bundled": be.get("bundled", False),
                "go_files": sorted(
                    f for f in files
                    if f.endswith(".go") and under(f, directory)
                    and os.path.exists(os.path.join(ROOT, f))
                ),
            })
        fe = frontend_entry(entry)
        if fe:
            frontend.append({"plugin": key, **fe})
        runtime.extend({"plugin": key, "cache_key": cache_key(key, image["component"]), **image}
                       for image in runtime_entries(key, entry))

    return {
        "plugins": sorted(plugins),
        "backend": backend,
        "frontend": frontend,
        "runtime": runtime,
        "infra": any(path.startswith(INFRA_PREFIXES) for path in files),
    }


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--files-from")
    parser.add_argument("--catalog", default=os.path.join(ROOT, CATALOG_PATH))
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--release-plan", metavar="PLUGIN")
    parser.add_argument("--version")
    args = parser.parse_args(argv)

    with open(args.catalog, encoding="utf-8") as fh:
        text = fh.read()
    catalog = load_catalog(text)

    if args.release_plan:
        if not args.version:
            parser.error("--release-plan needs --version")
        try:
            plan = release_plan(args.release_plan, catalog, json.loads(text)["registry"], args.version)
        except ValueError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        json.dump(plan, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
        return 0

    extra = set()
    if args.all:
        files = []
        extra = set(catalog)
    elif args.files_from:
        with open(args.files_from, encoding="utf-8") as fh:
            files = [line.strip() for line in fh if line.strip()]
    elif args.base:
        files = changed_files(args.base, args.head)
        if CATALOG_PATH in files:
            extra = catalog_changes(args.base, catalog)
    else:
        parser.error("one of --base, --files-from or --all is required")

    json.dump(build_matrix(files, catalog, extra), sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    sys.exit(main())
