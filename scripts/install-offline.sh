#!/usr/bin/env bash
# Install LabX on an air-gapped Linux server from a folder prepared by scripts/prepare-offline.sh.
# Requirements already present on the server: PostgreSQL 14+, python3.12 (+ venv), git, nginx (optional: redis, slurm).
# Usage (as root):  PREFIX=/opt/labx ./scripts/install-offline.sh
# On Ubuntu, deploy/ubuntu/install-single-node.sh and install-cluster.sh run this and do the rest too.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
PREFIX="${PREFIX:-/opt/labx}"
OFF="$SRC/offline"
export NEXT_TELEMETRY_DISABLED=1 npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false

id labx >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/labx --shell /bin/bash labx
mkdir -p "$PREFIX"
if [ "$SRC" != "$PREFIX" ]; then
  cp -a "$SRC/backend" "$SRC/frontend" "$SRC/scripts" "$SRC/deploy" "$PREFIX/"
fi

echo "==> Node.js runtime"
NODE_TGZ="$(ls "$OFF"/node/node-v20.*-linux-x64.tar.xz | head -1)"
mkdir -p "$PREFIX/node" && tar -xJf "$NODE_TGZ" -C "$PREFIX/node" --strip-components=1
export PATH="$PREFIX/node/bin:$PATH"

echo "==> npm install (offline)"
for app in backend frontend; do
  (cd "$PREFIX/$app" && npm ci --offline --cache "$OFF/npm-cache" && npm run build)
done

echo "==> Python 3.12 workspace interpreter"
python3.12 -m venv "$PREFIX/python"
"$PREFIX/python/bin/pip" install --no-index --find-links "$OFF/wheels" -r "$OFF/requirements-workspace.txt"

echo "==> Configuration"
if [ ! -f "$PREFIX/backend/.env" ]; then
  cp "$PREFIX/backend/.env.example" "$PREFIX/backend/.env"
  SECRET="$(head -c 48 /dev/urandom | base64 | tr -d '\n/+=')"
  sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$SECRET|; s|^PYTHON_BIN=.*|PYTHON_BIN=$PREFIX/python/bin/python|; s|^JUPYTER_BIN=.*|JUPYTER_BIN=$PREFIX/python/bin/jupyter|; s|^# DATA_DIR=.*|DATA_DIR=/srv/labx/data|; s|^# LOCAL_LIMITS=systemd.*|LOCAL_LIMITS=systemd|" "$PREFIX/backend/.env"
  echo "   created $PREFIX/backend/.env  -> edit DB_* , ADMIN_PASSWORD, PUBLIC_URL, HUB_* now"
fi
mkdir -p /srv/labx/data && chown -R labx:labx /srv/labx "$PREFIX"

echo "==> systemd + nginx"
cp "$PREFIX/deploy/systemd/"*.service /etc/systemd/system/
[ -d /etc/nginx/conf.d ] && cp -n "$PREFIX/deploy/nginx/labx.conf" /etc/nginx/conf.d/labx.conf || true
systemctl daemon-reload
# The Ubuntu installers (deploy/ubuntu/) do the remaining steps themselves
[ -n "${LABX_INSTALLER:-}" ] && exit 0
echo
echo "Next steps:"
echo "  1. createdb:  sudo -u postgres psql -c \"CREATE USER labx PASSWORD '...';\" -c \"CREATE DATABASE labx OWNER labx ENCODING 'UTF8' TEMPLATE template0;\""
echo "  2. edit $PREFIX/backend/.env"
echo "  3. systemctl enable --now labx-api labx-web && systemctl reload nginx"
