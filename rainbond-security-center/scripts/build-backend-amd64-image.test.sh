#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOCKERFILE="${ROOT_DIR}/backend/Dockerfile"
BUILD_SCRIPT="${ROOT_DIR}/scripts/build-backend-amd64-image.sh"

assert_contains() {
  local file="$1"
  local expected="$2"
  if ! grep -Fq -- "${expected}" "${file}"; then
    printf 'expected %s to contain: %s\n' "${file}" "${expected}" >&2
    exit 1
  fi
}

assert_contains "${DOCKERFILE}" 'ARG GO_IMAGE='
assert_contains "${DOCKERFILE}" 'FROM ${GO_IMAGE} AS builder'
assert_contains "${DOCKERFILE}" 'ARG RUNTIME_IMAGE='
assert_contains "${DOCKERFILE}" 'FROM ${RUNTIME_IMAGE}'
assert_contains "${DOCKERFILE}" 'ARG APK_REPOSITORY='
assert_contains "${DOCKERFILE}" 'ARG GOPROXY='

assert_contains "${BUILD_SCRIPT}" 'BASE_IMAGE_REGISTRY="${BASE_IMAGE_REGISTRY:-docker.m.daocloud.io}"'
assert_contains "${BUILD_SCRIPT}" 'PLATFORM="${PLATFORM:-linux/amd64,linux/arm64}"'
assert_contains "${BUILD_SCRIPT}" '--build-arg "GO_IMAGE=${GO_IMAGE}"'
assert_contains "${BUILD_SCRIPT}" '--build-arg "RUNTIME_IMAGE=${RUNTIME_IMAGE}"'
assert_contains "${BUILD_SCRIPT}" '--build-arg "APK_REPOSITORY=${APK_REPOSITORY}"'
assert_contains "${BUILD_SCRIPT}" '--build-arg "GOPROXY=${GOPROXY}"'
