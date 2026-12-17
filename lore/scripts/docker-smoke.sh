#!/usr/bin/env bash
#
# Smoke test for the self-hosted Lore image.
#
# The one-line `docker run` is the whole promise of the image, and nothing in
# `yarn v` exercises it: a build that produces an image which cannot boot is
# exactly as green as one that works. This is what makes that promise a red
# X instead of a discovery on release day.
#
# What it proves, in order of how badly it would hurt to get wrong:
#
#   1. The image boots with only a port and a volume, and `/version` answers
#      the version its build resolved from git.
#   2. The first account through the real HTTP surface lands `admin`, and the
#      second does NOT. The image ships with registration open, so the bug to
#      catch is an instance that hands admin to everyone.
#   3. A restart on the SAME volume keeps a session minted before it valid.
#      This is the one that matters most: a regenerated APP_SECRET invalidates
#      every session on every restart, and the image would look perfectly
#      healthy right up until the operator restarted it.
#   4. A fresh volume produces a DIFFERENT secret, so the key is per-install
#      rather than baked into a public image.
#   5. The process is not root, and `git` runs as its user.
#   6. Docker reports the container `healthy`, from the image's own
#      HEALTHCHECK, on the first boot and after the restart (#Q3363): compose
#      and Bay read that status as readiness.
#   7. `sbom.cdx.json` ships in the image and is not served.
#   8. On native builds, the same Bun image boots, migrates, registers and
#      restarts cleanly against Postgres 17 when `DATABASE_URL=postgres://...`.
#
# The secret itself is never read out of the container or matched against a
# log line: the assertions are on observable behaviour, which is what actually
# matters and does not break when a message is reworded. The boot warning is
# the one exception, because being seen is its entire job.
#
# Usage:  scripts/docker-smoke.sh [image]
#         IMAGE=... PORT=... scripts/docker-smoke.sh
set -euo pipefail

IMAGE="${1:-${IMAGE:-ghcr.io/alepha-dev/lore:latest}}"
# A port the OS reports free, unless one is given (#Q3686). It was a fixed
# 38080, and a runner where something already held it failed the job before a
# single check ran ("driver failed programming external connectivity").
PORT="${PORT:-$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')}"
BASE="http://127.0.0.1:${PORT}"

PREFIX="lore-smoke-$$"
FIRST="${PREFIX}-first"
RESTARTED="${PREFIX}-restarted"
FRESH="${PREFIX}-fresh"
PG_DB="${PREFIX}-pg"
PG_APP="${PREFIX}-pg-first"
PG_RESTARTED="${PREFIX}-pg-restarted"
NET="${PREFIX}-net"
VOLUME_MAIN="${PREFIX}-data"
VOLUME_FRESH="${PREFIX}-data-fresh"
VOLUME_PG="${PREFIX}-data-pg"
COOKIES="$(mktemp)"
PG_COOKIES="$(mktemp)"

# Registered so a failed assertion cannot leak containers, networks or volumes
# into the runner (or into a developer's machine).
cleanup() {
  docker rm -f "$FIRST" "$RESTARTED" "$FRESH" "$PG_APP" "$PG_RESTARTED" "$PG_DB" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME_MAIN" "$VOLUME_FRESH" "$VOLUME_PG" >/dev/null 2>&1 || true
  rm -f "$COOKIES" "$PG_COOKIES"
}
trap cleanup EXIT

fail() {
  echo "✗ $*" >&2
  exit 1
}

ok() {
  echo "✓ $*"
}

# The one-line contract: a port and a volume, and nothing else. Any `-e` added
# here would quietly stop testing what this file exists to test.
start() {
  local name="$1" volume="$2"
  docker run -d --name "$name" -p "${PORT}:3000" -v "${volume}:/data" \
    "$IMAGE" >/dev/null
}

wait_for_version() {
  local name="$1" i status
  for i in $(seq 1 90); do
    status="$(curl -fsS -o /dev/null -w '%{http_code}' "${BASE}/version" 2>/dev/null || true)"
    if [ "$status" = "200" ]; then
      return 0
    fi
    if [ -z "$(docker ps -q -f "name=^${name}$")" ]; then
      docker logs "$name" 2>&1 | tail -40 >&2
      fail "container '${name}' exited before answering /version"
    fi
    sleep 1
  done
  docker logs "$name" 2>&1 | tail -40 >&2
  fail "/version did not answer within 90s"
}

