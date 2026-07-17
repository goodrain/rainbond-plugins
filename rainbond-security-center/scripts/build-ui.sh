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
cp "${MAIN_JS}" "${BACKEND_STATIC}/main.js"
gzip -n -9 -c "${MAIN_JS}" > "${BACKEND_STATIC}/main.js.gz"
echo "copied ${MAIN_JS} to ${BACKEND_STATIC}/main.js and ${BACKEND_STATIC}/main.js.gz"
