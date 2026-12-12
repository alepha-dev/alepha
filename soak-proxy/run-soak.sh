#!/usr/bin/env bash
set -euo pipefail

# One-command runner for #Q4985 soak test (Bun prototype vs Go Bay control).
#
# Examples:
#   # Quick 5-minute smoke test on Bun only:
#   ./soak-proxy/run-soak.sh --target bun --duration-sec 300 --ws-count 2000 --swap-sec 60 --kill-sec 45 --handoff-sec 140
#
#   # 4-hour Linux soak on Bun + Go sequentially:
#   ./soak-proxy/run-soak.sh --target both --duration-sec 14400 --ws-count 3000
#
#   # 48-hour VPS soak on Bun + Go side by side (parallel on separate ports):
#   ./soak-proxy/run-soak.sh --target parallel --duration-sec 172800 --ws-count 3000

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="both"
DURATION_SEC=14400
WS_COUNT=2000
SWAP_SEC=300
KILL_SEC=180
HANDOFF_SEC=1800
SAMPLE_SEC=10
OUT_ROOT="/tmp/soak-q4985-$(date -u +%Y%m%dT%H%M%SZ)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --duration-sec) DURATION_SEC="$2"; shift 2 ;;
    --ws-count) WS_COUNT="$2"; shift 2 ;;
    --swap-sec) SWAP_SEC="$2"; shift 2 ;;
    --kill-sec) KILL_SEC="$2"; shift 2 ;;
    --handoff-sec) HANDOFF_SEC="$2"; shift 2 ;;
    --sample-sec) SAMPLE_SEC="$2"; shift 2 ;;
    --out-dir) OUT_ROOT="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

# Raise open-file limit for 2,000-5,000 WebSockets (client + 2x proxy + backend).
ulimit -n 65536 2>/dev/null || ulimit -n 32768 2>/dev/null || true
echo "[run-soak] ulimit -n = $(ulimit -n), out = ${OUT_ROOT}"
mkdir -p "${OUT_ROOT}"

BUN_BIN="${OUT_ROOT}/bay-bun-proxy"
GO_BIN="${OUT_ROOT}/bay-go-proxy"

if [[ "${TARGET}" == "bun" || "${TARGET}" == "both" || "${TARGET}" == "parallel" ]]; then
  echo "[run-soak] compiling Bun prototype (bun $(bun --version))..."
  bun build --compile "${ROOT_DIR}/soak-proxy/proxy.ts" --outfile "${BUN_BIN}"
fi

if [[ "${TARGET}" == "go" || "${TARGET}" == "both" || "${TARGET}" == "parallel" ]]; then
  if ! command -v go >/dev/null 2>&1; then
    echo "[run-soak] ERROR: 'go' is not installed on PATH; cannot build Go Bay control group." >&2
    exit 2
  fi
  echo "[run-soak] compiling Go Bay control proxy ($(go version))..."
  (cd "${ROOT_DIR}/bay" && go build -o "${GO_BIN}" ./cmd/bay-proxy-soak)
fi

run_one() {
  local label="$1"
  local bin="$2"
  local port="$3"
  local base_backend="$4"
  bun "${ROOT_DIR}/soak-proxy/harness.ts" \
    --label "${label}" \
    --proxy-bin "${bin}" \
    --out-dir "${OUT_ROOT}/${label}" \
    --port "${port}" \
    --base-backend-port "${base_backend}" \
    --duration-sec "${DURATION_SEC}" \
    --sample-sec "${SAMPLE_SEC}" \
    --ws-count "${WS_COUNT}" \
    --swap-sec "${SWAP_SEC}" \
    --kill-sec "${KILL_SEC}" \
    --handoff-sec "${HANDOFF_SEC}"
}

case "${TARGET}" in
  bun)
    run_one "bun" "${BUN_BIN}" 18080 19001
    ;;
  go)
    run_one "go" "${GO_BIN}" 18081 19101
    ;;
  both)
    run_one "bun" "${BUN_BIN}" 18080 19001
    run_one "go" "${GO_BIN}" 18081 19101
    bun "${ROOT_DIR}/soak-proxy/report.ts" --compare "${OUT_ROOT}/bun" "${OUT_ROOT}/go" "${OUT_ROOT}/comparison.md"
    ;;
  parallel)
    run_one "bun" "${BUN_BIN}" 18080 19001 > "${OUT_ROOT}/bun.stdout.log" 2>&1 &
    PID_BUN=$!
    run_one "go" "${GO_BIN}" 18081 19101 > "${OUT_ROOT}/go.stdout.log" 2>&1 &
    PID_GO=$!
    wait "${PID_BUN}"
    wait "${PID_GO}"
    bun "${ROOT_DIR}/soak-proxy/report.ts" --compare "${OUT_ROOT}/bun" "${OUT_ROOT}/go" "${OUT_ROOT}/comparison.md"
    ;;
  *)
    echo "Invalid --target: ${TARGET} (expected bun|go|both|parallel)" >&2
    exit 1
    ;;
esac
