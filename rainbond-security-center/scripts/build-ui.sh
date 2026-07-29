#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UI_DIR="${ROOT_DIR}/ui"
BACKEND_STATIC="${ROOT_DIR}/backend/cmd/plugin/static"

(
  cd "${UI_DIR}"
  rm -f dist/main*.js
  yarn build
)

mkdir -p "${BACKEND_STATIC}"
MAIN_JS_COUNT="$(find "${UI_DIR}/dist" -maxdepth 1 -name 'main*.js' -print | wc -l | tr -d ' ')"

if [[ "${MAIN_JS_COUNT}" -eq 0 ]]; then
  echo "frontend bundle not found in ${UI_DIR}/dist" >&2
  exit 1
fi

if [[ "${MAIN_JS_COUNT}" -ne 1 ]]; then
  printf 'expected exactly one frontend bundle, got %s:\n' "${MAIN_JS_COUNT}" >&2
  find "${UI_DIR}/dist" -maxdepth 1 -name 'main*.js' -print | sort >&2
  exit 1
fi

MAIN_JS="$(find "${UI_DIR}/dist" -maxdepth 1 -name 'main*.js' -print | sort)"
MAIN_JS_FILE="$(basename "${MAIN_JS}")"
if [[ "${MAIN_JS_FILE}" =~ ^main\.([[:alnum:]]+)\.js$ ]]; then
  STATIC_JS_FILE="${BASH_REMATCH[1]}.js"
else
  STATIC_JS_FILE="${MAIN_JS_FILE}"
fi

rm -f "${BACKEND_STATIC}"/*.js "${BACKEND_STATIC}"/*.js.gz
cp "${MAIN_JS}" "${BACKEND_STATIC}/${STATIC_JS_FILE}"
gzip -n -9 -c "${MAIN_JS}" > "${BACKEND_STATIC}/${STATIC_JS_FILE}.gz"

for manifest in \
  "${ROOT_DIR}/backend/deploy/rbdplugin.yaml" \
  "${ROOT_DIR}/backend/deploy/rbdplugin-free.yaml" \
  "${ROOT_DIR}/backend/deploy/rbdplugin-enterprise.yaml"
do
  perl -0pi -e "s#/static/[A-Za-z0-9._-]+\\.js#/static/${STATIC_JS_FILE}#g" "${manifest}"
done

echo "copied ${MAIN_JS} to ${BACKEND_STATIC}/${STATIC_JS_FILE} and ${BACKEND_STATIC}/${STATIC_JS_FILE}.gz"
