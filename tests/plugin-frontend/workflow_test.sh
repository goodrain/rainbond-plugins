#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKFLOW="${ROOT_DIR}/.github/workflows/build-plugin-frontend.yml"
CATALOG="${ROOT_DIR}/build/plugin-catalog.json"

fail() {
  printf 'workflow_test: %s\n' "$1" >&2
  exit 1
}

[[ -f "${WORKFLOW}" ]] || fail "workflow is missing"
rg -q '^  workflow_dispatch:' "${WORKFLOW}" || fail "workflow_dispatch trigger is missing"
rg -q '^  repository_dispatch:' "${WORKFLOW}" || fail "repository_dispatch trigger is missing"
rg -q 'types: \[build-plugin-frontend\]' "${WORKFLOW}" || fail "repository_dispatch event type is wrong"
rg -q 'client_payload.request_id' "${WORKFLOW}" || fail "remote request correlation is missing"
rg -q '^permissions:$' "${WORKFLOW}" || fail "explicit permissions are missing"
rg -q '^  contents: read$' "${WORKFLOW}" || fail "workflow permissions are too broad or incomplete"
rg -q 'linux/amd64,linux/arm64' "${WORKFLOW}" || fail "multi-architecture build is missing"

workflow_options="$(
  sed -n '/BEGIN PLUGIN OPTIONS/,/END PLUGIN OPTIONS/p' "${WORKFLOW}" \
    | sed -n 's/^[[:space:]]*- \(rainbond-[a-z0-9-]*\)$/\1/p' \
    | sort
)"
catalog_options="$(
  jq -r '.plugins | to_entries[] | select(.value.frontend.enabled == true) | .key' "${CATALOG}" \
    | sort
)"
[[ "${workflow_options}" == "${catalog_options}" ]] || fail "workflow choices do not match enabled catalog frontends"

if rg -n -i '(password|token|app.?key):[[:space:]]+[^$<{]' "${WORKFLOW}"; then
  fail "workflow appears to contain a hardcoded credential"
fi

printf 'workflow_test: passed\n'
