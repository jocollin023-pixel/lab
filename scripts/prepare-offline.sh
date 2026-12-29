#!/usr/bin/env bash
# Refresh offline/ (npm packages, Node.js, Python wheels). Needs internet access, Node 20 and Python 3.12.
# The work is done by prepare-offline.mjs, which also documents the options:
#   TARGETS=linux EXTRA_PYTHON_VERSIONS="3.11 3.13" ./scripts/prepare-offline.sh
set -euo pipefail
exec node "$(dirname "$0")/prepare-offline.mjs" "$@"
