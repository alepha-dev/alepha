#!/bin/sh
#
# Bay installer -- https://alepha.dev/bay
#
#   curl -sSL https://alepha.dev/bay/install.sh | sh
#
# Installs Docker when it is missing (Bay runs every app in a container), then
# the `bay` binary and the directory layout described in INSTALL.md. By default
# it stops there: steps 3 to 5 of that guide (the systemd unit, the base
# domain, the ACME email, the deploy group) need decisions this script cannot
# make for you, and a `curl | sh` has no business putting a public reverse
# proxy on :80 and :443 without being asked.
#
# Setting LORE_URL and LORE_ESTATE_SECRET is that ask (#Q3135): a machine
# enrolled with Lore, in one line, for a server bought to be driven from Lore:
#
#   curl -sSL https://alepha.dev/bay/install.sh \
#     | sudo LORE_URL=https://lore.example.com LORE_ESTATE_SECRET=est_... sh
#
# LORE_ESTATE_SECRET may also be a one-time enrolment secret (`enr_...`, what
# `lore host provision` puts in cloud-init): `bay connector set` exchanges it
# for the host's own secret before storing anything.
#
# With both set, after the binary it writes the systemd unit INSTALL.md
# documents (unless one exists), starts it, waits for `bay serve` to write
# state.json and open its control socket, and runs `bay connector set`. The
# secret is never printed, and appears in `ps` only during that one call.
#
# Re-running it upgrades in place: the binary is replaced atomically and, if a
# `bay` service is already running, restarted. BAY_VERSION picks the version,
# an older one included.
#
# It also writes the handoff drop-in beside the unit (bay.service.d/
# handoff.conf): with it, `systemctl reload bay` and an upgrade started from
# Lore hand the listening sockets to the new process and refuse no connection.
# A host with no unit yet gets it; a host that already has one gets it with
# BAY_UPDATE_UNIT=yes.
#
# Environment:
#   BAY_VERSION   version to install (e.g. 0.34.0), or "latest" (default)
#   BAY_PREFIX    install root (default /opt/bay)
#   BAY_BIN_LINK  symlink to put on PATH (default /usr/local/bin/bay)
#   BAY_INSTALL_DOCKER  "no" to refuse installing Docker and stop instead
#                       (default "yes")
#   LORE_URL, LORE_ESTATE_SECRET
#                 both set: also start Bay under systemd and enrol it with
#                 that Lore host (the secret `lore host add` prints)
#   BAY_BASE_DOMAIN, BAY_ACME_EMAIL
#                 --base-domain and --acme-email for the unit written when
#                 enrolling (both optional)
#   BAY_UNIT      the unit written when enrolling
#                 (default /etc/systemd/system/bay.service)
#   BAY_SOCKET    the control socket the unit opens
#                 (default /run/bay/control.sock)
#   BAY_UPDATE_UNIT
#                 "yes" to write the handoff drop-in on a host that already
#                 has a unit (default "no": an existing unit is left alone)
#   BAY_USER
#                 "1" installs `bay agent` instead, which runs as you: it
#                 reports CPU, memory and disk to Lore, and runs Lore's agent
#                 jobs as you when the host's jobs are switched on in Lore.
#                 No root, no Docker, no deploys: it installs under the user's
#                 home (BAY_PREFIX defaults to ~/.local/share/bay, the link to
#                 ~/.local/bin/bay) with a systemd --user unit named `bay`,
#                 records this shell's PATH as the jobs' PATH, and enrols with
#                 LORE_URL and LORE_ESTATE_SECRET when both are set.
#                 BAY_MONITOR_ONLY=1 is the same, its name before.
#
set -eu

# Bay is released from the Alepha repository with the framework and Lore, one
# version and one GitHub release for all three (#Q2776): the release carries
# `bay-linux-amd64`, `bay-linux-arm64`, `bay-darwin-arm64`, `bay-darwin-amd64`
# (since #Q4641) and `SHA256SUMS`. 0.34.0 is the oldest
# release with a Bay binary; the ones before it came from a repository that no
# longer exists.
REPO="alepha-dev/alepha"
BAY_VERSION="${BAY_VERSION:-latest}"
USER_MODE="${BAY_USER:-${BAY_MONITOR_ONLY:-}}"
case "$(uname -s)" in
  Linux) OS="linux" ;;
  # A Mac runs Bay as the logged-in user only (#Q4641): monitor and jobs,
  # under a LaunchAgent; deploys stay Linux's.
  Darwin)
    OS="darwin"
    USER_MODE="1"
    ;;
  *) OS="" ;;