# The image's own HEALTHCHECK, as Docker reports it. Its start interval is one
# second, so `healthy` follows a boot within seconds; 60 leaves room for the
# migrations of a first boot on a slow runner.
wait_for_healthy() {
  local name="$1" i status
  for i in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || true)"
    if [ "$status" = "healthy" ]; then
      return 0
    fi
    sleep 1
  done
  docker inspect -f '{{json .State.Health}}' "$name" >&2 || true
  fail "container '${name}' is '${status}', not healthy, 60s after boot"
}

# Whether a container's log holds a line, read in full before it is matched.
#
# Never `docker logs … | grep -q` in this file: under `pipefail`, grep exits on
# its first match, the `docker logs` still writing the lines after it dies of
# SIGPIPE (141), and the pipeline reports a line that IS there as missing. The
# boot warning is the second-to-last line of the log, so that race ran on every
# boot and lost about once in twenty-five CI runs (#Q2327).
log_contains() {
  local name="$1" pattern="$2" logs
  logs="$(docker logs "$name" 2>&1)"
  [[ "$logs" == *"$pattern"* ]]
}

json_field() {
  python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get(sys.argv[1],""))' "$1"
}

# Both phases of the registration flow. The realm ships with
# `verifyEmailRequired` off (no EMAIL_HOST), so no code is involved — which is
# itself part of what a self-hosted instance with no mail server has to do.
register() {
  local email="$1" intent
  intent="$(curl -fsS -X POST "${BASE}/api/users/register" \
    -H 'content-type: application/json' \
    -d "{\"email\":\"${email}\",\"password\":\"SecurePassword123!\"}" \
    | json_field intentId)"
  [ -n "$intent" ] || fail "no intentId for ${email}"
  curl -fsS -X POST "${BASE}/api/users/register/complete" \
    -H 'content-type: application/json' \
    -d "{\"intentId\":\"${intent}\"}"
}

echo "── image: ${IMAGE}"

# ── 1. Boot on a fresh volume ───────────────────────────────────────────────
start "$FIRST" "$VOLUME_MAIN"
wait_for_version "$FIRST"

# What `alepha build` resolved for this checkout (#Q3639), by the same chain:
# the release tag on HEAD, else `git describe` against release-shaped tags,
# else "latest" (a shallow checkout has no tag to describe from). Not
# `package.json`: since releases went tag-driven, its version on `main` is not
# the one any build reports.
EXPECTED_VERSION="$(git tag --points-at HEAD 2>/dev/null | head -n 1)"
[ -n "$EXPECTED_VERSION" ] ||
  EXPECTED_VERSION="$(git describe --tags --match "[0-9]*.[0-9]*.[0-9]*" --match "v[0-9]*.[0-9]*.[0-9]*" 2>/dev/null || true)"
EXPECTED_VERSION="${EXPECTED_VERSION#v}"
[ -n "$EXPECTED_VERSION" ] || EXPECTED_VERSION="latest"
VERSION_JSON="$(curl -fsS "${BASE}/version")"
VERSION="$(printf '%s' "$VERSION_JSON" | json_field version)"
[ "$VERSION" = "$EXPECTED_VERSION" ] ||
  fail "/version reported '${VERSION}', expected '${EXPECTED_VERSION}'"
RUNTIME="$(printf '%s' "$VERSION_JSON" | python3 -c 'import json,sys;print((json.load(sys.stdin).get("build") or {}).get("runtime",""))')"
[ "$RUNTIME" = "bun" ] ||
  fail "/version reported build.runtime '${RUNTIME}', expected 'bun'"
ok "boots on a port and a volume, /version → ${VERSION} (${RUNTIME})"

wait_for_healthy "$FIRST"
ok "Docker reports it healthy, from the image's HEALTHCHECK"

# The SBOM ships in the image for the scanner and for whoever asks, at the
# root of the app, outside what the server serves.
docker exec "$FIRST" test -s /app/sbom.cdx.json ||
  fail "/app/sbom.cdx.json is missing from the image"
# By its body, not its status: a page router may answer any path with 200.
SBOM_BODY="$(curl -s "${BASE}/sbom.cdx.json")"
[[ "$SBOM_BODY" != *'"bomFormat"'* ]] ||
  fail "/sbom.cdx.json is served: it must stay outside public/"
