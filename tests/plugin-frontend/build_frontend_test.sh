#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BUILD_SCRIPT="${ROOT_DIR}/scripts/build-plugin-frontend.sh"
TEMP_DIR="$(mktemp -d "${ROOT_DIR}/.plugin-frontend-test.XXXXXX")"
trap 'rm -rf "${TEMP_DIR}"' EXIT

fail() {
  printf 'build_frontend_test: %s\n' "$1" >&2
  exit 1
}

project_dir="${TEMP_DIR}/project"
fake_bin="${TEMP_DIR}/bin"
catalog="${TEMP_DIR}/catalog.json"
destination="${TEMP_DIR}/stage"
call_log="${TEMP_DIR}/yarn-calls.log"
relative_project="${project_dir#${ROOT_DIR}/}"

mkdir -p "${project_dir}/src" "${fake_bin}"
printf '{"name":"fixture","scripts":{"build":"fixture"}}\n' > "${project_dir}/package.json"
printf '# fixture lock\n' > "${project_dir}/yarn.lock"
printf '{"id":"rainbond-test"}\n' > "${project_dir}/src/pluginData.json"

jq -n \
  --arg directory "${relative_project}" \
  '{
    schema_version: 1,
    registry: "registry.example.com/plugins",
    platforms: ["linux/amd64", "linux/arm64"],
    plugins: {
      "rainbond-test": {
        plugin_id: "rainbond-test",
        display_name: "Fixture",
        distribution: "opensource",
        frontend: {
          enabled: true,
          type: "plugin-js",
          directory: $directory,
          package_manager: "yarn",
          output_dir: "dist",
          node_version: "22"
        }
      }
    }
  }' > "${catalog}"

printf '%s\n' \
  '#!/usr/bin/env bash' \
  'set -euo pipefail' \
  'printf "%s\n" "$*" >> "${FAKE_YARN_LOG}"' \
  'if [[ "${1:-}" == "build" ]]; then' \
  '  mkdir -p dist' \
  '  printf "console.log(\"fixture\")\\n" > dist/main.js' \
  '  printf "{\"id\":\"rainbond-test\"}\\n" > dist/pluginData.json' \
  'fi' \
  > "${fake_bin}/yarn"
chmod +x "${fake_bin}/yarn"

PATH="${fake_bin}:${PATH}" \
FAKE_YARN_LOG="${call_log}" \
PLUGIN_CATALOG="${catalog}" \
  "${BUILD_SCRIPT}" \
    --plugin rainbond-test \
    --image-tag test-1 \
    --commit deadbeef \
    --request-id request-build \
    --destination "${destination}"

rg -q '^install --frozen-lockfile --ignore-scripts$' "${call_log}" || fail "reproducible Yarn install was not used"
rg -q '^build$' "${call_log}" || fail "frontend build command was not used"
[[ -L "${destination}/site/static/main.js" ]] || fail "packaged plugin entry is missing"
[[ "$(jq -r '.plugin_id' "${destination}/build-metadata.json")" == "rainbond-test" ]] || fail "build metadata is wrong"
[[ "$(jq -r '.request_id' "${destination}/build-metadata.json")" == "request-build" ]] || fail "build request ID is wrong"

printf 'build_frontend_test: passed\n'
