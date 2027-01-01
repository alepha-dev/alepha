#!/bin/sh
#
# Bay installer: installs Bun, then Bay (the npm package @alepha/bay).
#
#   curl -sSL https://alepha.dev/bay/install.sh | sudo sh
#   curl -sSL https://alepha.dev/bay/install.sh \
#     | sudo LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
#
# 1. Checks the platform: linux x64, linux arm64 and macOS. A 32-bit ARM host
#    is refused: Bun has no build for it.
# 2. Refuses to run over a Go Bay (Bay 1.x), printing how to remove it. Its
#    data is never deleted here.
# 3. Installs the Bun this script pins, from Bun's GitHub release, checked
#    against that release's SHASUMS256.txt, into <prefix>/bun/<version>/.
# 4. Runs `bay install` with that Bun: the same code path as Bay's
#    self-upgrade. It installs @alepha/bay (latest, or BAY_VERSION) into
#    <prefix>/versions/<version>/ after checking its npm provenance (signed by
#    Alepha's release workflow), installs the Bun that version pins, writes the
#    shim and the service (a systemd unit, or a LaunchAgent on macOS), creates
#    the bay-control group as root, and starts Bay. Re-run on a machine whose
#    Bay is running, it asks that Bay to upgrade itself instead.
#
# config.json is never rewritten: LORE_URL and LORE_TOKEN, when given, set
# lore:url and lore:token, and BAY_INGRESS the ingress, and nothing else.
#
# Needs curl, unzip, and sha256sum or shasum.
#
# Environment:
#   BAY_VERSION       the exact version to install, x.y.z or x.y.z-latest.<n>
#                     (default: the last release)
#   BAY_USER=1        install the user-mode Bay (default as a non-root user)
#   BAY_SKIP_SERVICE=1
#                     write no service and start nothing: a container, or a
#                     test that runs Bay itself
#   BAY_PREFIX        install root (default /opt/bay, or ~/.local/share/bay)
#   BAY_SHIM          the launcher on PATH (default /usr/local/bin/bay, or
#                     ~/.local/bin/bay)
#   BAY_REGISTRY      an npm registry mirror (default registry.npmjs.org)
#   BAY_BUN_RELEASES  a mirror of github.com/oven-sh/bun/releases/download
#   HTTPS_PROXY       honoured by curl and by Bun
#   BAY_INGRESS=caddy public HTTPS on :80/:443 through a managed Caddy (ACME),
#                     for a Bay with no Lore link; needs BAY_ACME_EMAIL
#   BAY_ACME_EMAIL    the address the certificate authority writes to
#   BAY_ACME_CA       an ACME directory (default Let's Encrypt production;
#                     its staging directory for a first try)
#   LORE_URL, LORE_TOKEN
#                     link the machine to Lore (a token from Settings,
#                     Machines; a one-time enrolment token is traded for the
#                     machine's own on first start)
#
set -eu

# The Bun this installer starts from: package.json's bay.bun (a spec checks
# they agree). `bay install` then installs the one the chosen version pins.
BUN_VERSION="1.5.0"

die() {
  echo "install.sh: $*" >&2
  exit 1
}

[ -z "${LORE_ESTATE_SECRET:-}" ] \
  || die "LORE_ESTATE_SECRET is the Go Bay's enrolment secret. This Bay takes a machine token: create one in Lore (Settings, Machines) and pass LORE_TOKEN instead."

# --- platform --------------------------------------------------------------

OS="$(uname -s)"
ARCH="${BAY_ARCH:-$(uname -m)}"
case "$OS-$ARCH" in
  Linux-x86_64 | Linux-amd64) ASSET="bun-linux-x64-baseline" ;;
  Linux-aarch64 | Linux-arm64) ASSET="bun-linux-aarch64" ;;
  Darwin-arm64) ASSET="bun-darwin-aarch64" ;;
  Darwin-x86_64) ASSET="bun-darwin-x64" ;;
  *-armv6* | *-armv7* | *-arm)
    die "this is a 32-bit ARM host ($ARCH), and Bun has no build for it. On a Raspberry Pi, install a 64-bit OS (uname -m then says aarch64)."
    ;;
  *) die "$OS-$ARCH is not supported: Bay runs on linux x64, linux arm64 and macOS." ;;
