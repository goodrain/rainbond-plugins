#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CATALOG="${ROOT_DIR}/build/plugin-catalog.json"

fail() {
  printf 'catalog_test: %s\n' "$1" >&2
  exit 1
}

[[ -f "${CATALOG}" ]] || fail "missing build/plugin-catalog.json"
jq empty "${CATALOG}" || fail "catalog is not valid JSON"

[[ "$(jq -r '.schema_version' "${CATALOG}")" == "1" ]] || fail "unexpected schema version"
[[ "$(jq -r '.registry' "${CATALOG}")" == "registry.cn-hangzhou.aliyuncs.com/rbd-plugins" ]] || fail "unexpected registry"
[[ "$(jq -r '.platforms | join(",")' "${CATALOG}")" == "linux/amd64,linux/arm64" ]] || fail "unexpected platforms"

expected_plugins='["rainbond-agent","rainbond-enterprise-alarm","rainbond-enterprise-base","rainbond-enterprise-logs","rainbond-enterprise-pipeline","rainbond-gpu","rainbond-hub","rainbond-kb","rainbond-observability","rainbond-recovery","rainbond-security-center","rainbond-sourcescan","rainbond-vm"]'
actual_plugins="$(jq -c '.plugins | keys' "${CATALOG}")"
[[ "${actual_plugins}" == "${expected_plugins}" ]] || fail "plugin inventory is incomplete: ${actual_plugins}"

for plugin_id in rainbond-agent rainbond-hub rainbond-kb rainbond-vm; do
  [[ "$(jq -r --arg id "${plugin_id}" '.plugins[$id].distribution' "${CATALOG}")" == "opensource" ]] \
    || fail "${plugin_id} must be opensource"
done

for plugin_id in \
  rainbond-enterprise-alarm \
  rainbond-enterprise-base \
  rainbond-enterprise-logs \
  rainbond-enterprise-pipeline \
  rainbond-gpu \
  rainbond-observability \
  rainbond-recovery \
  rainbond-security-center \
  rainbond-sourcescan
do
  [[ "$(jq -r --arg id "${plugin_id}" '.plugins[$id].distribution' "${CATALOG}")" == "enterprise" ]] \
    || fail "${plugin_id} must be enterprise"
done

duplicate_count="$(jq '[.plugins | to_entries[] | .value.plugin_id] | length - (unique | length)' "${CATALOG}")"
[[ "${duplicate_count}" == "0" ]] || fail "plugin_id values must be unique"

while IFS= read -r plugin_id; do
  directory="$(jq -r --arg id "${plugin_id}" '.plugins[$id].frontend.directory' "${CATALOG}")"
  package_manager="$(jq -r --arg id "${plugin_id}" '.plugins[$id].frontend.package_manager' "${CATALOG}")"
  frontend_type="$(jq -r --arg id "${plugin_id}" '.plugins[$id].frontend.type' "${CATALOG}")"
  output_dir="$(jq -r --arg id "${plugin_id}" '.plugins[$id].frontend.output_dir' "${CATALOG}")"

  [[ -d "${ROOT_DIR}/${directory}" ]] || fail "${plugin_id} frontend directory does not exist: ${directory}"
  [[ -f "${ROOT_DIR}/${directory}/package.json" ]] || fail "${plugin_id} is missing package.json"
  [[ "${package_manager}" == "yarn" || "${package_manager}" == "npm" ]] || fail "${plugin_id} has unsupported package manager"
  [[ "${frontend_type}" == "plugin-js" || "${frontend_type}" == "spa" ]] || fail "${plugin_id} has unsupported frontend type"
  [[ "${output_dir}" != /* && "${output_dir}" != *..* ]] || fail "${plugin_id} has unsafe output_dir"

  if [[ "${frontend_type}" == "plugin-js" ]]; then
    plugin_data="${ROOT_DIR}/${directory}/src/pluginData.json"
    [[ -f "${plugin_data}" ]] || fail "${plugin_id} is missing src/pluginData.json"
    [[ "$(jq -r '.id' "${plugin_data}")" == "${plugin_id}" ]] || fail "${plugin_id} has a mismatched pluginData ID"
  fi

  if [[ "${package_manager}" == "yarn" ]]; then
    [[ -f "${ROOT_DIR}/${directory}/yarn.lock" ]] || fail "${plugin_id} is missing yarn.lock"
  else
    [[ -f "${ROOT_DIR}/${directory}/package-lock.json" ]] || fail "${plugin_id} is missing package-lock.json"
  fi
done < <(jq -r '.plugins | to_entries[] | select(.value.frontend.enabled == true) | .key' "${CATALOG}")

[[ "$(jq -r '.plugins["rainbond-kb"].frontend.enabled' "${CATALOG}")" == "false" ]] \
  || fail "rainbond-kb must remain disabled until it has frontend source"

printf 'catalog_test: passed\n'
