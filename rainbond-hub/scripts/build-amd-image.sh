#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UI_DIR="${ROOT_DIR}/ui"
BACKEND_DIR="${ROOT_DIR}/backend"

IMAGE_TAG="${IMAGE_TAG:-registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:hub}"
VERSION="${VERSION:-hub}"
PLATFORM="${PLATFORM:-linux/amd64}"
PUSH_FLAG="${PUSH_FLAG:---push}"

log() {
  printf '[rainbond-hub] %s\n' "$*"
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'missing required command: %s\n' "$1" >&2
    exit 1
  fi
}

require_command yarn
require_command docker

if [[ ! -d "${UI_DIR}" ]]; then
  printf 'ui directory not found: %s\n' "${UI_DIR}" >&2
  exit 1
fi

if [[ ! -d "${BACKEND_DIR}" ]]; then
  printf 'backend directory not found: %s\n' "${BACKEND_DIR}" >&2
  exit 1
fi

log "Building frontend bundle"
(
  cd "${UI_DIR}"
  yarn build
)

if [[ ! -f "${UI_DIR}/dist/main.js" ]]; then
  printf 'frontend bundle not found: %s\n' "${UI_DIR}/dist/main.js" >&2
  exit 1
fi

log "Frontend bundle ready: ${UI_DIR}/dist/main.js"
log "Building backend image ${IMAGE_TAG} (${PLATFORM})"
(
  cd "${BACKEND_DIR}"
  docker buildx build \
    --platform "${PLATFORM}" \
    --build-arg VERSION="${VERSION}" \
    -t "${IMAGE_TAG}" \
    "${PUSH_FLAG}" \
    .
)

log "Done"
