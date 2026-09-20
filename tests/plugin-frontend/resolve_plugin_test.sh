#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RESOLVER="${ROOT_DIR}/scripts/resolve-plugin-frontend.sh"
CATALOG="${ROOT_DIR}/build/plugin-catalog.json"

fail() {
  printf 'resolve_plugin_test: %s\n' "$1" >&2
  exit 1
}

[[ -x "${RESOLVER}" ]] || fail "resolver is missing or not executable"

resolved="$(PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" rainbond-agent release-1 deadbeefcafebabefeedface request-123)"
[[ "$(jq -r '.plugin_id' <<<"${resolved}")" == "rainbond-agent" ]] || fail "wrong plugin_id"
[[ "$(jq -r '.distribution' <<<"${resolved}")" == "opensource" ]] || fail "wrong distribution"
[[ "$(jq -r '.frontend.type' <<<"${resolved}")" == "plugin-js" ]] || fail "wrong frontend type"
[[ "$(jq -r '.image_tag' <<<"${resolved}")" == "release-1" ]] || fail "wrong explicit image tag"
[[ "$(jq -r '.image' <<<"${resolved}")" == "registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-agent:release-1" ]] \
  || fail "wrong image reference"
[[ "$(jq -r '.request_id' <<<"${resolved}")" == "request-123" ]] || fail "wrong request ID"

resolved="$(PLUGIN_CATALOG="${CATALOG}" PLUGIN_BUILD_TIMESTAMP="20260920-112235" \
  "${RESOLVER}" rainbond-agent '' deadbeefcafebabefeedface)"
[[ "$(jq -r '.image_tag' <<<"${resolved}")" == "20260920-112235" ]] || fail "wrong default image tag"
[[ "$(jq -r '.image' <<<"${resolved}")" == "registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-agent:20260920-112235" ]] \
  || fail "wrong timestamp image reference"

if PLUGIN_CATALOG="${CATALOG}" PLUGIN_BUILD_TIMESTAMP="2026/09/20 11:22:35" \
  "${RESOLVER}" rainbond-agent '' deadbeef >/dev/null 2>&1
then
  fail "invalid build timestamp was accepted"
fi

if PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" rainbond-kb release-1 deadbeef >/dev/null 2>&1; then
  fail "frontend-disabled plugin was accepted"
fi

if PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" '../rainbond-agent' release-1 deadbeef >/dev/null 2>&1; then
  fail "path-like plugin input was accepted"
fi

if PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" rainbond-agent 'bad/tag' deadbeef >/dev/null 2>&1; then
  fail "invalid OCI tag was accepted"
fi

if PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" rainbond-agent release-1 deadbeef 'bad request' >/dev/null 2>&1; then
  fail "invalid request ID was accepted"
fi

if PLUGIN_CATALOG="${CATALOG}" "${RESOLVER}" not-a-plugin release-1 deadbeef >/dev/null 2>&1; then
  fail "unknown plugin was accepted"
fi

printf 'resolve_plugin_test: passed\n'
