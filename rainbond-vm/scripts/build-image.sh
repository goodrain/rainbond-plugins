#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="${PROJECT_ROOT:-${ROOT_DIR}}"
BACKEND_DIR="${BACKEND_DIR:-${PROJECT_ROOT}/backend}"
IMAGE_TAG="${IMAGE_TAG:-registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:vm1.0}"
GOLANG_IMAGE="${GOLANG_IMAGE:-public.ecr.aws/docker/library/golang:1.24-alpine}"
ALPINE_IMAGE="${ALPINE_IMAGE:-public.ecr.aws/docker/library/alpine:3.19}"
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

if [[ ! -d "${BACKEND_DIR}" ]]; then
  printf 'backend directory not found: %s\n' "${BACKEND_DIR}" >&2
  exit 1
fi

require_command docker

log "Building backend image ${IMAGE_TAG} (${ARCH_MODE})"
log "Using base images: ${GOLANG_IMAGE}, ${ALPINE_IMAGE}"
(
  cd "${BACKEND_DIR}"
  docker buildx build \
    --platform "${PLATFORM}" \
    --build-arg VERSION="${VERSION}" \
    --build-arg GOLANG_IMAGE="${GOLANG_IMAGE}" \
    --build-arg ALPINE_IMAGE="${ALPINE_IMAGE}" \
    -t "${IMAGE_TAG}" \
    "${OUTPUT_FLAG}" \
    .
)

log "Done"
