#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="${PROJECT_ROOT:-${ROOT_DIR}}"
UI_DIR="${UI_DIR:-${PROJECT_ROOT}/ui}"
BACKEND_DIR="${BACKEND_DIR:-${PROJECT_ROOT}/backend}"
STATIC_MAIN_JS="${STATIC_MAIN_JS:-${BACKEND_DIR}/cmd/plugin/static/main.js}"
IMAGE_TAG="${IMAGE_TAG:-registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0}"
EDITION="${EDITION:-enterprise}"
ARCH_MODE="${1:-amd}"

if [[ "${IMAGE_TAG}" == *:* ]]; then
  DEFAULT_VERSION="${IMAGE_TAG##*:}"
else
  DEFAULT_VERSION="dev"
fi
VERSION="${VERSION:-${DEFAULT_VERSION}}"

log() {
  printf '[rainbond-vm] %s\n' "$*"
}

usage() {
  cat <<'EOF'
usage: ./scripts/build-image.sh [amd|arm|all]

  amd  build linux/amd64 to local docker (default)
  arm  build linux/arm64 to local docker
  all  build and push linux/amd64,linux/arm64 multi-arch image
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'missing required command: %s\n' "$1" >&2
    exit 1
  fi
}

case "${ARCH_MODE}" in
  amd)
    PLATFORM="linux/amd64"
    OUTPUT_FLAG="--load"
    ;;
  arm)
    PLATFORM="linux/arm64"
    OUTPUT_FLAG="--load"
    ;;
  all)
    PLATFORM="linux/amd64,linux/arm64"
    OUTPUT_FLAG="--push"
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    printf 'unsupported architecture mode: %s\n' "${ARCH_MODE}" >&2
    usage >&2
    exit 1
    ;;
esac

if [[ ! -d "${UI_DIR}" ]]; then
  printf 'ui directory not found: %s\n' "${UI_DIR}" >&2
  exit 1
fi

if [[ ! -d "${BACKEND_DIR}" ]]; then
  printf 'backend directory not found: %s\n' "${BACKEND_DIR}" >&2
  exit 1
fi

require_command yarn
require_command docker

if [[ ! -d "${UI_DIR}/node_modules" ]]; then
  log "Installing UI dependencies"
  (
    cd "${UI_DIR}"
    yarn install --ignore-scripts
  )
fi

log "Building UI"
(
  cd "${UI_DIR}"
  yarn build
)

log "Refreshing embedded main.js"
mkdir -p "$(dirname "${STATIC_MAIN_JS}")"
LATEST_MAIN_JS="$(ls -1t "${UI_DIR}"/dist/main*.js 2>/dev/null | head -n1 || true)"
if [[ -z "${LATEST_MAIN_JS}" ]]; then
  printf 'built main.js not found under %s/dist\n' "${UI_DIR}" >&2
  exit 1
fi
cp "${LATEST_MAIN_JS}" "${STATIC_MAIN_JS}"

log "Building backend image ${IMAGE_TAG} (${ARCH_MODE})"
(
  cd "${BACKEND_DIR}"
  docker buildx build \
    --platform "${PLATFORM}" \
    --build-arg VERSION="${VERSION}" \
    --build-arg EDITION="${EDITION}" \
    -t "${IMAGE_TAG}" \
    "${OUTPUT_FLAG}" \
    .
)

log "Done"
