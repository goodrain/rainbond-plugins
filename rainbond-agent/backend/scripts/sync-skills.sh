#!/usr/bin/env bash
# Compatibility entrypoint for the RainSkills vendor refresh. The Node sync
# command generates and validates the complete embedded profile before replacing
# skills-src/rainbond, so this path must not perform a separate raw rsync.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec node "${SCRIPT_DIR}/sync-rainbond-skills.mjs" "$@"
