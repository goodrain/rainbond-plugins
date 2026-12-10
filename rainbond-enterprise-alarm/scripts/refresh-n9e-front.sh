#!/usr/bin/env bash
# Rebuild the alarm web UI (web/) and embed it into N9e (n9e/front/statik).
# Production Docker builds regenerate this automatically. Do not commit generated archives.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

(cd "${ROOT}/web" && npm ci && npm run build)
GOBIN="$(mktemp -d)"
GOBIN="${GOBIN}" go install github.com/rakyll/statik@v0.1.7
"${GOBIN}/statik" -f -src="${ROOT}/web/pub" -dest="${ROOT}/n9e/front"
gofmt -w "${ROOT}/n9e/front/statik/statik.go"
echo "embedded web/pub into n9e/front/statik for local checks; do not commit the generated archive"
