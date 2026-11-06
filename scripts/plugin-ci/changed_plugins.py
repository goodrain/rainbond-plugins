#!/usr/bin/env python3
"""Work out which plugins a change touches and what CI must run for them.

Usage:
  changed_plugins.py --base <sha> --head <sha>      # diff two commits
  changed_plugins.py --files-from <file>            # one path per line (tests)
  changed_plugins.py --all                          # every catalog plugin

Prints one JSON object:
  {
    "plugins":  ["rainbond-observability", ...],
    "backend":  [{"plugin": ..., "directory": ..., "dockerfile": ..., "image_name": ...,
                  "smoke_command": ..., "go_files": [...]}],
    "frontend": [{"plugin": ..., "directory": ..., "package_manager": ..., "node_version": ..., "lock_file": ...}],
    "infra":    true/false   # build/, scripts/, tests/, docker/ or .github/ changed
  }

A plugin is "touched" when a file under its top-level directory changes, or
when its entry in build/plugin-catalog.json changes.
"""
import argparse
import json
import os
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


def build_matrix(files, catalog, extra_plugins=()):
    plugins = set(extra_plugins)
    for path in files:
        key = plugin_for_path(path, catalog)
        if key:
            plugins.add(key)

    backend, frontend = [], []
    for key in sorted(plugins):
        entry = catalog[key]
        be = entry.get("backend") or {}
        if be.get("enabled"):
            directory = be["directory"]
            backend.append({
                "plugin": key,
                "directory": directory,
                "dockerfile": be.get("dockerfile", "Dockerfile"),
                "image_name": be["image_name"],
                "smoke_command": be.get("smoke_command", ""),
                "go_files": sorted(
                    f for f in files
                    if f.endswith(".go") and under(f, directory)
                    and os.path.exists(os.path.join(ROOT, f))
                ),
            })
        fe = entry.get("frontend") or {}
        if fe.get("enabled"):
            manager = fe["package_manager"]
            lock = "yarn.lock" if manager == "yarn" else "package-lock.json"
            frontend.append({
                "plugin": key,
                "directory": fe["directory"],
                "type": fe.get("type", "plugin-js"),
                "entry_path": "/static/main.js" if fe.get("type", "plugin-js") == "plugin-js" else "/",
                "package_manager": manager,
                "node_version": fe["node_version"],
                "lock_file": f"{fe['directory']}/{lock}",
            })

    return {
        "plugins": sorted(plugins),
        "backend": backend,
        "frontend": frontend,
        "infra": any(path.startswith(INFRA_PREFIXES) for path in files),
    }


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--files-from")
    parser.add_argument("--catalog", default=os.path.join(ROOT, CATALOG_PATH))
    parser.add_argument("--all", action="store_true")
    args = parser.parse_args(argv)

    with open(args.catalog, encoding="utf-8") as fh:
        catalog = load_catalog(fh.read())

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
    main()
