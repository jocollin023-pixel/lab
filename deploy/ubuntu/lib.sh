#!/usr/bin/env bash
# Shared helpers for the Ubuntu installers (sourced, not run).
# shellcheck disable=SC2034

UBU_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE="$(cd "$UBU_DIR/../.." && pwd)"

c_bold=$'\e[1m'; c_red=$'\e[31m'; c_yel=$'\e[33m'; c_grn=$'\e[32m'; c_off=$'\e[0m'
step() { echo; echo "${c_bold}==> $*${c_off}"; }
info() { echo "    $*"; }
warn() { echo "${c_yel}WARNING:${c_off} $*" >&2; WARNINGS+=("$*"); }
die()  { echo "${c_red}ERROR:${c_off} $*" >&2; exit 1; }
ok()   { echo "    ${c_grn}OK${c_off} $*"; }
WARNINGS=()

need_root() { [ "$(id -u)" = 0 ] || die "run as root (sudo $0 ...)"; }

# Sets OS_ID, OS_VERSION, OS_CODENAME and refuses anything but Ubuntu 22.04 / 24.04
detect_ubuntu() {
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="$ID"; OS_VERSION="$VERSION_ID"; OS_CODENAME="${VERSION_CODENAME:-}"
  [ "$OS_ID" = ubuntu ] || die "this installer is for Ubuntu (found $PRETTY_NAME). See docs/DEPLOY.md for other systems."
  case "$OS_VERSION" in
    24.04) ;;
    22.04) warn "Ubuntu 22.04: python3.12 is not in the stock archive (bundle it from the deadsnakes PPA), and its Slurm 21.08 has no cgroup v2 support. Ubuntu 24.04 is recommended." ;;
    *) warn "Ubuntu $OS_VERSION is not tested; 24.04 LTS is the supported release." ;;
  esac
}

# Package names that differ between releases
polkit_pkg() { if [ "$OS_VERSION" = 22.04 ]; then echo policykit-1; else echo polkitd; fi; }

# ---- offline apt repository -------------------------------------------------------------------------------
# The bundle's offline/debs/<codename>/ (made by prepare-bundle.sh) is a flat apt repository. When present it
# is the ONLY source apt uses, so no network is touched. Set APT_SOURCE=system to use the machine's own
# sources instead (for example a local Ubuntu mirror).
APT_SOURCE="${APT_SOURCE:-auto}"
APT_OPTS=(-o "DPkg::Lock::Timeout=300")      # a new server may still be running its first automatic upgrade
setup_apt() {
  local repo="$BUNDLE/offline/debs/$OS_CODENAME"
  if [ "$APT_SOURCE" != system ] && [ -f "$repo/Packages.gz" ]; then
    step "Offline apt repository: $repo"
    local list=/etc/apt/sources.list.d/labx-offline.list
    echo "deb [trusted=yes] file:$repo ./" > "$list"
    # Sandbox::User: the bundle is often under /root, which the _apt user cannot read
    APT_OPTS+=(-o "APT::Sandbox::User=root" -o "Dir::Etc::sourcelist=$list" -o "Dir::Etc::sourceparts=-" -o "APT::Get::List-Cleanup=0")
    apt-get "${APT_OPTS[@]}" update -qq
  elif [ "$APT_SOURCE" = offline ]; then
    die "no offline packages in $repo (run deploy/ubuntu/prepare-bundle.sh on a connected Ubuntu $OS_VERSION machine)"
  else
    step "Using the system's apt sources"
    apt-get update -qq || warn "apt-get update failed; continuing with the cached package lists"
  fi
}
apt_install() {
  DEBIAN_FRONTEND=noninteractive apt-get "${APT_OPTS[@]}" install -y --no-install-recommends "$@" ||
    die "apt could not install the packages above. Without internet access or a local mirror, build the bundle with deploy/ubuntu/prepare-bundle.sh"
}

# ---- .env editing ---------------------------------------------------------------------------------------------
# set_env FILE KEY VALUE: replaces "KEY=..." or a commented "# KEY=..." line, or appends one
set_env() {
  local f="$1" tmp
  tmp="$(mktemp)"
  K="$2" V="$3" awk '
    BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
    { if (!done && (index($0, k "=") == 1 || $0 ~ ("^# ?" k "="))) { print k "=" v; done = 1 } else print }
    END { if (!done) print k "=" v }' "$f" > "$tmp"
  cat "$tmp" > "$f"
  rm -f "$tmp"
}
get_env() { sed -n "s/^$2=//p" "$1" 2>/dev/null | tail -1; }
rand() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "${1:-32}"; }

