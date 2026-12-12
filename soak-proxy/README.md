# Reverse Proxy Soak Test Prototype (#Q4985)

Throwaway benchmark harness comparing a compiled `Bun.serve` reverse proxy against Go Bay's `internal/proxy` before `#E205` commits to Bun. **Never merge to `main`.**

## Files

- `soak-proxy/proxy.ts` — compiled `Bun.serve` reverse proxy:
  - `Host` routing (`app.example.test` -> blue/green, `slow.example.test`, `kill.example.test`, 404 otherwise)
  - Streaming HTTP forwarding via `fetch` (`decompress: false`, never buffers req/res bodies, `req.signal` abort propagation)
  - Bidirectional WebSocket bridge (`server.upgrade()` + outbound `new WebSocket()`) with `ws.pause()` / `ws.resume()` backpressure in both directions
  - Atomic blue/green swap on `SIGUSR1`
  - Graceful `SO_REUSEPORT` handoff on `SIGTERM` (stops accepting, drains in-flight HTTP, closes WebSockets with `1001 Going Away`)
- `bay/cmd/bay-proxy-soak/main.go` — Go Bay control-group wrapper mounting `bay/internal/proxy.New` + `bay/internal/state.Store` with the exact same CLI flags, `SO_REUSEPORT`, `SIGUSR1` swap (`store.SetHostPort`), and `SIGTERM` graceful drain.
- `soak-proxy/backend.ts` — echo backend (`/ping`, `/stream?mb=10`, `/upload`, `/slow-headers`, `/ws`).
- `soak-proxy/harness.ts` — full load driver + 10 s Linux `/proc/<pid>` sampler (`VmRSS`, `Pss`, `Anonymous`, open FDs, CPU%, throughput, p50/p95/p99, error breakdown, swap/kill/handoff schedulers).
- `soak-proxy/report.ts` — writes `report.md`, `charts.svg`, and `--compare` Bun vs Go tables.
- `soak-proxy/run-soak.sh` — single-command runner.

## Quick start (Linux / VPS)

```bash
chmod +x soak-proxy/run-soak.sh

# 1. Short verification on Bun only (5 min, 2,000 WebSockets, swaps/kills/handoffs accelerated):
./soak-proxy/run-soak.sh --target bun --duration-sec 300 --ws-count 2000 \
  --swap-sec 60 --kill-sec 45 --handoff-sec 140

# 2. Multi-hour Linux soak on both Bun and Go Bay (4 hours each, 3,000 WebSockets):
./soak-proxy/run-soak.sh --target both --duration-sec 14400 --ws-count 3000

# 3. 48-hour VPS soak side-by-side in parallel (requires Go 1.27+ and Bun 1.4.x):
./soak-proxy/run-soak.sh --target parallel --duration-sec 172800 --ws-count 3000 \
  --swap-sec 300 --kill-sec 180 --handoff-sec 1800
```

Outputs in `--out-dir`:
- `bun/samples.csv`, `bun/events.jsonl`, `bun/summary.json`, `bun/report.md`, `bun/charts.svg`
- `go/samples.csv`, `go/events.jsonl`, `go/summary.json`, `go/report.md`, `go/charts.svg`
- `comparison.md` (when running `both` or `parallel`)