ok "the image holds /app/sbom.cdx.json, and the server does not serve it"

# ── 2. Not root ─────────────────────────────────────────────────────────────
UID_IN_CONTAINER="$(docker exec "$FIRST" id -u | tr -d '\r')"
[ "$UID_IN_CONTAINER" = "1000" ] ||
  fail "container runs as uid ${UID_IN_CONTAINER}, expected 1000"
ok "runs as uid 1000"

# ── 2b. git, for Build's repositories ───────────────────────────────────────
# LocalGitBackend spawns `git` for every repository and every clone or push
# (#E162). Run as the image's user, on whichever platform this smoke runs on,
# so the arm64 pass checks the arm64 binary.
docker exec "$FIRST" git init --bare --quiet /tmp/smoke.git ||
  fail "git is missing from the image, or cannot init a bare repository as uid 1000"
ok "git runs: $(docker exec "$FIRST" git --version | tr -d '\r')"

# ── 3. The boot warning ─────────────────────────────────────────────────────
# Asserted on directly, unlike everything else here, because being seen is the
# whole point of it: it is what answers the window between starting an
# instance and finishing setup.
if ! log_contains "$FIRST" "No accounts exist"; then
  docker logs "$FIRST" 2>&1 | tail -40 >&2
  fail "no boot warning while the users table is empty"
fi
ok "warns at boot while no account exists"

# ── 4. The first account owns the instance, the second does not ─────────────
FIRST_ROLES="$(register "owner@example.com" | python3 -c 'import json,sys;print(",".join(json.load(sys.stdin)["roles"]))')"
case ",${FIRST_ROLES}," in
  *,admin,*) ok "first account lands admin (${FIRST_ROLES})" ;;
  *) fail "first account has roles '${FIRST_ROLES}', expected admin" ;;
esac

SECOND_ROLES="$(register "second@example.com" | python3 -c 'import json,sys;print(",".join(json.load(sys.stdin)["roles"]))')"
case ",${SECOND_ROLES}," in
  *,admin,*) fail "second account also landed admin ('${SECOND_ROLES}')" ;;
  *) ok "second account is not admin (${SECOND_ROLES})" ;;
esac

# ── 5. A session minted now must survive a restart ──────────────────────────
curl -fsS -c "$COOKIES" -X POST "${BASE}/_auth/token?provider=credentials" \
  -H 'content-type: application/json' \
  -d '{"username":"owner@example.com","password":"SecurePassword123!"}' \
  >/dev/null || fail "could not log in as the first account"

USER_BEFORE="$(curl -fsS -b "$COOKIES" "${BASE}/_auth/userinfo" \
  | python3 -c 'import json,sys;print((json.load(sys.stdin).get("user") or {}).get("email",""))')"
[ "$USER_BEFORE" = "owner@example.com" ] ||
  fail "the session does not resolve before the restart (got '${USER_BEFORE}')"

docker rm -f "$FIRST" >/dev/null
start "$RESTARTED" "$VOLUME_MAIN"
wait_for_version "$RESTARTED"
ok "a second container on the same volume boots (migrations replay cleanly)"

wait_for_healthy "$RESTARTED"
ok "healthy again after the restart"

USER_AFTER="$(curl -fsS -b "$COOKIES" "${BASE}/_auth/userinfo" \
  | python3 -c 'import json,sys;print((json.load(sys.stdin).get("user") or {}).get("email",""))')"
[ "$USER_AFTER" = "owner@example.com" ] ||
  fail "the session stopped validating after the restart — APP_SECRET was regenerated"
ok "a session minted before the restart still validates"

if log_contains "$RESTARTED" "No accounts exist"; then
  docker logs "$RESTARTED" 2>&1 | tail -40 >&2
  fail "still warning about an empty users table after two accounts exist"
fi
ok "the boot warning is gone once an account exists"

docker rm -f "$RESTARTED" >/dev/null

# ── 6. A fresh volume gets its own secret ───────────────────────────────────
start "$FRESH" "$VOLUME_FRESH"
wait_for_version "$FRESH"
wait_for_healthy "$FRESH"

