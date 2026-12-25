#!/usr/bin/env bash
# Run ONCE on a machine WITH internet access (Linux x86_64 recommended; Node 20 and Python 3.12 on PATH).
# Collects everything LabX needs so the target server can be installed with no network:
#   offline/npm-cache/   npm packages for backend + frontend (incl. Linux SWC binaries for Next.js)
#   offline/node/        Node.js 20 Linux x64 runtime tarball
#   offline/wheels/      Python 3.12 manylinux wheels for the workspace interpreter (Jupyter kernel server, numpy, ...)
# Then copy the whole labx/ folder (or `tar czf labx-offline.tgz labx`) to the target.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OFF="$ROOT/offline"
NODE_VERSION="${NODE_VERSION:-20.18.1}"
PY_PLATFORM="${PY_PLATFORM:-manylinux2014_x86_64}"
mkdir -p "$OFF/npm-cache" "$OFF/node" "$OFF/wheels"

node -v | grep -q '^v20\.' || { echo "Node 20 is required (found $(node -v))"; exit 1; }

echo "==> npm packages -> offline/npm-cache"
for app in backend frontend; do
  (cd "$ROOT/$app" && npm ci --cache "$OFF/npm-cache" --prefer-online --no-audit --no-fund)
done
# Next.js native compiler for the target platforms (optional deps are only fetched for the current OS)
SWC_VERSION="$(node -p "require('$ROOT/frontend/node_modules/next/package.json').optionalDependencies['@next/swc-linux-x64-gnu']")"
for p in swc-linux-x64-gnu swc-linux-x64-musl swc-linux-arm64-gnu; do
  npm cache add "@next/$p@$SWC_VERSION" --cache "$OFF/npm-cache"
done

echo "==> Node.js $NODE_VERSION runtime -> offline/node"
NODE_TGZ="node-v$NODE_VERSION-linux-x64.tar.xz"
[ -f "$OFF/node/$NODE_TGZ" ] || curl -fL -o "$OFF/node/$NODE_TGZ" "https://nodejs.org/dist/v$NODE_VERSION/$NODE_TGZ"

echo "==> Python 3.12 wheels -> offline/wheels"
python3.12 -m pip download --dest "$OFF/wheels" \
  --only-binary=:all: --python-version 3.12 --implementation cp --abi cp312 \
  --platform "$PY_PLATFORM" --platform manylinux_2_17_x86_64 --platform manylinux_2_28_x86_64 \
  -r "$OFF/requirements-workspace.txt"

# Wheels for the other Python versions projects may use (PYTHON_VERSIONS on the server), e.g.
#   EXTRA_PYTHON_VERSIONS="3.11 3.13" ./scripts/prepare-offline.sh
for v in ${EXTRA_PYTHON_VERSIONS:-}; do
  echo "==> Python $v wheels -> offline/wheels"
  python3.12 -m pip download --dest "$OFF/wheels" \
    --only-binary=:all: --python-version "$v" --implementation cp --abi "cp${v/./}" \
    --platform "$PY_PLATFORM" --platform manylinux_2_17_x86_64 --platform manylinux_2_28_x86_64 \
    -r "$OFF/requirements-workspace.txt"
done

echo
echo "Done. Sizes:"; du -sh "$OFF"/npm-cache "$OFF"/node "$OFF"/wheels
echo "Optional: upload offline/wheels into the py-node-hub 'pypi' repository so users can pip install them too:"
echo "  twine upload --repository-url \$HUB_URL/python/pypi/legacy/ -u __token__ -p <key> offline/wheels/*"
