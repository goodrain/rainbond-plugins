#!/usr/bin/env bash
# Start a packaged plugin frontend image and check that it serves the plugin
# entry. Usage: smoke-frontend-image.sh <image> [entry-path]
# entry-path defaults to /static/main.js (plugin-js); use / for spa plugins.
# SMOKE_PLATFORM (e.g. linux/arm64) runs that platform variant of the image.
# License-gated images (enterprise plugins, entrypoint /bin/plugin) need a
# cluster license to serve anything, so they are checked with -check instead:
# the public key loads and the embedded main.js is present.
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

entrypoint="$(docker image inspect --format '{{json .Config.Entrypoint}}' "${image}")"
if [[ "${entrypoint}" == *'"/bin/plugin"'* ]]; then
  out="$(docker run --rm ${platform_args[@]+"${platform_args[@]}"} "${image}" -check)"
  echo "${out}"
  bytes="$(sed -n 's/.*main_js_bytes=\([0-9]*\).*/\1/p' <<<"${out}")"
  if [[ -z "${bytes}" || "${bytes}" -lt 100 ]]; then
    echo "smoke-frontend-image: embedded main.js is missing or too small" >&2
    exit 1
  fi
  if [[ "${out}" == *"plugin_id=rainbond-plugin-template "* ]]; then
    echo "smoke-frontend-image: plugin ID was not set at build time" >&2
    exit 1
  fi
  echo "smoke-frontend-image: ${image} is a license-gated plugin frontend"
  exit 0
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