esac
if [ "$USER_MODE" = "1" ]; then
  # A support account's own files: nothing outside its home is touched.
  BAY_PREFIX="${BAY_PREFIX:-$HOME/.local/share/bay}"
  BAY_BIN_LINK="${BAY_BIN_LINK:-$HOME/.local/bin/bay}"
  USER_UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  BAY_UNIT="${BAY_UNIT:-$USER_UNITS/bay.service}"
fi
BAY_PREFIX="${BAY_PREFIX:-/opt/bay}"
BAY_BIN_LINK="${BAY_BIN_LINK:-/usr/local/bin/bay}"
BAY_UNIT="${BAY_UNIT:-/etc/systemd/system/bay.service}"
BAY_SOCKET="${BAY_SOCKET:-/run/bay/control.sock}"
LORE_URL="${LORE_URL:-}"
# LORE_ESTATE_SECRET keeps the word Lore used before #E147: Bay wire v1, set
# by `lore host provision` and by every command already pasted from Lore.
LORE_ESTATE_SECRET="${LORE_ESTATE_SECRET:-}"

die() {
  echo "bay-install: $*" >&2
  exit 1
}

# --- checks ----------------------------------------------------------------

# Enrolling takes both halves; one alone is a typo, caught before anything is
# installed. The secret is never echoed, here or below.
if [ -n "$LORE_URL" ] && [ -z "$LORE_ESTATE_SECRET" ]; then
  die "LORE_URL is set but LORE_ESTATE_SECRET is not: set both to enrol this machine, or neither."
fi
if [ -z "$LORE_URL" ] && [ -n "$LORE_ESTATE_SECRET" ]; then
  die "LORE_ESTATE_SECRET is set but LORE_URL is not: set both to enrol this machine, or neither."
fi

[ -n "$OS" ] || die "Bay runs on Linux and macOS only (this is $(uname -s)).
Build from source for other systems: https://github.com/$REPO/tree/main/bay"
[ "$OS" != "darwin" ] || [ "$(id -u)" != "0" ] || die "on macOS Bay installs as you, never as root: re-run it without sudo.
It runs jobs as the logged-in user, under a LaunchAgent; deploys stay on Linux."

case "$(uname -m)" in
  x86_64 | amd64) ARCH="amd64" ;;
  aarch64 | arm64) ARCH="arm64" ;;
  *) die "unsupported architecture $(uname -m). Bay ships amd64 and arm64 for Linux and macOS." ;;
esac

[ "$USER_MODE" = "1" ] || [ "$(id -u)" = "0" ] || die "this installer writes to $BAY_PREFIX and $BAY_BIN_LINK, so it needs root.
Re-run it as:  curl -sSL https://alepha.dev/bay/install.sh | sudo sh"

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL "$1" -o "$2"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -qO "$2" "$1"; }
else
  die "neither curl nor wget is available."
fi

# `sha256sum` on most distributions, `shasum` where coreutils is slim.
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  die "no sha256sum or shasum available, refusing to install an unverified binary."
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT INT TERM

# --- docker ----------------------------------------------------------------

# Bay supervises every app as a container, so a host without Docker can run
# nothing. Installed through Docker's own script (get.docker.com), which picks
# the right repository for the distribution and installs the Engine with the
# compose plugin, rather than a distribution package that is often years old.
# BAY_INSTALL_DOCKER=no stops instead, for a host whose Docker is managed by
# something else.
MIN_DOCKER_API="1.44"

# A monitor runs no app, so it needs no Docker (#Q4002).
if [ "$USER_MODE" != "1" ]; then

if ! command -v docker >/dev/null 2>&1; then
  [ "${BAY_INSTALL_DOCKER:-yes}" != "no" ] || die "Docker is not installed, and BAY_INSTALL_DOCKER=no.
