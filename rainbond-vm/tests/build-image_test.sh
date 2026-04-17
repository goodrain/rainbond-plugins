#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT_UNDER_TEST="${ROOT_DIR}/scripts/build-image.sh"

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

fake_bin="${tmpdir}/bin"
mkdir -p "${fake_bin}"

cat > "${fake_bin}/yarn" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
echo "yarn:${PWD}:$*" >> "${TEST_LOG}"
if [ "${1:-}" = "install" ]; then
  mkdir -p node_modules
  exit 0
fi
if [ "${1:-}" = "build" ]; then
  mkdir -p dist
  printf 'new-main' > dist/main.testhash.js
  exit 0
fi
exit 0
EOF

cat > "${fake_bin}/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
echo "docker:${PWD}:$*" >> "${TEST_LOG}"
EOF

chmod +x "${fake_bin}/yarn" "${fake_bin}/docker"

run_case() {
  local mode="$1"
  local expected_docker="$2"
  local case_name="${mode:-default}"
  local project_root="${tmpdir}/project-${case_name}"
  local ui_dir="${project_root}/ui"
  local backend_dir="${project_root}/backend"
  local log_file="${tmpdir}/commands-${case_name}.log"

  mkdir -p "${ui_dir}" "${backend_dir}/cmd/plugin/static"
  printf 'old-main' > "${backend_dir}/cmd/plugin/static/main.js"

  if [ -z "${mode}" ]; then
    PATH="${fake_bin}:${PATH}" \
    TEST_LOG="${log_file}" \
    PROJECT_ROOT="${project_root}" \
    IMAGE_TAG="registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0" \
    bash "${SCRIPT_UNDER_TEST}"
  else
    PATH="${fake_bin}:${PATH}" \
    TEST_LOG="${log_file}" \
    PROJECT_ROOT="${project_root}" \
    IMAGE_TAG="registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0" \
    bash "${SCRIPT_UNDER_TEST}" "${mode}"
  fi

  if [ "$(cat "${backend_dir}/cmd/plugin/static/main.js")" != "new-main" ]; then
    echo "expected main.js to be replaced with the built asset for mode ${mode:-default}" >&2
    exit 1
  fi

  grep -F "yarn:${ui_dir}:install --ignore-scripts" "${log_file}" >/dev/null
  grep -F "yarn:${ui_dir}:build" "${log_file}" >/dev/null
  grep -F "${expected_docker}" "${log_file}" >/dev/null
}

run_case "" "docker:${tmpdir}/project-default/backend:buildx build --platform linux/amd64 --build-arg VERSION=vm1.0 --build-arg EDITION=enterprise -t registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0 --load ."
run_case "arm" "docker:${tmpdir}/project-arm/backend:buildx build --platform linux/arm64 --build-arg VERSION=vm1.0 --build-arg EDITION=enterprise -t registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0 --load ."
run_case "all" "docker:${tmpdir}/project-all/backend:buildx build --platform linux/amd64,linux/arm64 --build-arg VERSION=vm1.0 --build-arg EDITION=enterprise -t registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0 --push ."

set +e
invalid_output="${tmpdir}/invalid.out"
PATH="${fake_bin}:${PATH}" \
TEST_LOG="${tmpdir}/invalid.log" \
PROJECT_ROOT="${tmpdir}/project-invalid" \
IMAGE_TAG="registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0" \
bash "${SCRIPT_UNDER_TEST}" "weird" >"${invalid_output}" 2>&1
status=$?
set -e

if [ "${status}" -eq 0 ]; then
  echo "expected invalid mode to fail" >&2
  exit 1
fi

grep -F "unsupported architecture mode" "${invalid_output}" >/dev/null
