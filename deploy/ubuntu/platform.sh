#!/usr/bin/env bash
# The LabX web platform on one Ubuntu host: PostgreSQL, the API and UI, nginx, the sandbox and limits.
# Sourced by install-single-node.sh and by install-cluster.sh (control role). Inputs (globals):
#   PREFIX DOMAIN DATA_DIR TLS_CERT TLS_KEY ADMIN_USER ADMIN_EMAIL WITH_REDIS LABX_UID LABX_GID EXTRA_PKGS
# Output: ENV_FILE, SCHEME, CRED_FILE

install_platform() {
  ENV_FILE="$PREFIX/backend/.env"
  CRED_FILE=/root/labx-credentials.txt
  SCHEME=http; [ -n "$TLS_CERT" ] && SCHEME=https

  setup_apt
  step "Operating-system packages"
  # shellcheck disable=SC2086
  apt_install bubblewrap python3.12 python3.12-venv apparmor util-linux curl ca-certificates sudo \
    postgresql nginx git "$(polkit_pkg)" ${WITH_REDIS:+redis-server} ${EXTRA_PKGS:-}
  command -v python3.12 >/dev/null || die "python3.12 is not installed"
  python3.12 -c 'import venv, ensurepip' 2>/dev/null || die "python3.12 has no venv/ensurepip (package python3.12-venv)"

  step "Service account"
  ensure_labx_user "${LABX_UID:-}" "${LABX_GID:-}"

  step "LabX application (scripts/install-offline.sh)"
  for d in npm-cache node wheels; do [ -d "$BUNDLE/offline/$d" ] || die "offline/$d is missing: build the bundle with deploy/ubuntu/prepare-bundle.sh"; done
  LABX_INSTALLER=ubuntu PREFIX="$PREFIX" "$BUNDLE/scripts/install-offline.sh"

  step "Configuration ($ENV_FILE)"
  local db_pw admin_pw new_admin="" use_mysql=""
  # An administrator who moved LabX to MySQL (docs/DEPLOY.md §5) keeps those settings on upgrades
  case "$(get_env "$ENV_FILE" DB_TYPE)" in
    mysql) use_mysql=1 ;;
    "") case "$(get_env "$ENV_FILE" DATABASE_URL)" in mysql:*) use_mysql=1 ;; esac ;;
  esac
  db_pw="$(get_env "$ENV_FILE" DB_PASSWORD)"
  [ -z "$db_pw" ] || [ "$db_pw" = change-me ] && db_pw="$(rand 32)"
  admin_pw="$(get_env "$ENV_FILE" ADMIN_PASSWORD)"
  if [ -z "$admin_pw" ] || [ "$admin_pw" = admin12345 ]; then admin_pw="$(rand 20)"; new_admin=1; fi
  set_env "$ENV_FILE" PUBLIC_URL "$SCHEME://$DOMAIN"
  set_env "$ENV_FILE" HOST 127.0.0.1
  if [ -z "$use_mysql" ]; then
    set_env "$ENV_FILE" DB_HOST localhost
    set_env "$ENV_FILE" DB_USER labx
    set_env "$ENV_FILE" DB_NAME labx
    set_env "$ENV_FILE" DB_PASSWORD "$db_pw"
  fi
  set_env "$ENV_FILE" ADMIN_USERNAME "$ADMIN_USER"
  set_env "$ENV_FILE" ADMIN_PASSWORD "$admin_pw"
  set_env "$ENV_FILE" ADMIN_EMAIL "$ADMIN_EMAIL"
  set_env "$ENV_FILE" COOKIE_SECURE "$([ "$SCHEME" = https ] && echo true || echo false)"
  set_env "$ENV_FILE" DATA_DIR "$DATA_DIR"
  set_env "$ENV_FILE" GPU_SUPPORT auto
  command -v nvidia-smi >/dev/null && set_env "$ENV_FILE" NVIDIA_SMI "$(command -v nvidia-smi)"

  if [ -z "$use_mysql" ]; then
    step "PostgreSQL"
    ensure_database "$db_pw"
  else
    info "$ENV_FILE selects MySQL: database settings left as they are"
  fi

  step "Data directory $DATA_DIR"
  mkdir -p "$DATA_DIR"
  chown labx:labx "$DATA_DIR"
  chmod 750 "$DATA_DIR"

  step "User-code sandbox (bubblewrap)"
  enable_bwrap_userns
  if check_bwrap; then set_env "$ENV_FILE" SANDBOX bwrap; else set_env "$ENV_FILE" SANDBOX auto; fi

  step "CPU and RAM limits (systemd scopes)"
  enable_labx_scopes
  set_env "$ENV_FILE" LOCAL_LIMITS "$LIMITS_MODE"

  if [ -n "${WITH_REDIS:-}" ]; then
    step "Redis (event relay)"
    local redis_pw; redis_pw="$(get_env "$ENV_FILE" REDIS_URL | sed -n 's|^redis://:\([^@]*\)@.*|\1|p')"
    [ -n "$redis_pw" ] || redis_pw="$(rand 32)"
    sed -i -E "s|^#? *requirepass .*|requirepass $redis_pw|; s|^bind .*|bind 127.0.0.1 -::1|" /etc/redis/redis.conf
    grep -q '^requirepass ' /etc/redis/redis.conf || echo "requirepass $redis_pw" >> /etc/redis/redis.conf
    systemctl enable -q redis-server && systemctl restart redis-server
    set_env "$ENV_FILE" REDIS_URL "redis://:$redis_pw@127.0.0.1:6379"
  fi

  chown labx:labx "$ENV_FILE"
  chmod 600 "$ENV_FILE"

  step "nginx ($SCHEME://$DOMAIN)"
  write_nginx "$PREFIX" "$DOMAIN" "$TLS_CERT" "$TLS_KEY"
  if ufw_active; then
    ufw allow 80/tcp >/dev/null; [ "$SCHEME" = https ] && ufw allow 443/tcp >/dev/null
    info "ufw: opened port 80${TLS_CERT:+ and 443}"
  fi

  if [ -n "$new_admin" ]; then
    umask 077
    cat > "$CRED_FILE" <<EOF
LabX  $SCHEME://$DOMAIN
Administrator:  $ADMIN_USER
Password:       $admin_pw
(created on the API's first start; change it after logging in, then delete this file)
EOF
  fi
}
