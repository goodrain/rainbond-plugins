#!/usr/bin/env bash
set -euo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

for test_file in \
  "${TEST_DIR}/catalog_test.sh" \
  "${TEST_DIR}/resolve_plugin_test.sh" \
  "${TEST_DIR}/package_frontend_test.sh" \
  "${TEST_DIR}/build_frontend_test.sh" \
  "${TEST_DIR}/register_plugin_test.py" \
  "${TEST_DIR}/workflow_test.sh"
do
  printf 'Running %s\n' "$(basename "${test_file}")"
  case "${test_file}" in
    *.py) python3 "${test_file}" ;;
    *) bash "${test_file}" ;;
  esac
done

printf 'All plugin frontend tests passed.\n'
