#!/usr/bin/env bash
# Start a packaged plugin frontend image and check that it serves the plugin
# entry. Usage: smoke-frontend-image.sh <image> [entry-path]
# entry-path defaults to /static/main.js (plugin-js); use / for spa plugins.
# SMOKE_PLATFORM (e.g. linux/arm64) runs that platform variant of the image.
set -euo pipefail

image="${1:?usage: smoke-frontend-image.sh <image> [entry-path]}"
entry="${2:-/static/main.js}"
name="plugin-frontend-smoke-$$"
port="${SMOKE_PORT:-18080}"

cleanup() {
  docker rm -f "${name}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

platform_args=()
if [[ -n "${SMOKE_PLATFORM:-}" ]]; then
  platform_args=(--platform "${SMOKE_PLATFORM}")
fi

docker run -d --name "${name}" ${platform_args[@]+"${platform_args[@]}"} -p "127.0.0.1:${port}:8080" "${image}" >/dev/null

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! curl -fsS "http://127.0.0.1:${port}/healthz" >/dev/null; then
  docker logs "${name}" >&2 || true
  echo "smoke-frontend-image: /healthz did not answer" >&2
  exit 1
fi

size="$(curl -fsS "http://127.0.0.1:${port}${entry}" | wc -c | tr -d ' ')"
if [[ "${size}" -lt 100 ]]; then
  echo "smoke-frontend-image: ${entry} is missing or too small (${size} bytes)" >&2
  exit 1
fi

echo "smoke-frontend-image: ${image} serves ${entry} (${size} bytes)"