Install Docker Engine 25 or newer with the compose plugin, then re-run this installer:
  https://docs.docker.com/engine/install/"
  echo "==> Installing Docker Engine (get.docker.com)"
  fetch "https://get.docker.com" "$TMP/get-docker.sh" || die "download failed: https://get.docker.com"
  sh "$TMP/get-docker.sh" || die "the Docker installer failed; see its output above."
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now docker >/dev/null 2>&1 || true
fi

DOCKER_API="$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null || true)"
[ -n "$DOCKER_API" ] || die "Docker is installed but its daemon does not answer.
Start it with:  systemctl enable --now docker"

# Major and minor compared as numbers: "1.9" is older than "1.44".
if ! echo "$DOCKER_API $MIN_DOCKER_API" | awk '{ split($1, h, "."); split($2, w, "."); exit !(h[1] > w[1] || (h[1] == w[1] && h[2] >= w[2])) }'; then
  die "Docker speaks Engine API $DOCKER_API; Bay needs $MIN_DOCKER_API or newer (Docker 25+).
Upgrade it with your package manager, or with:  curl -fsSL https://get.docker.com | sh"
fi

docker compose version >/dev/null 2>&1 || die "the Docker compose plugin is missing.
Install the docker-compose-plugin package, then re-run this installer."

echo "==> Docker ready (Engine API $DOCKER_API)"

fi

# --- download --------------------------------------------------------------

ASSET="bay-$OS-$ARCH"

# "latest" is the newest release that carries a Bay binary: the releases come
# newest first, and one cut before Bay joined the shared release has none.
if [ "$BAY_VERSION" = "latest" ]; then
  fetch "https://api.github.com/repos/$REPO/releases?per_page=100" "$TMP/releases.json" \
    || die "could not list releases: https://github.com/$REPO/releases"
  URL="$(grep -o "\"browser_download_url\": *\"[^\"]*/$ASSET\"" "$TMP/releases.json" | head -1 | sed 's/.*": *"\(.*\)"/\1/')"
  BAY_VERSION="$(printf '%s' "$URL" | sed -n 's#.*/releases/download/\([0-9][0-9.]*\)/.*#\1#p')"
  [ -n "$BAY_VERSION" ] || die "no Bay release found in $REPO"
fi
BAY_VERSION="${BAY_VERSION#v}"
BASE="https://github.com/$REPO/releases/download/$BAY_VERSION"

echo "==> Downloading $ASSET ($BAY_VERSION)"
fetch "$BASE/$ASSET" "$TMP/bay" || die "download failed: $BASE/$ASSET
Bay binaries ship with 0.34.0 and later: https://github.com/$REPO/releases"
[ -s "$TMP/bay" ] || die "download failed: $BASE/$ASSET"
fetch "$BASE/SHA256SUMS" "$TMP/SHA256SUMS" || die "download failed: $BASE/SHA256SUMS"

# The binary is about to run as root, so a truncated download and a tampered
# one have to be distinguishable from a good one.
echo "==> Verifying checksum"
EXPECTED="$(grep " $ASSET\$" "$TMP/SHA256SUMS" | cut -d' ' -f1)"
[ -n "$EXPECTED" ] || die "no checksum for $ASSET in SHA256SUMS."
ACTUAL="$(checksum "$TMP/bay")"
[ "$EXPECTED" = "$ACTUAL" ] || die "checksum mismatch for $ASSET.
  expected $EXPECTED
  got      $ACTUAL"

# --- install ---------------------------------------------------------------

echo "==> Installing to $BAY_PREFIX"
mkdir -p "$BAY_PREFIX/bin" "$BAY_PREFIX/data"
chmod 0755 "$BAY_PREFIX/bin"
# Holds every app's `.env` and SQLite file, so nobody but root may list it.
# Apps reach their own files through bind mounts into their containers, so no
# app user ever needs to traverse this directory on the host.
chmod 0700 "$BAY_PREFIX/data"

chmod 0755 "$TMP/bay"
# `mv` over a running executable, never `cp` into it: replacing the inode by
# rename is atomic and works while the old binary is executing, where writing
# through the existing path fails with ETXTBSY.
mv "$TMP/bay" "$BAY_PREFIX/bin/bay.new"
mv "$BAY_PREFIX/bin/bay.new" "$BAY_PREFIX/bin/bay"

mkdir -p "$(dirname "$BAY_BIN_LINK")"
ln -sf "$BAY_PREFIX/bin/bay" "$BAY_BIN_LINK"

