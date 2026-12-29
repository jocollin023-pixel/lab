#!/usr/bin/env bash
# Install LabX on an air-gapped Linux server from this repository: everything it needs is in offline/.
# Requirements already present on the server: PostgreSQL 14+, python3.12 (+ venv), git, nginx (optional: redis, slurm).
# Usage (as root):  PREFIX=/opt/labx bash scripts/install-offline.sh
# On Ubuntu, deploy/ubuntu/install-single-node.sh and install-cluster.sh run this and do the rest too.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
PREFIX="${PREFIX:-/opt/labx}"
OFF="$SRC/offline"
export NEXT_TELEMETRY_DISABLED=1 npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false

fail() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$OFF/npm/index.json" ] || fail "offline/npm is missing: run scripts/prepare-offline.sh on a machine with internet access"
NODE_TGZ="$(find "$OFF/node" -name 'node-v20.*-linux-x64.tar.xz' 2>/dev/null | sort -V | tail -1)"
[ -n "$NODE_TGZ" ] || fail "offline/node has no Linux runtime: run scripts/prepare-offline.sh on a machine with internet access"
# The exact versions resolved for Linux; older bundles only have the unpinned list
REQUIREMENTS="$OFF/wheels/requirements-linux-3.12.txt"
[ -f "$REQUIREMENTS" ] || REQUIREMENTS="$OFF/requirements-workspace.txt"

id labx >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/labx --shell /bin/bash labx
mkdir -p "$PREFIX"
if [ "$SRC" != "$PREFIX" ]; then
  # Files deleted in the new release must not be compiled again; .env and installed packages are not copied
  rm -rf "$PREFIX/backend/src" "$PREFIX/frontend/src"
  tar -C "$SRC" --exclude=node_modules --exclude=.next --exclude=backend/dist --exclude=.env -cf - \
    backend frontend scripts deploy | tar -C "$PREFIX" -xf -
fi

echo "==> Node.js runtime"
mkdir -p "$PREFIX/node" && tar -xJf "$NODE_TGZ" -C "$PREFIX/node" --strip-components=1
export PATH="$PREFIX/node/bin:$PATH"

echo "==> npm install (offline)"
for app in backend frontend; do
  node "$PREFIX/scripts/npm-install-offline.mjs" "$PREFIX/$app" "$OFF/npm"
  (cd "$PREFIX/$app" && npm run build)
done

echo "==> Python 3.12 workspace interpreter"
python3.12 -m venv "$PREFIX/python"
"$PREFIX/python/bin/pip" install --no-index --find-links "$OFF/wheels" -r "$REQUIREMENTS"

echo "==> Configuration"
if [ ! -f "$PREFIX/backend/.env" ]; then
  cp "$PREFIX/backend/.env.example" "$PREFIX/backend/.env"
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')"
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$SECRET|; s|^PYTHON_BIN=.*|PYTHON_BIN=$PREFIX/python/bin/python|; s|^JUPYTER_BIN=.*|JUPYTER_BIN=$PREFIX/python/bin/jupyter|; s|^# DATA_DIR=.*|DATA_DIR=/srv/labx/data|; s|^# LOCAL_LIMITS=systemd.*|LOCAL_LIMITS=systemd|" "$PREFIX/backend/.env"
  echo "   created $PREFIX/backend/.env  -> edit DB_* , ADMIN_PASSWORD, PUBLIC_URL, HUB_* now"
fi
mkdir -p /srv/labx/data && chown -R labx:labx /srv/labx "$PREFIX"

echo "==> systemd + nginx"
for unit in labx-api labx-web; do
  sed "s|/opt/labx|$PREFIX|g" "$PREFIX/deploy/systemd/$unit.service" > "/etc/systemd/system/$unit.service"
done
[ -d /etc/nginx/conf.d ] && cp -n "$PREFIX/deploy/nginx/labx.conf" /etc/nginx/conf.d/labx.conf || true
systemctl daemon-reload
# The Ubuntu installers (deploy/ubuntu/) do the remaining steps themselves
[ -n "${LABX_INSTALLER:-}" ] && exit 0
echo
echo "Next steps:"
echo "  1. createdb:  sudo -u postgres psql -c \"CREATE USER labx PASSWORD '...';\" -c \"CREATE DATABASE labx OWNER labx ENCODING 'UTF8' TEMPLATE template0;\""
echo "  2. edit $PREFIX/backend/.env"
echo "  3. systemctl enable --now labx-api labx-web && systemctl reload nginx"