# ---- labx account ------------------------------------------------------------------------------------------
# ensure_labx_user [UID GID]: on a cluster the account must have the same ids on every node (NFS ownership)
ensure_labx_user() {
  local uid="${1:-}" gid="${2:-}"
  if id labx >/dev/null 2>&1; then
    if [ -n "$uid" ] && [ "$(id -u labx)" != "$uid" ]; then
      die "user labx exists with uid $(id -u labx), but cluster.conf says LABX_UID=$uid. Make them equal on every node."
    fi
    return
  fi
  if [ -n "$gid" ]; then getent group labx >/dev/null || groupadd --system --gid "$gid" labx; fi
  useradd --system ${uid:+--uid "$uid"} ${gid:+--gid labx} --create-home --home-dir /var/lib/labx --shell /bin/bash labx
  info "created user labx ($(id labx))"
}

# ---- bubblewrap sandbox ---------------------------------------------------------------------------------------
# Ubuntu 23.10+ forbids unprivileged user namespaces through AppArmor. Grant them to /usr/bin/bwrap only.
enable_bwrap_userns() {
  local f=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
  if [ "$(cat "$f" 2>/dev/null || echo 0)" = 1 ] && ! grep -rqs 'profile .*/usr/bin/bwrap' /etc/apparmor.d/; then
    info "AppArmor restricts user namespaces: installing profile /etc/apparmor.d/labx-bwrap"
    cat > /etc/apparmor.d/labx-bwrap <<'EOF'
# LabX: let bubblewrap create the user namespaces of the user-code sandbox (Ubuntu 23.10+ restricts them).
abi <abi/4.0>,
include <tunables/global>

profile labx-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/labx-bwrap>
}
EOF
    apparmor_parser -r /etc/apparmor.d/labx-bwrap
  fi
}
check_bwrap() {
  if sudo -u labx bwrap --ro-bind / / --unshare-all true 2>/tmp/labx-bwrap.err; then
    ok "bubblewrap sandbox works for user labx"; return 0
  fi
  warn "bubblewrap does not work for user labx: $(cat /tmp/labx-bwrap.err). See docs/DEPLOY.md section 9."
  return 1
}

# ---- systemd scopes for CPU/RAM limits ------------------------------------------------------------------------
enable_labx_scopes() {
  mkdir -p /etc/polkit-1/rules.d
  cat > /etc/polkit-1/rules.d/50-labx.rules <<'EOF'
// LabX: the API (user labx) starts each job and kernel server in its own systemd scope with CPU/RAM limits.
polkit.addRule(function (action, subject) {
  if (action.id == "org.freedesktop.systemd1.manage-units" && subject.user == "labx") {
    return polkit.Result.YES;
  }
});
EOF
  if [ -d /etc/polkit-1/localauthority ]; then      # polkit 0.105 (Ubuntu 22.04) reads .pkla files only
    mkdir -p /etc/polkit-1/localauthority/50-local.d
    cat > /etc/polkit-1/localauthority/50-local.d/50-labx.pkla <<'EOF'
[LabX systemd scopes]
Identity=unix-user:labx
Action=org.freedesktop.systemd1.manage-units
ResultAny=yes
ResultInactive=yes
ResultActive=yes
EOF
  fi
  systemctl try-restart polkit.service 2>/dev/null || true
  sleep 1
  if sudo -u labx systemd-run --quiet --scope -p MemoryMax=100M true 2>/dev/null; then
    ok "user labx can create systemd scopes (LOCAL_LIMITS=systemd)"; LIMITS_MODE=systemd
  else
    warn "user labx cannot create systemd scopes; falling back to LOCAL_LIMITS=prlimit (no CPU limit). See docs/DEPLOY.md section 10."
    LIMITS_MODE=prlimit
  fi
}

# ---- firewall ---------------------------------------------------------------------------------------------------
ufw_active() { command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; }

# ---- GPU ----------------------------------------------------------------------------------------------------------
gpu_count() {
  command -v nvidia-smi >/dev/null || { echo 0; return; }
  nvidia-smi -L 2>/dev/null | grep -c '^GPU ' || true
}