esac

# --- mode and layout -------------------------------------------------------

USER_MODE="${BAY_USER:-}"
if [ "$(id -u)" != "0" ]; then
  USER_MODE=1
fi
if [ -n "$USER_MODE" ]; then
  PREFIX="${BAY_PREFIX:-$HOME/.local/share/bay}"
  USER_FLAG="--user"
else
  PREFIX="${BAY_PREFIX:-/opt/bay}"
  USER_FLAG=""
fi
export BAY_PREFIX="$PREFIX"

# A Go Bay keeps its binary at <prefix>/bin/bay. `bay install` checks its
# unit too; this check only saves downloading Bun first.
if [ -e "$PREFIX/bin/bay" ]; then
  die "a Go Bay is installed here ($PREFIX/bin/bay). Remove it first, keeping its data until its apps are redeployed from Lore:
  systemctl disable --now bay bay-agent    (with --user for a user install)
  rm -f $PREFIX/bin/bay /etc/systemd/system/bay.service
  rm -rf /etc/systemd/system/bay.service.d
  systemctl daemon-reload
then run this installer again."
fi

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v unzip >/dev/null 2>&1 || die "unzip is required (apt install unzip)"
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  die "sha256sum or shasum is required"
fi

# --- Bun -------------------------------------------------------------------

fetch_bun_asset() {
  curl -fsSL \
    --connect-timeout 15 \
    --speed-time 30 \
    --speed-limit 1024 \
    --retry 4 \
    --retry-delay 1 \
    --retry-connrefused \
    "$1" -o "$2"
}

RELEASES="${BAY_BUN_RELEASES:-https://github.com/oven-sh/bun/releases/download}"
BUN_DIR="$PREFIX/bun/$BUN_VERSION"
BUN="$BUN_DIR/bun"
if [ ! -x "$BUN" ]; then
  echo "==> Installing Bun $BUN_VERSION ($ASSET)"
  mkdir -p "$PREFIX/bun"
  WORK="$(mktemp -d "$PREFIX/bun/.download-XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  fetch_bun_asset "$RELEASES/bun-v$BUN_VERSION/SHASUMS256.txt" "$WORK/SHASUMS256.txt" \
    || die "could not download Bun $BUN_VERSION's SHASUMS256.txt"
  fetch_bun_asset "$RELEASES/bun-v$BUN_VERSION/$ASSET.zip" "$WORK/$ASSET.zip" \
    || die "could not download $ASSET.zip"
  EXPECTED="$(grep " $ASSET.zip\$" "$WORK/SHASUMS256.txt" | cut -d' ' -f1)"
  [ -n "$EXPECTED" ] || die "SHASUMS256.txt has no line for $ASSET.zip"
  ACTUAL="$(sha256 "$WORK/$ASSET.zip")"
  [ "$ACTUAL" = "$EXPECTED" ] \
    || die "$ASSET.zip does not match SHASUMS256.txt (got $ACTUAL, expected $EXPECTED): refusing it"
  unzip -q -o "$WORK/$ASSET.zip" -d "$WORK"
  chmod 755 "$WORK/$ASSET/bun"
  [ "$("$WORK/$ASSET/bun" --version)" = "$BUN_VERSION" ] \
    || die "the Bun in $ASSET.zip is not $BUN_VERSION"
  mkdir -p "$BUN_DIR"
  mv "$WORK/$ASSET/bun" "$BUN"
  rm -rf "$WORK"
  trap - EXIT
fi

# --- Bay -------------------------------------------------------------------

if [ -n "${BAY_REGISTRY:-}" ]; then
  # The trailing slash keeps a mirror's path: without it Bun drops it.
  export NPM_CONFIG_REGISTRY="${BAY_REGISTRY%/}/"
fi
PACKAGE="@alepha/bay@${BAY_VERSION:-latest}"
echo "==> Installing Bay ($PACKAGE)"
# shellcheck disable=SC2086
# --bun: run it with this Bun, whatever its shebang finds on PATH.
"$BUN" x --bun "$PACKAGE" install $USER_FLAG ${BAY_VERSION:+--version "$BAY_VERSION"} ${BAY_SKIP_SERVICE:+--skip-service}
