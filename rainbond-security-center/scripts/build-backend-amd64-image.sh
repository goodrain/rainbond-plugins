#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="${ROOT_DIR}/backend"

IMAGE_TAG="${IMAGE_TAG:-registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:rainbond-security-center}"
PLATFORM="${PLATFORM:-linux/amd64}"
VERSION="${VERSION:-rainbond-security-center}"
EDITION="${EDITION:-free}"
PUSH_FLAG="${PUSH_FLAG:---push}"
SKIP_UI_BUILD="${SKIP_UI_BUILD:-false}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing required command: $1" >&2
    exit 1
  fi
}

require_command docker

if [[ "${SKIP_UI_BUILD}" != "true" ]]; then
  require_command yarn
  "${ROOT_DIR}/scripts/build-ui.sh"
fi

FRONTEND_BUNDLE_COUNT="$(find "${BACKEND_DIR}/cmd/plugin/static" -maxdepth 1 -name '*.js' -print | wc -l | tr -d ' ')"
if [[ "${FRONTEND_BUNDLE_COUNT}" -eq 0 ]]; then
  echo "missing frontend bundle in ${BACKEND_DIR}/cmd/plugin/static" >&2
  echo "run scripts/build-ui.sh first or set SKIP_UI_BUILD=false" >&2
  exit 1
fi
if [[ "${FRONTEND_BUNDLE_COUNT}" -ne 1 ]]; then
  printf 'expected exactly one frontend bundle, got %s:\n' "${FRONTEND_BUNDLE_COUNT}" >&2
  find "${BACKEND_DIR}/cmd/plugin/static" -maxdepth 1 -name '*.js' -print | sort >&2
  exit 1
fi

cd "${BACKEND_DIR}"

docker buildx build \
  --platform "${PLATFORM}" \
  --build-arg VERSION="${VERSION}" \
  --build-arg EDITION="${EDITION}" \
  -t "${IMAGE_TAG}" \
  "${PUSH_FLAG}" \
  .

echo "built image: ${IMAGE_TAG} (${PLATFORM})"