# ---- nginx site ---------------------------------------------------------------------------------------------------
# write_nginx PREFIX DOMAIN [CERT KEY]
write_nginx() {
  local prefix="$1" domain="$2" cert="${3:-}" key="${4:-}" conf=/etc/nginx/conf.d/labx.conf
  cp "$prefix/deploy/nginx/labx.conf" "$conf"
  sed -i "s|^    server_name .*;|    server_name $domain;|" "$conf"
  if [ -n "$cert" ]; then
    install -d -m 750 /etc/labx/tls
    install -m 644 "$cert" /etc/labx/tls/fullchain.pem
    install -m 600 "$key" /etc/labx/tls/privkey.pem
    sed -i "s|^    listen 80;|    listen 443 ssl http2;\n    ssl_certificate     /etc/labx/tls/fullchain.pem;\n    ssl_certificate_key /etc/labx/tls/privkey.pem;\n    ssl_protocols TLSv1.2 TLSv1.3;|" "$conf"
    cat >> "$conf" <<EOF

server {
    listen 80;
    server_name $domain;
    return 301 https://\$host\$request_uri;
}
EOF
  fi
  # The stock "Welcome to nginx" site also claims port 80 as default_server
  if [ -L /etc/nginx/sites-enabled/default ] && [ "$(readlink -f /etc/nginx/sites-enabled/default)" = /etc/nginx/sites-available/default ]; then
    rm -f /etc/nginx/sites-enabled/default
    info "disabled the stock nginx default site (still in /etc/nginx/sites-available/default)"
  fi
  nginx -t -q || die "nginx rejected $conf"
  systemctl enable -q nginx
  systemctl reload-or-restart nginx
}

# ---- PostgreSQL ---------------------------------------------------------------------------------------------------
# ensure_database PASSWORD: creates (or re-passwords) role labx and database labx
ensure_database() {
  local pw="$1"
  systemctl enable -q --now postgresql
  for _ in $(seq 1 30); do sudo -u postgres psql -qAtc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  if [ "$(sudo -u postgres psql -qAtc "select 1 from pg_roles where rolname='labx'")" = 1 ]; then
    sudo -u postgres psql -q -c "ALTER ROLE labx LOGIN PASSWORD '$pw';"
  else
    sudo -u postgres psql -q -c "CREATE ROLE labx LOGIN PASSWORD '$pw';"
  fi
  if [ "$(sudo -u postgres psql -qAtc "select 1 from pg_database where datname='labx'")" != 1 ]; then
    sudo -u postgres psql -q -c "CREATE DATABASE labx OWNER labx ENCODING 'UTF8' TEMPLATE template0;"
    info "created database labx"
  fi
}

# ---- MySQL --------------------------------------------------------------------------------------------------------
# ensure_mysql_database PASSWORD: creates (or re-passwords) user labx and database labx
ensure_mysql_database() {
  local pw="$1" host
  systemctl enable -q --now mysql
  for _ in $(seq 1 30); do mysql -e 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  {
    echo "CREATE DATABASE IF NOT EXISTS labx CHARACTER SET utf8mb4;"
    # a connection to 127.0.0.1 only counts as 'localhost' when name resolution is on
    for host in localhost 127.0.0.1 ::1; do
      echo "CREATE USER IF NOT EXISTS 'labx'@'$host' IDENTIFIED BY '$pw';"
      echo "ALTER USER 'labx'@'$host' IDENTIFIED BY '$pw';"
      echo "GRANT ALL PRIVILEGES ON labx.* TO 'labx'@'$host';"
    done
  } | mysql || die "could not create the MySQL user and database labx (root must be able to run 'mysql' without a password)"
}

# ---- LabX services --------------------------------------------------------------------------------------------------
start_labx() {
  systemctl daemon-reload
  systemctl enable -q labx-api labx-web
  systemctl restart labx-api labx-web
  info "waiting for the API to answer..."
  for _ in $(seq 1 90); do
    curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1 && { ok "API is up"; return 0; }
    sleep 2
  done
  warn "the API did not answer within 3 minutes: journalctl -u labx-api -n 100"
  return 1
}

print_warnings() {
  [ ${#WARNINGS[@]} -eq 0 ] && return
  echo; echo "${c_yel}${c_bold}Warnings:${c_off}"
  for w in "${WARNINGS[@]}"; do echo "  - $w"; done
}