# --- as a user ---------------------------------------------------------------

# `bay agent` under the user's own systemd (#Q4002, jobs since #Q4640): no
# listener, no Docker, no root. It reports this host, and runs Lore's agent
# jobs as this user while the host's jobs are switched on in Lore. Enrolled
# like a server, through `bay connector set`, which the agent picks up at its
# next dial (it re-reads the file before each one).
if [ "$USER_MODE" = "1" ]; then
  DATA="$BAY_PREFIX/data"
  if command -v systemctl >/dev/null 2>&1 && [ -e "${USER_UNITS:-}/bay-agent.service" ]; then
    # The unit's name before #Q4640, which was also the root jobs user's.
    echo "==> Replacing the bay-agent user unit with bay"
    systemctl --user disable --now bay-agent >/dev/null 2>&1 || true
    rm -f "$USER_UNITS/bay-agent.service"
  fi
  if [ "$OS" = "darwin" ]; then
    # A LaunchAgent, not a LaunchDaemon: it runs in the logged-in user's
    # session, which the iOS simulator needs. launchd starts it at login and
    # again whenever it exits (an upgrade from Lore exits on purpose).
    PLIST="${BAY_PLIST:-$HOME/Library/LaunchAgents/dev.alepha.bay.plist}"
    mkdir -p "$(dirname "$PLIST")" "$DATA"
    [ -f "$DATA/state.json" ] || printf '{"version":1}\n' >"$DATA/state.json"
    echo "==> Recording this shell's PATH for jobs"
    "$BAY_PREFIX/bin/bay" config jobs --root "$DATA" --path "$PATH" >/dev/null \
      || die "bay config jobs --path failed; see its message above."
    echo "==> Writing the LaunchAgent $PLIST"
    cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by install.sh: Bay running as you. It reports this Mac to Lore
     and runs Lore's agent jobs as you when the host's jobs are switched on;
     it opens no port and deploys nothing. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.alepha.bay</string>
  <key>ProgramArguments</key>
  <array>
    <string>$BAY_PREFIX/bin/bay</string>
    <string>agent</string>
    <string>--root</string>
    <string>$DATA</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key>
  <dict><key>BAY_SUPERVISED</key><string>1</string></dict>
  <key>StandardOutPath</key><string>$DATA/bay.log</string>
  <key>StandardErrorPath</key><string>$DATA/bay.log</string>
</dict>
</plist>
PLIST
    if command -v launchctl >/dev/null 2>&1; then
      echo "==> Starting the LaunchAgent"
      launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
      launchctl bootstrap "gui/$(id -u)" "$PLIST" \
        || die "launchctl could not start Bay. Start it by hand:
  $BAY_PREFIX/bin/bay agent --root $DATA"
    fi
    if [ -n "$LORE_URL" ]; then
      echo "==> Enrolling with $LORE_URL"
      BAY_ROOT="$DATA" "$BAY_PREFIX/bin/bay" connector set "$LORE_URL" "$LORE_ESTATE_SECRET" >/dev/null \
        || die "bay connector set failed; see its message above."
    fi
    echo
    echo "Installed: $("$BAY_PREFIX/bin/bay" version 2>/dev/null || echo "bay ($ARCH)"), running as $(id -un)"
    echo "  binary   $BAY_PREFIX/bin/bay  (on PATH as $BAY_BIN_LINK)"
    echo "  data     $DATA  (log: $DATA/bay.log)"
    echo "  agent    $PLIST"
    if [ -n "$LORE_URL" ]; then
      echo "Enrolled with $LORE_URL: the Mac reports there, and runs jobs as $(id -un) once Lore switches them on."
    else
      echo "Enrol it with:  bay connector set --root $DATA <lore-url> <the host secret>"
    fi
    echo "After installing a tool for jobs somewhere new:  bay config jobs --root $DATA --path \"\$PATH\""
    echo "Turn on automatic login and turn sleep off (sudo pmset -a sleep 0) so jobs run after a reboot."
    exit 0
  fi
  echo "==> Writing the systemd user unit $BAY_UNIT"
  mkdir -p "$(dirname "$BAY_UNIT")"
  cat >"$BAY_UNIT" <<UNIT