# The same cookie against a different install. A baked constant would resolve
# here; a per-install secret cannot.
FRESH_USER="$(curl -fsS -b "$COOKIES" "${BASE}/_auth/userinfo" \
  | python3 -c 'import json,sys;print((json.load(sys.stdin).get("user") or {}).get("email",""))')"
[ -z "$FRESH_USER" ] ||
  fail "a session from another install validated here — APP_SECRET is not per-install"
ok "a fresh volume mints its own secret"

docker rm -f "$FRESH" >/dev/null

# ── 7. Postgres 17 boot, migrations and restart (native platform) ───────────
# Proves the Bun image switches cleanly from BunSqliteProvider to
# BunPostgresProvider when DATABASE_URL=postgres://... is given (#Q5323).
# Skipped under QEMU emulation (DOCKER_DEFAULT_PLATFORM=linux/arm64) so the
# emulated pass stays focused on the arm64 binary without emulating Postgres.
if [ -z "${DOCKER_DEFAULT_PLATFORM:-}" ]; then
  docker network create "$NET" >/dev/null
  docker run -d --name "$PG_DB" --network "$NET" \
    -e POSTGRES_DB=lore \
    -e POSTGRES_USER=lore \
    -e POSTGRES_PASSWORD=lore-smoke \
    postgres:17-alpine >/dev/null

  pg_ok=0
  for _ in $(seq 1 60); do
    if docker exec -e PGPASSWORD=lore-smoke "$PG_DB" \
      psql -h 127.0.0.1 -U lore -d lore -tAc 'select 1' >/dev/null 2>&1; then
      pg_ok=$((pg_ok + 1))
      if [ "$pg_ok" -ge 3 ]; then break; fi
    else
      pg_ok=0
    fi
    sleep 1
  done
  [ "$pg_ok" -ge 3 ] || {
    docker logs "$PG_DB" 2>&1 | tail -40 >&2
    fail "postgres:17-alpine was not ready within 60s"
  }

  PG_URL="postgres://lore:lore-smoke@${PG_DB}:5432/lore"
  docker run -d --name "$PG_APP" --network "$NET" \
    -p "${PORT}:3000" -v "${VOLUME_PG}:/data" \
    -e "DATABASE_URL=${PG_URL}" \
    "$IMAGE" >/dev/null

  wait_for_version "$PG_APP"
  wait_for_healthy "$PG_APP"

  PG_TABLES="$(docker exec -e PGPASSWORD=lore-smoke "$PG_DB" \
    psql -h 127.0.0.1 -U lore -d lore -tAc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'" | tr -d '[:space:]')"
  [ "${PG_TABLES:-0}" -gt 0 ] ||
    fail "expected Postgres migrations to create tables, found ${PG_TABLES:-0}"
  ok "boots and migrates Postgres 17 (${PG_TABLES} tables)"

  PG_ROLES="$(register "owner@example.com" | python3 -c 'import json,sys;print(",".join(json.load(sys.stdin)["roles"]))')"
  case ",${PG_ROLES}," in
    *,admin,*) ok "Postgres first account lands admin (${PG_ROLES})" ;;
    *) fail "Postgres first account has roles '${PG_ROLES}', expected admin" ;;
  esac

  curl -fsS -c "$PG_COOKIES" -X POST "${BASE}/_auth/token?provider=credentials" \
    -H 'content-type: application/json' \
    -d '{"username":"owner@example.com","password":"SecurePassword123!"}' \
    >/dev/null || fail "could not log in against Postgres"

  docker rm -f "$PG_APP" >/dev/null
  docker run -d --name "$PG_RESTARTED" --network "$NET" \
    -p "${PORT}:3000" -v "${VOLUME_PG}:/data" \
    -e "DATABASE_URL=${PG_URL}" \
    "$IMAGE" >/dev/null

  wait_for_version "$PG_RESTARTED"
  wait_for_healthy "$PG_RESTARTED"

  PG_USER_AFTER="$(curl -fsS -b "$PG_COOKIES" "${BASE}/_auth/userinfo" \
    | python3 -c 'import json,sys;print((json.load(sys.stdin).get("user") or {}).get("email",""))')"
  [ "$PG_USER_AFTER" = "owner@example.com" ] ||
    fail "Postgres session stopped validating after restart (got '${PG_USER_AFTER}')"
  ok "restarts cleanly against Postgres 17 (migrations replay, session persists)"
fi

echo
echo "docker smoke test passed"
