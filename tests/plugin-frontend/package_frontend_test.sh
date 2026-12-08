#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PACKAGER="${ROOT_DIR}/scripts/package-plugin-frontend.sh"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TEMP_DIR}"' EXIT

fail() {
  printf 'package_frontend_test: %s\n' "$1" >&2
  exit 1
}

[[ -x "${PACKAGER}" ]] || fail "packager is missing or not executable"

plugin_source="${TEMP_DIR}/plugin-source"
plugin_destination="${TEMP_DIR}/plugin-destination"
mkdir -p "${plugin_source}/img"
printf 'console.log("first build")\n' > "${plugin_source}/bundle.js"
printf '{"id":"test-plugin"}\n' > "${plugin_source}/pluginData.json"
printf 'asset\n' > "${plugin_source}/img/icon.txt"

"${PACKAGER}" \
  --plugin-id test-plugin \
  --type plugin-js \
  --source "${plugin_source}" \
  --destination "${plugin_destination}" \
  --version release-1 \
  --commit deadbeefcafebabefeedface \
  --request-id request-123

expected_hash="$(shasum -a 256 "${plugin_source}/bundle.js" | awk '{print substr($1, 1, 16)}')"
hashed_entry="${plugin_destination}/site/static/main.${expected_hash}.js"
[[ -f "${hashed_entry}" ]] || fail "hashed plugin entry was not created"
[[ -L "${plugin_destination}/site/static/main.js" ]] || fail "stable main.js must be a symlink"
[[ "$(readlink "${plugin_destination}/site/static/main.js")" == "main.${expected_hash}.js" ]] || fail "main.js points to the wrong entry"
[[ -f "${plugin_destination}/site/img/icon.txt" ]] || fail "plugin assets were not copied"
[[ ! -e "${plugin_destination}/site/bundle.js" ]] || fail "unnormalized entry must not remain at site root"
[[ "$(jq -r '.entry' "${plugin_destination}/site/static/manifest.json")" == "main.${expected_hash}.js" ]] || fail "manifest entry is wrong"
[[ "$(jq -r '.sha256' "${plugin_destination}/site/static/manifest.json" | cut -c1-16)" == "${expected_hash}" ]] || fail "manifest digest is wrong"
[[ "$(jq -r '.request_id' "${plugin_destination}/site/static/manifest.json")" == "request-123" ]] || fail "manifest request ID is wrong"
[[ -f "${plugin_destination}/nginx.conf" ]] || fail "nginx config was not staged"
[[ -f "${plugin_destination}/Dockerfile" ]] || fail "Dockerfile was not staged"
rg -q 'rm -f /docker-entrypoint.d/10-listen-on-ipv6-by-default\.sh' \
  "${plugin_destination}/Dockerfile" || \
  fail "packaged image must skip the redundant nginx IPv6 checksum hook"
rg -q 'location ~ "\^/static/main\\\.\[0-9a-f\]\{16\}\\\.js\$" \{' \
  "${plugin_destination}/nginx.conf" || \
  fail "hashed entry regex must be quoted for nginx brace quantifiers"

second_source="${TEMP_DIR}/second-source"
second_destination="${TEMP_DIR}/second-destination"
mkdir -p "${second_source}"
printf 'console.log("second build")\n' > "${second_source}/bundle.js"
"${PACKAGER}" \
  --plugin-id test-plugin \
  --type plugin-js \
  --source "${second_source}" \
  --destination "${second_destination}" \
  --version release-2 \
  --commit feedface \
  --request-id request-456
second_entry="$(basename "$(find "${second_destination}/site/static" -name 'main.*.js' -type f)")"
[[ "${second_entry}" != "main.${expected_hash}.js" ]] || fail "content changes must change the entry filename"

ambiguous_source="${TEMP_DIR}/ambiguous-source"
mkdir -p "${ambiguous_source}"
printf 'one\n' > "${ambiguous_source}/one.js"
printf 'two\n' > "${ambiguous_source}/two.js"
if "${PACKAGER}" \
  --plugin-id test-plugin \
  --type plugin-js \
  --source "${ambiguous_source}" \
  --destination "${TEMP_DIR}/ambiguous-destination" \
  --version release-1 \
  --commit deadbeef \
  --request-id request-123 >/dev/null 2>&1
then
  fail "ambiguous plugin entry was accepted"
fi

spa_source="${TEMP_DIR}/spa-source"
spa_destination="${TEMP_DIR}/spa-destination"
mkdir -p "${spa_source}/assets"
printf '<div id="root"></div>\n' > "${spa_source}/index.html"
printf 'app\n' > "${spa_source}/assets/app.123.js"
"${PACKAGER}" \
  --plugin-id test-spa \
  --type spa \
  --source "${spa_source}" \
  --destination "${spa_destination}" \
  --version release-1 \
  --commit deadbeef \
  --request-id request-spa
[[ -f "${spa_destination}/site/index.html" ]] || fail "SPA index was not copied"
[[ -f "${spa_destination}/site/assets/app.123.js" ]] || fail "SPA assets were not copied"
[[ "$(jq -r '.type' "${spa_destination}/site/build-manifest.json")" == "spa" ]] || fail "SPA manifest is wrong"

license_destination="${TEMP_DIR}/license-destination"
"${PACKAGER}" \
  --plugin-id test-enterprise \
  --type plugin-js \
  --source "${plugin_source}" \
  --destination "${license_destination}" \
  --version v1.2.3 \
  --commit deadbeef \
  --request-id request-license \
  --license true
cmp -s "${plugin_source}/bundle.js" "${license_destination}/main.js" || fail "license image must embed the bundle as main.js"
[[ "$(cat "${license_destination}/plugin-id")" == "test-enterprise" ]] || fail "license image plugin ID is wrong"
[[ "$(cat "${license_destination}/version")" == "v1.2.3" ]] || fail "license image version is wrong"
[[ -f "${license_destination}/template/go.mod" ]] || fail "license template was not staged"
[[ -f "${license_destination}/template/public.pem" ]] || fail "license public key was not staged"
rg -q 'main.PluginID=' "${license_destination}/Dockerfile" || fail "license Dockerfile must set the plugin ID"
[[ ! -e "${license_destination}/site" ]] || fail "license image must not stage an nginx site"
[[ -f "${license_destination}/backend-url" && ! -s "${license_destination}/backend-url" ]] \
  || fail "a non-proxy frontend must package an empty backend URL"
[[ "$(jq -r '.license' "${license_destination}/build-metadata.json")" == "true" ]] || fail "build metadata must record the license gate"

if "${PACKAGER}" \
  --plugin-id test-spa \
  --type spa \
  --source "${spa_source}" \
  --destination "${TEMP_DIR}/license-spa" \
  --version release-1 \
  --commit deadbeef \
  --request-id request-spa \
  --license true >/dev/null 2>&1
then
  fail "license gate must reject spa frontends"
fi

if "${PACKAGER}" \
  --plugin-id test-plugin --type plugin-js --source "${plugin_source}" \
  --destination "${TEMP_DIR}/unlicensed-proxy" --version test-1 --commit deadbeef \
  --request-id request-proxy --backend-url http://api-backend:8080 >/dev/null 2>&1
then
  fail "a backend proxy without a license gate was accepted"
fi

printf 'package_frontend_test: passed\n'