# Written by install.sh (BAY_USER=1): Bay running as you. It reports this
# machine to Lore and runs Lore's agent jobs as you when the host's jobs are
# switched on; it opens no port and deploys nothing.
[Unit]
Description=Bay agent, reports this host to Lore and runs its jobs
After=network-online.target

[Service]
Type=simple
Restart=always
RestartSec=5
Environment=BAY_SUPERVISED=1
ExecStart=$BAY_PREFIX/bin/bay agent --root $DATA

[Install]
WantedBy=default.target
UNIT
  # The root exists before the agent first writes it, so `connector set` and
  # `config jobs` accept it whichever comes first.
  mkdir -p "$DATA"
  [ -f "$DATA/state.json" ] || printf '{"version":1}\n' >"$DATA/state.json"
  # The jobs' PATH is this shell's: a supervised agent starts with a minimal
  # one, which would miss Homebrew, nvm or ~/.bun/bin (#Q4640).
  echo "==> Recording this shell's PATH for jobs"
  "$BAY_PREFIX/bin/bay" config jobs --root "$DATA" --path "$PATH" >/dev/null \
    || die "bay config jobs --path failed; see its message above."
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload
    echo "==> Starting the bay user service"
    systemctl --user enable --now bay \
      || die "systemctl --user could not start bay. Start it by hand:
  $BAY_PREFIX/bin/bay agent --root $DATA"
  else
    echo "No systemd on this host: start the agent yourself with"
    echo "  $BAY_PREFIX/bin/bay agent --root $DATA"
  fi
  if [ -n "$LORE_URL" ]; then
    echo "==> Enrolling with $LORE_URL"
    BAY_ROOT="$DATA" "$BAY_PREFIX/bin/bay" connector set "$LORE_URL" "$LORE_ESTATE_SECRET" >/dev/null \
      || die "bay connector set failed; see its message above."
  fi
  echo
  echo "Installed: $("$BAY_PREFIX/bin/bay" version 2>/dev/null || echo "bay ($ARCH)"), running as $(id -un)"
  echo "  binary   $BAY_PREFIX/bin/bay  (on PATH as $BAY_BIN_LINK)"
  echo "  data     $DATA"
  echo "  unit     $BAY_UNIT"
  if [ -n "$LORE_URL" ]; then
    echo "Enrolled with $LORE_URL: the host reports there, and runs jobs as $(id -un) once Lore switches them on."
  else
    echo "Enrol it with:  bay connector set --root $DATA <lore-url> <the host secret>"
  fi
  echo "After installing a tool for jobs somewhere new:  bay config jobs --root $DATA --path \"\$PATH\""
  echo "Keep it running after logout with:  loginctl enable-linger $(id -un)"
  exit 0
fi

# --- handoff drop-in -------------------------------------------------------

# Bay hands its listening sockets to the process that replaces it, on a reload
# and on an upgrade started from Lore. systemd has to follow that process as
# the service's main one, which takes two settings: the PID file Bay writes in
# its runtime directory, and a reload that asks Bay for the handoff.
#
# A drop-in, never an edit of the unit: the unit may be the operator's own.
# Written when there is no unit yet (it applies to the one written below, or
# by hand from INSTALL.md), and on a host that has one only when asked. Before
# the restart below, so the Bay it starts already runs with it.
BAY_DROPIN="$BAY_UNIT.d/handoff.conf"
if command -v systemctl >/dev/null 2>&1; then
  if [ ! -e "$BAY_UNIT" ] || [ "${BAY_UPDATE_UNIT:-no}" = "yes" ]; then
    echo "==> Writing the handoff drop-in $BAY_DROPIN"
    mkdir -p "$(dirname "$BAY_DROPIN")"
    cat >"$BAY_DROPIN" <<DROPIN
# Written by install.sh. With these two lines, \`systemctl reload bay\` and an
# upgrade started from Lore hand Bay's listening sockets to the new process:
# systemd follows it through the PID file instead of restarting the service.
[Service]
PIDFile=/run/bay/bay.pid
ExecReload=/bin/kill -HUP \$MAINPID
DROPIN
    systemctl daemon-reload
  fi
fi

# --- upgrade path ----------------------------------------------------------

RESTARTED="no"
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet bay 2>/dev/null; then
  echo "==> Restarting the running bay service"
  systemctl restart bay
  RESTARTED="yes"
