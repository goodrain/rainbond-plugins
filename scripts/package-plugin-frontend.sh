#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NGINX_CONFIG="${ROOT_DIR}/docker/plugin-frontend/nginx.conf"
DOCKERFILE="${ROOT_DIR}/docker/plugin-frontend/Dockerfile"
LICENSE_DIR="${ROOT_DIR}/docker/plugin-license"

fail() {
  printf 'package-plugin-frontend: %s\n' "$1" >&2
  exit 1
}

plugin_id=""
frontend_type=""
source_dir=""
destination_dir=""
version=""
commit_sha=""
request_id=""
license="false"
runtime_source=""
backend_url=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --plugin-id)
      plugin_id="${2:-}"
      shift 2
      ;;
    --type)
      frontend_type="${2:-}"
      shift 2
      ;;
    --source)
      source_dir="${2:-}"
      shift 2
      ;;
    --destination)
      destination_dir="${2:-}"
      shift 2
      ;;
    --version)
      version="${2:-}"
      shift 2
      ;;
    --commit)
      commit_sha="${2:-}"
      shift 2
      ;;
    --request-id)
      request_id="${2:-}"
      shift 2
      ;;
    --license)
      license="${2:-}"
      shift 2
      ;;
    --backend-url)
      backend_url="${2:-}"
      shift 2
      ;;
    --runtime-source)
      runtime_source="${2:-}"
      shift 2
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[[ "${plugin_id}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || fail "invalid plugin ID"
[[ "${frontend_type}" == "plugin-js" || "${frontend_type}" == "spa" ]] || fail "unsupported frontend type"
[[ -d "${source_dir}" ]] || fail "source directory not found: ${source_dir}"
[[ -n "${destination_dir}" && "${destination_dir}" != "/" && "${destination_dir}" != "." ]] || fail "unsafe destination"
[[ ! -e "${destination_dir}" ]] || fail "destination already exists: ${destination_dir}"
[[ "${version}" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || fail "invalid version"
[[ "${commit_sha}" =~ ^[0-9a-fA-F]{7,64}$ ]] || fail "invalid commit SHA"
[[ "${request_id}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] || fail "invalid request ID"
[[ "${license}" == "true" || "${license}" == "false" ]] || fail "--license must be true or false"
[[ "${license}" == "false" || "${frontend_type}" == "plugin-js" ]] || fail "license gate only supports plugin-js frontends"
[[ -z "${runtime_source}" || "${license}" == "true" ]] || fail "bundled runtime requires a license-gated frontend"
[[ -z "${backend_url}" || ( "${license}" == "true" && -z "${runtime_source}" ) ]] \
  || fail "backend proxy requires a license-gated frontend without a bundled runtime"
backend_pattern='^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$'
[[ -z "${backend_url}" || "${backend_url}" =~ ${backend_pattern} ]] \
  || fail "backend URL must be a fixed HTTP origin without credentials or a path"
[[ -f "${NGINX_CONFIG}" ]] || fail "nginx config not found: ${NGINX_CONFIG}"
[[ -f "${DOCKERFILE}" ]] || fail "Dockerfile not found: ${DOCKERFILE}"

write_build_metadata() {
  jq -n \
    --arg plugin_id "${plugin_id}" \
    --arg type "${frontend_type}" \
    --arg version "${version}" \
    --arg commit "${commit_sha}" \
    --arg request_id "${request_id}" \
    --argjson license "${license}" \
    '{plugin_id: $plugin_id, type: $type, version: $version, commit: $commit, request_id: $request_id, license: $license}' \
    > "${destination_dir}/build-metadata.json"
}

if [[ "${license}" == "true" ]]; then
  # Enterprise plugin: embed the single entry in the license server, which
  # serves it at /static/main.js only while the cluster license grants
  # this plugin ID. rbd-api proxies only that one file, as with nginx.
  [[ -f "${LICENSE_DIR}/Dockerfile" ]] || fail "license Dockerfile not found: ${LICENSE_DIR}/Dockerfile"
  entry_files=()
  while IFS= read -r entry_file; do
    entry_files+=("${entry_file}")
  done < <(find "${source_dir}" -maxdepth 1 -type f -name '*.js' ! -name '*.map' -print | sort)
  [[ "${#entry_files[@]}" -eq 1 ]] || fail "expected exactly one top-level JavaScript entry, found ${#entry_files[@]}"

  if [[ -n "${runtime_source}" ]]; then
    # Copy only runtime sources; never package local state, credentials or caches.
    for name in go.mod go.sum Dockerfile public.pem cmd internal pkg; do
      [[ -e "${runtime_source}/${name}" ]] || fail "bundled runtime is missing ${name}"
    done
    mkdir -p "${destination_dir}"
    for name in go.mod go.sum Dockerfile public.pem cmd internal pkg; do
      cp -R "${runtime_source}/${name}" "${destination_dir}/${name}"
    done
    cp "${entry_files[0]}" "${destination_dir}/cmd/plugin/static/main.js"
    printf '%s' "${version}" > "${destination_dir}/build-version"
    write_build_metadata
    printf 'Packaged %s frontend and Go runtime in %s\n' "${plugin_id}" "${destination_dir}"
    exit 0
  fi

  mkdir -p "${destination_dir}"
  cp -R "${LICENSE_DIR}/template" "${destination_dir}/template"
  cp "${LICENSE_DIR}/Dockerfile" "${destination_dir}/Dockerfile"
  cp "${entry_files[0]}" "${destination_dir}/main.js"
  printf '%s' "${backend_url}" > "${destination_dir}/backend-url"
  printf '%s' "${plugin_id}" > "${destination_dir}/plugin-id"
  printf '%s' "${version}" > "${destination_dir}/version"
  write_build_metadata
  printf 'Packaged %s frontend (license gate) in %s\n' "${plugin_id}" "${destination_dir}"
  exit 0
fi

mkdir -p "${destination_dir}/site"
cp -R "${source_dir}/." "${destination_dir}/site/"
cp "${NGINX_CONFIG}" "${destination_dir}/nginx.conf"
cp "${DOCKERFILE}" "${destination_dir}/Dockerfile"

if [[ "${frontend_type}" == "plugin-js" ]]; then
  entry_files=()
  while IFS= read -r entry_file; do
    entry_files+=("${entry_file}")
  done < <(find "${source_dir}" -maxdepth 1 -type f -name '*.js' ! -name '*.map' -print | sort)

  [[ "${#entry_files[@]}" -eq 1 ]] || fail "expected exactly one top-level JavaScript entry, found ${#entry_files[@]}"
  entry_file="${entry_files[0]}"

  if command -v sha256sum >/dev/null 2>&1; then
    digest="$(sha256sum "${entry_file}" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    digest="$(shasum -a 256 "${entry_file}" | awk '{print $1}')"
  else
    fail "sha256sum or shasum is required"
  fi

  short_digest="$(printf '%s' "${digest}" | cut -c1-16)"
  hashed_name="main.${short_digest}.js"
  entry_basename="$(basename "${entry_file}")"

  mkdir -p "${destination_dir}/site/static"
  rm -f "${destination_dir}/site/${entry_basename}" "${destination_dir}/site/static/main.js"
  cp "${entry_file}" "${destination_dir}/site/static/${hashed_name}"
  (
    cd "${destination_dir}/site/static"
    ln -s "${hashed_name}" main.js
  )

  jq -n \
    --arg plugin_id "${plugin_id}" \
    --arg type "${frontend_type}" \
    --arg version "${version}" \
    --arg commit "${commit_sha}" \
    --arg request_id "${request_id}" \
    --arg entry "${hashed_name}" \
    --arg sha256 "${digest}" \
    '{plugin_id: $plugin_id, type: $type, version: $version, commit: $commit, request_id: $request_id, entry: $entry, sha256: $sha256}' \
    > "${destination_dir}/site/static/manifest.json"
else
  [[ -f "${destination_dir}/site/index.html" ]] || fail "SPA output is missing index.html"
  jq -n \
    --arg plugin_id "${plugin_id}" \
    --arg type "${frontend_type}" \
    --arg version "${version}" \
    --arg commit "${commit_sha}" \
    --arg request_id "${request_id}" \
    '{plugin_id: $plugin_id, type: $type, version: $version, commit: $commit, request_id: $request_id}' \
    > "${destination_dir}/site/build-manifest.json"
fi

write_build_metadata

printf 'Packaged %s frontend in %s\n' "${plugin_id}" "${destination_dir}"
