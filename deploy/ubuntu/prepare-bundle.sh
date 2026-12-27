#!/usr/bin/env bash
# Build the offline LabX bundle for Ubuntu. Run ONCE per release on an Ubuntu machine WITH internet access,
# of the SAME release as the servers (24.04 for 24.04 servers), fully updated. Root is not needed, but the
# machine needs: curl, python3.12 + python3.12-venv, dpkg-dev (sudo apt install curl python3.12-venv dpkg-dev).
#
#   deploy/ubuntu/prepare-bundle.sh            # everything: single node + cluster packages
#   ROLE=single deploy/ubuntu/prepare-bundle.sh  # skip Slurm/NFS packages
#
# Result: ../labx-offline-<codename>.tgz containing the repository plus
#   offline/npm-cache, offline/node, offline/wheels   (scripts/prepare-offline.sh)
#   offline/debs/<codename>/                          .deb packages with all dependencies + apt index
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
detect_ubuntu
ROLE="${ROLE:-all}"
NODE_VERSION="${NODE_VERSION:-20.18.1}"
OFF="$BUNDLE/offline"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for c in curl dpkg-scanpackages apt-get python3.12; do command -v "$c" >/dev/null || die "$c is missing (apt install curl dpkg-dev python3.12-venv)"; done

# ---- Node 20 and Python 3.12 for the npm/wheel download step ------------------------------------------------
step "Node.js $NODE_VERSION for the build machine"
mkdir -p "$OFF/node"
NODE_TGZ="node-v$NODE_VERSION-linux-x64.tar.xz"
[ -f "$OFF/node/$NODE_TGZ" ] || curl -fL -o "$OFF/node/$NODE_TGZ" "https://nodejs.org/dist/v$NODE_VERSION/$NODE_TGZ"
mkdir -p "$WORK/node" && tar -xJf "$OFF/node/$NODE_TGZ" -C "$WORK/node" --strip-components=1
python3.12 -m venv "$WORK/py"                       # pip without touching the system Python (PEP 668)
export PATH="$WORK/node/bin:$WORK/py/bin:$PATH"

step "npm packages, Node runtime and Python wheels (scripts/prepare-offline.sh)"
NODE_VERSION="$NODE_VERSION" "$BUNDLE/scripts/prepare-offline.sh"

# ---- Ubuntu packages ----------------------------------------------------------------------------------------------
BASE="bubblewrap python3.12 python3.12-venv apparmor util-linux curl ca-certificates sudo"
SINGLE="postgresql nginx git $(polkit_pkg) redis-server"
CLUSTER="slurmctld slurmd slurm-client munge nfs-kernel-server nfs-common"
PKGS="$BASE $SINGLE"
[ "$ROLE" = single ] || PKGS="$PKGS $CLUSTER"
PKGS="$PKGS ${EXTRA_DEBS:-}"                          # e.g. EXTRA_DEBS="nvidia-driver-550 nvidia-utils-550"

DEBS="$OFF/debs/$OS_CODENAME"
step "Ubuntu $OS_VERSION packages -> offline/debs/$OS_CODENAME"
mkdir -p "$DEBS"
missing=""
for p in $PKGS; do
  apt-cache policy "$p" 2>/dev/null | grep -q "Candidate: [^(]" || missing="$missing $p"
done
[ -z "$missing" ] || die "not available from this machine's apt sources:$missing (python3.12 on 22.04: add the deadsnakes PPA here first)"
# Full dependency closure (also packages already installed here: the server may be a minimal install)
apt-cache depends --recurse --no-recommends --no-suggests --no-conflicts --no-breaks --no-replaces --no-enhances \
  $PKGS | grep -E '^[a-zA-Z0-9]' | sort -u > "$WORK/closure"
: > "$WORK/real"
while read -r p; do
  # pure virtual packages have no candidate version; one of their providers is in the closure anyway
  [ -n "$(apt-cache policy "$p" 2>/dev/null | sed -n 's/^  Candidate: //p' | grep -v '(none)')" ] && echo "$p" >> "$WORK/real"
done < "$WORK/closure"
info "$(wc -l < "$WORK/real") packages"
(cd "$DEBS" && xargs -a "$WORK/real" apt-get download -qq)
(cd "$DEBS" && dpkg-scanpackages -m . /dev/null 2>/dev/null | gzip -9c > Packages.gz)
info "$(ls "$DEBS"/*.deb | wc -l) .deb files, $(du -sh "$DEBS" | cut -f1)"

# ---- archive ----------------------------------------------------------------------------------------------------------
OUT="$(dirname "$BUNDLE")/labx-offline-$OS_CODENAME.tgz"
step "Archive -> $OUT"
N="$(basename "$BUNDLE")"
tar czf "$OUT" -C "$(dirname "$BUNDLE")" \
  --exclude="$N/backend/node_modules" --exclude="$N/frontend/node_modules" --exclude="$N/frontend/.next" \
  --exclude="$N/backend/dist" --exclude="$N/.git" --exclude="$N/backend/.env" --exclude="$N/data" \
  --exclude="$N/backend/data" --exclude="$N/offline/*.tgz" \
  "$N"
ls -lh "$OUT"
echo
echo "Copy $(basename "$OUT") to the server(s), then as root:"
echo "  tar xzf $(basename "$OUT") && cd $(basename "$BUNDLE")"
echo "  single node:  deploy/ubuntu/install-single-node.sh --domain labx.example.org"
echo "  cluster:      see docs/DEPLOY-UBUNTU-CLUSTER.md"
print_warnings
