#!/usr/bin/env bash
# Install LabX on ONE Ubuntu server (24.04 LTS recommended) with no internet access.
# Everything runs on this host: the database, the API, the UI, nginx, notebook kernels and jobs.
#
# Usage (as root, inside the unpacked bundle made by deploy/ubuntu/prepare-bundle.sh):
#   deploy/ubuntu/install-single-node.sh --domain labx.example.org [options]
#
# Options:
#   --domain NAME         host name users type in the browser (default: this host's FQDN)
#   --tls-cert FILE       PEM certificate chain; with --tls-key serves HTTPS and redirects HTTP
#   --tls-key FILE        PEM private key
#   --admin-user NAME     first administrator (default: admin)
#   --admin-email ADDR    (default: admin@<domain>)
#   --data-dir DIR        projects, jobs and notebook data (default: /srv/labx/data)
#   --prefix DIR          application directory (default: /opt/labx)
#   --db postgres|mysql   database for a new server (default: DB_TYPE in .env, or postgres)
#   --with-redis          also install Redis as the event relay (only for an active/standby API pair)
#   --apt system          use this machine's apt sources (a local mirror) instead of offline/debs
#
# Re-running it upgrades the application from a newer bundle and keeps .env, the database and the data.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
# shellcheck source=platform.sh
. "$UBU_DIR/platform.sh"

DOMAIN="$(hostname -f 2>/dev/null || hostname)"
TLS_CERT=""; TLS_KEY=""; ADMIN_USER=admin; ADMIN_EMAIL=""
DATA_DIR=/srv/labx/data; PREFIX=/opt/labx; WITH_REDIS=""; LABX_UID=""; LABX_GID=""; EXTRA_PKGS=""; DB_TYPE=""
usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --tls-cert) TLS_CERT="$2"; shift 2 ;;
    --tls-key) TLS_KEY="$2"; shift 2 ;;
    --admin-user) ADMIN_USER="$2"; shift 2 ;;
    --admin-email) ADMIN_EMAIL="$2"; shift 2 ;;
    --data-dir) DATA_DIR="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --db) DB_TYPE="$2"; shift 2 ;;
    --with-redis) WITH_REDIS=1; shift ;;
    --apt) APT_SOURCE="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "unknown option: $1" >&2; usage 1 ;;
  esac
done
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@$DOMAIN}"
if [ -n "$TLS_CERT$TLS_KEY" ]; then
  [ -f "$TLS_CERT" ] && [ -f "$TLS_KEY" ] || die "--tls-cert and --tls-key must both name existing files"
fi

need_root
detect_ubuntu
echo "${c_bold}LabX single-node install${c_off}: $DOMAIN, app in $PREFIX, data in $DATA_DIR"

install_platform
set_env "$ENV_FILE" COMPUTE_PROVIDER local

GPUS="$(gpu_count)"
if [ "$GPUS" -gt 0 ]; then
  step "GPUs"
  ok "$GPUS NVIDIA GPU(s) found. Give GPUs to grades in Admin -> Grades (Basic has 0)."
else
  info "No NVIDIA GPU detected (install the driver, then restart labx-api to use GPUs)."
fi

step "Starting LabX"
start_labx || true

echo
echo "${c_bold}LabX is installed:${c_off} $SCHEME://$DOMAIN"
[ -f "$CRED_FILE" ] && echo "  first administrator: see $CRED_FILE"
echo "  configuration:       $ENV_FILE"
echo "  logs:                journalctl -u labx-api -f   |   journalctl -u labx-web -f"
echo "  language and theme:  Admin -> Settings (after logging in)"
print_warnings
