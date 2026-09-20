#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CATALOG="${PLUGIN_CATALOG:-${ROOT_DIR}/build/plugin-catalog.json}"

fail() {
  printf 'resolve-plugin-frontend: %s\n' "$1" >&2
  exit 1
}

plugin_key="${1:-}"
image_tag="${2:-}"
commit_sha="${3:-}"
request_id="${4:-}"

[[ -f "${CATALOG}" ]] || fail "catalog not found: ${CATALOG}"
[[ "${plugin_key}" =~ ^rainbond-[a-z0-9-]+$ ]] || fail "invalid plugin name"
jq -e --arg id "${plugin_key}" '.plugins[$id] != null' "${CATALOG}" >/dev/null \
  || fail "unknown plugin: ${plugin_key}"

frontend_enabled="$(jq -r --arg id "${plugin_key}" '.plugins[$id].frontend.enabled' "${CATALOG}")"
[[ "${frontend_enabled}" == "true" ]] || fail "plugin does not have an enabled frontend: ${plugin_key}"

if [[ -z "${image_tag}" ]]; then
  image_tag="${PLUGIN_BUILD_TIMESTAMP:-}"
  if [[ -z "${image_tag}" ]]; then
    image_tag="$(TZ=Asia/Shanghai date '+%Y%m%d-%H%M%S')"
  fi
  [[ "${image_tag}" =~ ^[0-9]{8}-[0-9]{6}$ ]] || fail "invalid build timestamp"
fi

[[ "${image_tag}" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || fail "invalid OCI image tag"

if [[ -z "${request_id}" ]]; then
  [[ "${commit_sha}" =~ ^[0-9a-fA-F]{7,64}$ ]] || fail "a valid commit SHA is required when request ID is empty"
  request_id="request-$(printf '%s' "${commit_sha}" | tr '[:upper:]' '[:lower:]' | cut -c1-12)"
fi

[[ "${request_id}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] || fail "invalid request ID"

registry="$(jq -r '.registry' "${CATALOG}")"
[[ "${registry}" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9._/-]+$ ]] || fail "invalid registry in catalog"
registry_host="${registry%%/*}"
plugin_id="$(jq -r --arg id "${plugin_key}" '.plugins[$id].plugin_id' "${CATALOG}")"
image="${registry}/${plugin_id}:${image_tag}"

jq -c \
  --arg id "${plugin_key}" \
  --arg image_tag "${image_tag}" \
  --arg image "${image}" \
  --arg registry_host "${registry_host}" \
  --arg request_id "${request_id}" \
  '.plugins[$id] + {
    image_tag: $image_tag,
    image: $image,
    registry_host: $registry_host,
    request_id: $request_id,
    platforms: .platforms
  }' "${CATALOG}"
