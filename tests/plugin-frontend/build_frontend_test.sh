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

# A split enterprise plugin must keep its fixed API upstream in the image.
jq '.plugins["rainbond-test"].distribution = "enterprise" |
    .plugins["rainbond-test"].frontend.backend_url = "http://api-backend:8080"' \
  "${catalog}" > "${catalog}.new"
mv "${catalog}.new" "${catalog}"
PATH="${fake_bin}:${PATH}" FAKE_YARN_LOG="${call_log}" PLUGIN_CATALOG="${catalog}" \
  "${BUILD_SCRIPT}" --plugin rainbond-test --image-tag test-proxy --commit deadbeef \
    --request-id request-proxy --destination "${TEMP_DIR}/proxy"
[[ -f "${TEMP_DIR}/proxy/backend-url" ]] || fail "backend URL was not packaged"
[[ "$(cat "${TEMP_DIR}/proxy/backend-url")" == "http://api-backend:8080" ]] \
  || fail "packaged API upstream differs from the catalog"
jq 'del(.plugins["rainbond-test"].frontend.backend_url)' "${catalog}" > "${catalog}.new"
mv "${catalog}.new" "${catalog}"

# A bundled runtime must receive this build's entry, rather than its checked-in JS.
runtime_dir="${TEMP_DIR}/backend"
mkdir -p "${runtime_dir}/cmd/plugin/static" "${runtime_dir}/internal" "${runtime_dir}/pkg"
for file in go.mod go.sum Dockerfile public.pem; do
  printf 'fixture\n' > "${runtime_dir}/${file}"
done
printf 'stale entry\n' > "${runtime_dir}/cmd/plugin/static/main.js"
printf 'must not ship\n' > "${runtime_dir}/.env"
jq --arg runtime "${runtime_dir#${ROOT_DIR}/}" \
  '.plugins["rainbond-test"].distribution = "enterprise" |
   .plugins["rainbond-test"].frontend.runtime_directory = $runtime' "${catalog}" > "${catalog}.new"
mv "${catalog}.new" "${catalog}"
# The runtime path must be owned by the plugin, as in a real catalog entry.
mkdir -p "${ROOT_DIR}/rainbond-test"
mv "${runtime_dir}" "${ROOT_DIR}/rainbond-test/runtime-test-$$"
trap 'rm -rf "${TEMP_DIR}" "${ROOT_DIR}/rainbond-test/runtime-test-$$"; rmdir "${ROOT_DIR}/rainbond-test" 2>/dev/null || true' EXIT
jq --arg runtime "rainbond-test/runtime-test-$$" \
  '.plugins["rainbond-test"].frontend.runtime_directory = $runtime' "${catalog}" > "${catalog}.new"
mv "${catalog}.new" "${catalog}"
PATH="${fake_bin}:${PATH}" FAKE_YARN_LOG="${call_log}" PLUGIN_CATALOG="${catalog}" \
  "${BUILD_SCRIPT}" --plugin rainbond-test --image-tag test-2 --commit deadbeef \
    --request-id request-bundled --destination "${TEMP_DIR}/bundled"
cmp "${project_dir}/dist/main.js" "${TEMP_DIR}/bundled/cmd/plugin/static/main.js" \
  || fail "bundled runtime received stale frontend code"
[[ ! -e "${TEMP_DIR}/bundled/.env" ]] || fail "runtime credentials were packaged"
[[ "$(cat "${TEMP_DIR}/bundled/build-version")" == "test-2" ]] || fail "runtime version was lost"
[[ -f "${TEMP_DIR}/bundled/Dockerfile" && -d "${TEMP_DIR}/bundled/internal" ]] || fail "runtime sources missing"

printf 'build_frontend_test: passed\n'
