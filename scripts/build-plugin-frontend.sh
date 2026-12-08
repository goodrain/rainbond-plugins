#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RESOLVER="${ROOT_DIR}/scripts/resolve-plugin-frontend.sh"
PACKAGER="${ROOT_DIR}/scripts/package-plugin-frontend.sh"

fail() {
  printf 'build-plugin-frontend: %s\n' "$1" >&2
  exit 1
}

plugin_key=""
image_tag=""
commit_sha=""
destination_dir=""
request_id=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plugin)
      plugin_key="${2:-}"
      shift 2
      ;;
    --image-tag)
      image_tag="${2:-}"
      shift 2
      ;;
    --commit)
      commit_sha="${2:-}"
      shift 2
      ;;
    --destination)
      destination_dir="${2:-}"
      shift 2
      ;;
    --request-id)
      request_id="${2:-}"
      shift 2
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[[ -n "${plugin_key}" ]] || fail "--plugin is required"
[[ -n "${destination_dir}" ]] || fail "--destination is required"

resolved="$("${RESOLVER}" "${plugin_key}" "${image_tag}" "${commit_sha}" "${request_id}")"
frontend_dir="$(jq -r '.frontend.directory' <<<"${resolved}")"
package_manager="$(jq -r '.frontend.package_manager' <<<"${resolved}")"
output_dir="$(jq -r '.frontend.output_dir' <<<"${resolved}")"
frontend_type="$(jq -r '.frontend.type' <<<"${resolved}")"
plugin_id="$(jq -r '.plugin_id' <<<"${resolved}")"
# Enterprise plugin-js frontends ship behind the license server unless the
# catalog opts out with frontend.license: false.
license="$(jq -r 'if .frontend.license != null then .frontend.license
  else (.distribution == "enterprise" and (.frontend.type // "plugin-js") == "plugin-js") end' <<<"${resolved}")"
resolved_tag="$(jq -r '.image_tag' <<<"${resolved}")"
resolved_request_id="$(jq -r '.request_id' <<<"${resolved}")"

project_dir="${ROOT_DIR}/${frontend_dir}"
runtime_directory="$(jq -r '.frontend.runtime_directory // empty' <<<"${resolved}")"
backend_url="$(jq -r '.frontend.backend_url // empty' <<<"${resolved}")"
proxy_args=()
if [[ -n "${backend_url}" ]]; then
  proxy_args=(--backend-url "${backend_url}")
fi
runtime_args=()
if [[ -n "${runtime_directory}" ]]; then
  [[ "${runtime_directory}" == "${plugin_id}/"* && "/${runtime_directory}/" != *"/../"* ]] \
    || fail "invalid bundled runtime directory"
  runtime_args=(--runtime-source "${ROOT_DIR}/${runtime_directory}")
fi
artifact_dir="${project_dir}/${output_dir}"
[[ -d "${project_dir}" ]] || fail "frontend directory not found: ${frontend_dir}"

case "${package_manager}" in
  yarn)
    (
      cd "${project_dir}"
      # Plugin frontends use Husky's prepare hook for local development. CI does
      # not install repository hooks, and dependency lifecycle scripts are not
      # needed to produce these Webpack bundles.
      yarn install --frozen-lockfile --ignore-scripts
      yarn build
    )
    ;;
  npm)
    (
      cd "${project_dir}"
      HUSKY=0 npm ci
      npm run build
    )
    ;;
  *)
    fail "unsupported package manager: ${package_manager}"
    ;;
esac

[[ -d "${artifact_dir}" ]] || fail "frontend build output not found: ${frontend_dir}/${output_dir}"

"${PACKAGER}" \
  --plugin-id "${plugin_id}" \
  --type "${frontend_type}" \
  --source "${artifact_dir}" \
  --destination "${destination_dir}" \
  --version "${resolved_tag}" \
  --commit "${commit_sha}" \
  --request-id "${resolved_request_id}" \
  --license "${license}" \
  ${runtime_args[@]+"${runtime_args[@]}"} \
  ${proxy_args[@]+"${proxy_args[@]}"}
