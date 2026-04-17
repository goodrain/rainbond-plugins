#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT_UNDER_TEST="${ROOT_DIR}/scripts/build-image.sh"

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

fake_bin="${tmpdir}/bin"
mkdir -p "${fake_bin}"

cat > "${fake_bin}/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
echo "docker:${PWD}:$*" >> "${TEST_LOG}"
EOF

chmod +x "${fake_bin}/docker"

run_case() {
  local mode="$1"
  local expected_docker="$2"
  local case_name="${mode:-default}"
  local project_root="${tmpdir}/project-${case_name}"
  local backend_dir="${project_root}/backend"
  local log_file="${tmpdir}/commands-${case_name}.log"

  mkdir -p "${backend_dir}"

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

set +e
missing_output="${tmpdir}/missing-backend.out"
PATH="${fake_bin}:${PATH}" \
TEST_LOG="${tmpdir}/missing-backend.log" \
PROJECT_ROOT="${tmpdir}/project-missing-backend" \
IMAGE_TAG="registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0" \
bash "${SCRIPT_UNDER_TEST}" "amd" >"${missing_output}" 2>&1
status=$?
set -e

if [ "${status}" -eq 0 ]; then
  echo "expected missing backend directory to fail" >&2
  exit 1
fi

grep -F "backend directory not found" "${missing_output}" >/dev/null