fi

# --- enrol -----------------------------------------------------------------

# Only with both LORE_ variables (#Q3135). Service first, then enrol: `bay
# connector set` refuses until `bay serve` has written state.json, and tells
# the running serve over the control socket to dial.
ENROLLED="no"
if [ -n "$LORE_URL" ]; then
  DATA="$BAY_PREFIX/data"
  if ! command -v systemctl >/dev/null 2>&1; then
    die "this host has no systemd, so the installer cannot start Bay for you.
Bay is installed. Start it yourself, then enrol it:
  $BAY_PREFIX/bin/bay serve --root $DATA --control-socket $BAY_SOCKET
  bay connector set $LORE_URL <the host secret>"
  fi

  if [ -e "$BAY_UNIT" ]; then
    echo "==> Keeping the existing unit $BAY_UNIT"
  else
    echo "==> Writing the systemd unit $BAY_UNIT"
    SERVE_FLAGS="--root $DATA --addr :80 --tls --tls-addr :443"
    [ -z "${BAY_BASE_DOMAIN:-}" ] || SERVE_FLAGS="$SERVE_FLAGS --base-domain $BAY_BASE_DOMAIN"
    [ -z "${BAY_ACME_EMAIL:-}" ] || SERVE_FLAGS="$SERVE_FLAGS --acme-email $BAY_ACME_EMAIL"
    mkdir -p "$(dirname "$BAY_UNIT")"
    cat >"$BAY_UNIT" <<UNIT
# Written by install.sh, as INSTALL.md documents it. Edit and
# \`systemctl daemon-reload\` to change the base domain or the ACME email.
[Unit]
Description=Bay, Alepha application server
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
Restart=always
RestartSec=2
WorkingDirectory=$BAY_PREFIX
RuntimeDirectory=bay
RuntimeDirectoryMode=0755
ExecStart=$BAY_PREFIX/bin/bay serve $SERVE_FLAGS --control-socket $BAY_SOCKET

[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload
  fi

  echo "==> Starting the bay service"
  systemctl enable --now bay

  # Bounded: a serve that does not come up in 30 s has said why in its journal.
  echo "==> Waiting for bay serve"
  TRIES=0
  until [ -f "$DATA/state.json" ] && [ -S "$BAY_SOCKET" ]; do
    TRIES=$((TRIES + 1))
    [ "$TRIES" -le 30 ] || die "bay serve did not write $DATA/state.json and open $BAY_SOCKET within 30 s.
See why with:  journalctl -u bay -n 50
Then enrol by hand:  bay connector set $LORE_URL <the host secret>"
    sleep 1
  done

  echo "==> Enrolling with $LORE_URL"
  BAY_ROOT="$DATA" BAY_SOCKET="$BAY_SOCKET" "$BAY_PREFIX/bin/bay" connector set "$LORE_URL" "$LORE_ESTATE_SECRET" \
    || die "bay connector set failed; see its message above."
  ENROLLED="yes"
fi

# --- report ----------------------------------------------------------------

echo
echo "Installed: $("$BAY_PREFIX/bin/bay" version 2>/dev/null || echo "bay ($ARCH)")"
echo "  binary   $BAY_PREFIX/bin/bay  (on PATH as $BAY_BIN_LINK)"
echo "  data     $BAY_PREFIX/data"
echo

if [ "$ENROLLED" = "yes" ]; then
  echo "Bay runs under systemd and is enrolled with $LORE_URL."
  echo "Wait for it from your shell with:  lore host wait <slug>"
elif [ "$RESTARTED" = "yes" ]; then
  echo "The bay service was restarted on the new binary. Nothing else to do."
  if [ ! -e "$BAY_DROPIN" ]; then
    echo
    echo "This unit has no handoff drop-in, so an upgrade restarts Bay and Lore"
    echo "cannot start one. Re-run this installer with BAY_UPDATE_UNIT=yes to add"
    echo "$BAY_DROPIN."
  fi
else
  echo "Check the host with:  bay doctor"
  echo "Next: run bay serve under systemd, then grant a user the right to deploy."
  echo "Both steps, with the unit file to copy:"
  echo "  https://github.com/$REPO/blob/main/bay/INSTALL.md"
fi
