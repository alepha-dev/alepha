/**
 * Full soak & load test harness for #Q4985.
 *
 * Drives EITHER the compiled Bun reverse proxy prototype OR the compiled Go Bay
 * control proxy through identical load:
 *   - Steady HTTP mix: small GETs, 10 MB streamed downloads, 1 MB uploads
 *   - 2,000–5,000 open WebSockets exchanging messages
 *   - Clients aborting mid-response AND before response headers
 *   - Slow readers exerting backpressure
 *   - A backend killed mid-request every --kill-interval-sec
 *   - Atomic blue/green swap (SIGUSR1) every --swap-interval-sec
 *   - SO_REUSEPORT proxy handoff (spawn successor + SIGTERM old) every --handoff-interval-sec
 *   - Linux /proc/<pid> sampling (RSS, PSS, Anon, FDs, CPU%, errors, p50/p95/p99) every 10 s
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Subprocess } from "bun";
import { generateReport } from "./report.ts";

interface HarnessConfig {
  label: string;
  proxyBin: string;
  outDir: string;
  bind: string;
  proxyPort: number;
  bluePort: number;
  greenPort: number;
  slowPort: number;
  killPort: number;
  durationSec: number;
  sampleIntervalSec: number;
  wsCount: number;
  getConcurrency: number;
  downloadConcurrency: number;
  uploadConcurrency: number;
  abortConcurrency: number;
  slowReaderConcurrency: number;
  killTrafficConcurrency: number;
  swapIntervalSec: number;
  killIntervalSec: number;
  handoffIntervalSec: number;
  warmupWindowSec: number;
}

function parseArgs(argv: string[]): HarnessConfig {
  const cfg: HarnessConfig = {
    label: "bun",
    proxyBin: "/tmp/bay-bun-proxy",
    outDir: "/tmp/soak-results/bun",
    bind: "127.0.0.1",
    proxyPort: 18080,
    bluePort: 19001,
    greenPort: 19002,
    slowPort: 19003,
    killPort: 19004,
    durationSec: 600,
    sampleIntervalSec: 10,
    wsCount: 2000,
    getConcurrency: 12,
    downloadConcurrency: 2,
    uploadConcurrency: 2,
    abortConcurrency: 4,
    slowReaderConcurrency: 4,
    killTrafficConcurrency: 4,
    swapIntervalSec: 300,
    killIntervalSec: 180,
    handoffIntervalSec: 1800,
    warmupWindowSec: 7200, // 2 hours for full soak pass criteria; auto-adjusted for short runs
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (!next) continue;
    switch (a) {
      case "--label":
        cfg.label = next;
        i++;
        break;
      case "--proxy-bin":
        cfg.proxyBin = next;
        i++;
        break;
      case "--out-dir":
        cfg.outDir = next;
        i++;
        break;
      case "--bind":
        cfg.bind = next;
        i++;
        break;
      case "--port":
        cfg.proxyPort = Number(next);
        i++;
        break;
      case "--base-backend-port": {
        const base = Number(next);
        cfg.bluePort = base;
        cfg.greenPort = base + 1;
        cfg.slowPort = base + 2;
        cfg.killPort = base + 3;
        i++;
        break;
      }
      case "--duration-sec":
        cfg.durationSec = Number(next);
        i++;
        break;
      case "--sample-sec":
        cfg.sampleIntervalSec = Number(next);
        i++;
        break;
      case "--ws-count":
        cfg.wsCount = Number(next);
        i++;
        break;
      case "--get-workers":
        cfg.getConcurrency = Number(next);
        i++;
        break;
      case "--download-workers":
        cfg.downloadConcurrency = Number(next);
        i++;
        break;
      case "--upload-workers":
        cfg.uploadConcurrency = Number(next);
        i++;
        break;
      case "--abort-workers":
        cfg.abortConcurrency = Number(next);
        i++;
        break;
      case "--slow-workers":
        cfg.slowReaderConcurrency = Number(next);
        i++;
        break;
      case "--swap-sec":
        cfg.swapIntervalSec = Number(next);
        i++;
        break;
      case "--kill-sec":
        cfg.killIntervalSec = Number(next);
        i++;
        break;
      case "--handoff-sec":
        cfg.handoffIntervalSec = Number(next);
        i++;
        break;
      case "--warmup-sec":
        cfg.warmupWindowSec = Number(next);
        i++;
        break;
    }
  }
  return cfg;
}

interface ProcMetrics {
  rssKb: number;
  pssKb: number;
  anonKb: number;
  fds: number;
  threads: number;
  cpuTicks: number;
}

function readProcMetrics(pid: number): ProcMetrics | null {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const rssMatch = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    const thrMatch = /^Threads:\s+(\d+)/m.exec(status);
    const rssKb = rssMatch ? Number(rssMatch[1]) : 0;
    const threads = thrMatch ? Number(thrMatch[1]) : 0;

    let pssKb = 0;
    let anonKb = 0;
    try {
      const smaps = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
      const pssMatch = /^Pss:\s+(\d+)\s+kB/m.exec(smaps);
      const anonMatch = /^Anonymous:\s+(\d+)\s+kB/m.exec(smaps);
      pssKb = pssMatch ? Number(pssMatch[1]) : 0;
      anonKb = anonMatch ? Number(anonMatch[1]) : 0;
    } catch {}

    let fds = 0;
    try {
      fds = readdirSync(`/proc/${pid}/fd`).length;
    } catch {}

    let cpuTicks = 0;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const rparen = stat.lastIndexOf(")");
      if (rparen >= 0) {
        const fields = stat.slice(rparen + 2).split(" ");
        // fields[11] = utime, fields[12] = stime (0-indexed after comm)
        cpuTicks = Number(fields[11] ?? 0) + Number(fields[12] ?? 0);
      }
    } catch {}

    return { rssKb, pssKb, anonKb, fds, threads, cpuTicks };
  } catch {
    return null;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

async function waitForLine(
  stream: ReadableStream<Uint8Array>,
  predicate: (line: string) => boolean,
  timeoutMs: number,
  onLine?: (line: string) => void,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let matched: string | null = null;
  const deadline = Date.now() + timeoutMs;

  const pump = async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            onLine?.(line);
            if (!matched && predicate(line)) {
              matched = line;
            }
          }
          nl = buf.indexOf("\n");
        }
      }
    } catch {}
  };

  const pumpPromise = pump();
  void pumpPromise;

  while (!matched && Date.now() < deadline) {
    await Bun.sleep(20);
  }
  if (!matched) {
    throw new Error(`Timed out after ${timeoutMs} ms waiting for process readiness`);
  }
  return matched;
}

const config = parseArgs(Bun.argv.slice(2));
const scriptDir = import.meta.dir;
const backendScript = resolve(scriptDir, "backend.ts");
mkdirSync(config.outDir, { recursive: true });

const csvPath = join(config.outDir, "samples.csv");
const eventsPath = join(config.outDir, "events.jsonl");
const proxyLogPath = join(config.outDir, "proxy.log");

writeFileSync(
  csvPath,
  [
    "elapsed_sec",
    "ts",
    "proxy_pid",
    "rss_mb",
    "pss_mb",
    "anon_mb",
    "fds",
    "threads",
    "cpu_pct",
    "ws_open",
    "get_ok",
    "dl_ok",
    "ul_ok",
    "aborts_ok",
    "slow_ok",
    "kill_ok",
    "kill_err",
    "app_err",
    "slow_err",
    "refused_err",
    "ws_err",
    "ws_reconnects",
    "get_p50_ms",
    "get_p95_ms",
    "get_p99_ms",
    "get_max_ms",
    "ws_p99_ms",
    "bytes_mb",
  ].join(",") + "\n",
);
writeFileSync(eventsPath, "");
writeFileSync(proxyLogPath, "");

function recordEvent(event: Record<string, unknown>) {
  appendFileSync(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
}

function logProxy(line: string) {
  appendFileSync(proxyLogPath, line + "\n");
}

const spawnedProcs = new Set<Subprocess>();

async function spawnBackend(name: string, port: number, chunkDelayMs = 0): Promise<Subprocess> {
  const args = [
    process.execPath,
    backendScript,
    "--name",
    name,
    "--bind",
    config.bind,
    "--port",
    String(port),
  ];
  if (chunkDelayMs > 0) {
    args.push("--chunk-delay-ms", String(chunkDelayMs));
  }
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  spawnedProcs.add(proc);
  await waitForLine(proc.stdout, (l) => l.includes("backend_ready"), 10_000);
  return proc;
}

async function spawnProxy(slot: "blue" | "green"): Promise<Subprocess> {
  const args = [
    config.proxyBin,
    "--bind",
    config.bind,
    "--port",
    String(config.proxyPort),
    "--blue",
    `http://${config.bind}:${config.bluePort}`,
    "--green",
    `http://${config.bind}:${config.greenPort}`,
    "--slow",
    `http://${config.bind}:${config.slowPort}`,
    "--kill",
    `http://${config.bind}:${config.killPort}`,
    "--slot",
    slot,
    "--drain-ms",
    "15000",
  ];
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  spawnedProcs.add(proc);
  void (async () => {
    const reader = proc.stderr.getReader();
    const dec = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        logProxy(`[stderr pid=${proc.pid}] ${dec.decode(value)}`);
      }
    } catch {}
  })();
  await waitForLine(proc.stdout, (l) => l.includes('"event":"ready"'), 10_000, (l) =>
    logProxy(`[stdout pid=${proc.pid}] ${l}`),
  );
  return proc;
}

// Shared counters (window + totals)
const totals = {
  getOk: 0,
  dlOk: 0,
  ulOk: 0,
  abortsOk: 0,
  slowOk: 0,
  killOk: 0,
  killErr: 0,
  appErr: 0,
  slowErr: 0,
  refusedErr: 0,
  wsErr: 0,
  wsReconnects: 0,
  wsHandoffCloses: 0,
  wsMessagesEchoed: 0,
  bytesTransferred: 0,
  swapsAttempted: 0,
  swapsVerified: 0,
  swapWindowErr: 0,
  killsTriggered: 0,
  handoffsAttempted: 0,
  handoffsSucceeded: 0,
  handoffWindowErr: 0,
  proxyCrashes: 0,
};

let win = {
  getOk: 0,
  dlOk: 0,
  ulOk: 0,
  abortsOk: 0,
  slowOk: 0,
  killOk: 0,
  killErr: 0,
  appErr: 0,
  slowErr: 0,
  refusedErr: 0,
  wsErr: 0,
  wsReconnects: 0,
  bytes: 0,
  getLatencies: [] as number[],
  wsLatencies: [] as number[],
};

let running = true;
let activeSlot: "blue" | "green" = "blue";
let inSwapWindowUntil = 0;
let inHandoffWindowUntil = 0;
let handoffInProgress = false;
let swapInProgress = false;
let activeProxy: Subprocess | null = null;
let killBackendProc: Subprocess | null = null;

function isRefusedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("ECONNREFUSED") ||
    msg.includes("ConnectionRefused") ||
    msg.includes("Unable to connect")
  );
}

function recordAppError(err?: unknown) {
  totals.appErr++;
  win.appErr++;
  if (err && isRefusedError(err)) {
    totals.refusedErr++;
    win.refusedErr++;
  }
  const now = Date.now();
  if (now <= inSwapWindowUntil) totals.swapWindowErr++;
  if (now <= inHandoffWindowUntil) totals.handoffWindowErr++;
}

const proxyBase = `http://${config.bind}:${config.proxyPort}`;
const proxyWsBase = `ws://${config.bind}:${config.proxyPort}`;

// Reusable 64 KiB upload chunk
const uploadChunk = new Uint8Array(64 * 1024);
for (let i = 0; i < uploadChunk.length; i++) uploadChunk[i] = i & 0xff;

async function getWorker() {
  while (running) {
    const t0 = performance.now();
    try {
      const res = await fetch(`${proxyBase}/ping`, {
        headers: { Host: "app.example.test" },
      });
      if (res.status !== 200) {
        await res.arrayBuffer().catch(() => {});
        recordAppError();
      } else {
        const body = (await res.json()) as { backend?: string };
        if (body.backend !== "blue" && body.backend !== "green") {
          recordAppError();
        } else {
          const ms = performance.now() - t0;
          totals.getOk++;
          win.getOk++;
          win.getLatencies.push(ms);
        }
      }
    } catch (err) {
      if (running) recordAppError(err);
    }
    await Bun.sleep(5);
  }
}

async function downloadWorker() {
  const expectedBytes = 10 * 1024 * 1024;
  while (running) {
    try {
      const res = await fetch(`${proxyBase}/stream?mb=10`, {
        headers: { Host: "app.example.test" },
      });
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel().catch(() => {});
        recordAppError();
      } else {
        let readBytes = 0;
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          readBytes += value.byteLength;
        }
        if (readBytes !== expectedBytes) {
          recordAppError();
        } else {
          totals.dlOk++;
          win.dlOk++;
          totals.bytesTransferred += readBytes;
          win.bytes += readBytes;
        }
      }
    } catch (err) {
      if (running) recordAppError(err);
    }
    await Bun.sleep(20);
  }
}

async function uploadWorker() {
  const expectedBytes = 1 * 1024 * 1024;
  while (running) {
    try {
      let chunksLeft = 16;
      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (chunksLeft <= 0) {
            ctrl.close();
            return;
          }
          chunksLeft--;
          ctrl.enqueue(uploadChunk);
        },
      });
      const res = await fetch(`${proxyBase}/upload`, {
        method: "POST",
        headers: { Host: "app.example.test" },
        body,
      });
      if (res.status !== 200) {
        await res.arrayBuffer().catch(() => {});
        recordAppError();
      } else {
        const data = (await res.json()) as { bytes?: number };
        if (data.bytes !== expectedBytes) {
          recordAppError();
        } else {
          totals.ulOk++;
          win.ulOk++;
          totals.bytesTransferred += expectedBytes;
          win.bytes += expectedBytes;
        }
      }
    } catch (err) {
      if (running) recordAppError(err);
    }
    await Bun.sleep(20);
  }
}

async function abortWorker(workerIdx: number) {
  let iter = 0;
  while (running) {
    iter++;
    const ac = new AbortController();
    try {
      if ((iter + workerIdx) % 3 === 0) {
        // Abort BEFORE response headers arrive (tests dangling Promise<Response> leak)
        const timer = setTimeout(() => ac.abort(), 40);
        try {
          await fetch(`${proxyBase}/slow-headers?ms=1500`, {
            headers: { Host: "slow.example.test" },
            signal: ac.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      } else {
        // Abort mid-stream after 1-3 chunks
        const res = await fetch(`${proxyBase}/stream?mb=10&delayMs=5`, {
          headers: { Host: "slow.example.test" },
          signal: ac.signal,
        });
        if (res.body) {
          const reader = res.body.getReader();
          for (let c = 0; c < 2; c++) {
            const { done } = await reader.read();
            if (done) break;
          }
          ac.abort();
          await reader.cancel().catch(() => {});
        }
      }
      totals.abortsOk++;
      win.abortsOk++;
    } catch (err) {
      if (ac.signal.aborted) {
        totals.abortsOk++;
        win.abortsOk++;
      } else if (running) {
        totals.slowErr++;
        win.slowErr++;
        if (isRefusedError(err)) {
          totals.refusedErr++;
          win.refusedErr++;
        }
      }
    }
    await Bun.sleep(30);
  }
}

async function slowReaderWorker() {
  const expectedBytes = 512 * 1024;
  while (running) {
    try {
      const res = await fetch(`${proxyBase}/stream?mb=0.5&delayMs=2`, {
        headers: { Host: "slow.example.test" },
      });
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel().catch(() => {});
        totals.slowErr++;
        win.slowErr++;
      } else {
        let total = 0;
        const reader = res.body.getReader();
        while (running) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          await Bun.sleep(25); // slow consumer backpressure
        }
        if (running) {
          if (total === expectedBytes) {
            totals.slowOk++;
            win.slowOk++;
            totals.bytesTransferred += total;
            win.bytes += total;
          } else {
            totals.slowErr++;
            win.slowErr++;
          }
        }
      }
    } catch (err) {
      if (running) {
        totals.slowErr++;
        win.slowErr++;
        if (isRefusedError(err)) {
          totals.refusedErr++;
          win.refusedErr++;
        }
      }
    }
    await Bun.sleep(50);
  }
}

async function killTrafficWorker() {
  let iter = 0;
  while (running) {
    iter++;
    try {
      const path = iter % 2 === 0 ? "/slow-headers?ms=300" : "/stream?mb=0.5&delayMs=10";
      const res = await fetch(`${proxyBase}${path}`, {
        headers: { Host: "kill.example.test" },
      });
      if (res.status === 200) {
        await res.arrayBuffer();
        totals.killOk++;
        win.killOk++;
      } else {
        await res.arrayBuffer().catch(() => {});
        totals.killErr++;
        win.killErr++;
      }
    } catch {
      if (running) {
        totals.killErr++;
        win.killErr++;
      }
    }
    await Bun.sleep(20);
  }
}

// WebSocket fleet: 2,000 - 5,000 open sockets exchanging messages
interface WsSlot {
  id: number;
  ws: WebSocket | null;
  open: boolean;
  inflightSentAt: number;
}

const wsSlots: WsSlot[] = [];
let wsOpenCount = 0;

function connectWsSlot(slot: WsSlot, isReconnect = false) {
  if (!running) return;
  if (isReconnect) {
    totals.wsReconnects++;
    win.wsReconnects++;
  }
  const ws = new WebSocket(`${proxyWsBase}/ws`, {
    headers: { Host: "app.example.test" },
  } as unknown as string[]);
  slot.ws = ws;
  slot.open = false;
  slot.inflightSentAt = 0;

  ws.onopen = () => {
    if (!running) {
      ws.close(1000);
      return;
    }
    slot.open = true;
    wsOpenCount++;
  };

  ws.onmessage = () => {
    if (slot.inflightSentAt > 0) {
      const rtt = performance.now() - slot.inflightSentAt;
      slot.inflightSentAt = 0;
      win.wsLatencies.push(rtt);
    }
    totals.wsMessagesEchoed++;
  };

  ws.onerror = () => {
    if (running && Date.now() > inHandoffWindowUntil) {
      totals.wsErr++;
      win.wsErr++;
    }
  };

  ws.onclose = (ev) => {
    if (slot.open) {
      slot.open = false;
      wsOpenCount--;
    }
    slot.ws = null;
    if (!running) return;
    if (ev.code === 1001 || Date.now() <= inHandoffWindowUntil) {
      totals.wsHandoffCloses++;
    } else if (ev.code !== 1000) {
      totals.wsErr++;
      win.wsErr++;
    }
    setTimeout(() => connectWsSlot(slot, true), 150 + Math.floor(Math.random() * 400));
  };
}

async function startWsFleet() {
  for (let i = 0; i < config.wsCount; i++) {
    wsSlots.push({ id: i, ws: null, open: false, inflightSentAt: 0 });
  }
  const batchSize = 100;
  for (let i = 0; i < wsSlots.length && running; i += batchSize) {
    const end = Math.min(wsSlots.length, i + batchSize);
    for (let j = i; j < end; j++) {
      connectWsSlot(wsSlots[j]!, false);
    }
    await Bun.sleep(60);
  }
}

const wsBinaryPayload = new Uint8Array(16 * 1024);
for (let i = 0; i < wsBinaryPayload.length; i++) wsBinaryPayload[i] = (i * 13) & 0xff;

let wsCursor = 0;
function startWsTrafficLoop() {
  const batchPerTick = Math.max(20, Math.ceil(config.wsCount / 40));
  return setInterval(() => {
    if (!running || wsSlots.length === 0) return;
    const now = performance.now();
    for (let k = 0; k < batchPerTick; k++) {
      const slot = wsSlots[wsCursor % wsSlots.length]!;
      wsCursor++;
      if (slot.open && slot.ws && slot.ws.readyState === WebSocket.OPEN && slot.inflightSentAt === 0) {
        slot.inflightSentAt = now;
        try {
          if (wsCursor % 20 === 0) {
            slot.ws.send(wsBinaryPayload);
          } else {
            slot.ws.send(`ping:${slot.id}:${Math.floor(now)}`);
          }
        } catch {
          slot.inflightSentAt = 0;
        }
      }
    }
  }, 50);
}

async function triggerSwap() {
  if (!activeProxy || !running || handoffInProgress || swapInProgress) return;
  swapInProgress = true;
  try {
    const expectedNext: "blue" | "green" = activeSlot === "blue" ? "green" : "blue";
    totals.swapsAttempted++;
    inSwapWindowUntil = Date.now() + 2500;
    try {
      activeProxy.kill("SIGUSR1");
    } catch {}
    activeSlot = expectedNext;

    let verified = false;
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(50);
      try {
        const res = await fetch(`${proxyBase}/ping`, {
          headers: { Host: "app.example.test" },
        });
        if (res.status === 200) {
          const data = (await res.json()) as { backend?: string };
          if (data.backend === expectedNext) {
            verified = true;
            break;
          }
        }
      } catch {}
    }
    if (verified) totals.swapsVerified++;
    recordEvent({ event: "swap", slot: expectedNext, verified, proxyPid: activeProxy.pid });
  } finally {
    swapInProgress = false;
  }
}

async function triggerBackendKill() {
  if (!killBackendProc || !running) return;
  totals.killsTriggered++;
  const oldPid = killBackendProc.pid;
  try {
    killBackendProc.kill("SIGKILL");
  } catch {}
  await killBackendProc.exited.catch(() => {});
  spawnedProcs.delete(killBackendProc);
  await Bun.sleep(250);
  if (!running) return;
  killBackendProc = await spawnBackend("kill", config.killPort, 10);
  recordEvent({ event: "backend_kill", oldPid, newPid: killBackendProc.pid });
}

async function triggerHandoff() {
  if (!activeProxy || !running || handoffInProgress || swapInProgress) return;
  handoffInProgress = true;
  totals.handoffsAttempted++;
  const oldProxy = activeProxy;
  inHandoffWindowUntil = Date.now() + 6000;
  const t0 = Date.now();
  try {
    const newProxy = await spawnProxy(activeSlot);
    activeProxy = newProxy;
    await Bun.sleep(150);
    oldProxy.kill("SIGTERM");

    const exitCode = await Promise.race([
      oldProxy.exited,
      Bun.sleep(20_000).then(() => -999),
    ]);
    const drainMs = Date.now() - t0;
    if (exitCode === -999) {
      oldProxy.kill("SIGKILL");
      await oldProxy.exited.catch(() => {});
    }
    spawnedProcs.delete(oldProxy);
    const ok = exitCode === 0;
    if (ok) totals.handoffsSucceeded++;
    recordEvent({
      event: "handoff",
      oldPid: oldProxy.pid,
      newPid: newProxy.pid,
      drainMs,
      exitCode,
      ok,
    });
  } catch (err) {
    recordEvent({
      event: "handoff_failed",
      err: err instanceof Error ? err.message : String(err),
    });
  } finally {
    handoffInProgress = false;
  }
}

async function cleanupAll() {
  running = false;
  for (const slot of wsSlots) {
    try {
      slot.ws?.close(1000);
    } catch {}
  }
  for (const proc of Array.from(spawnedProcs)) {
    try {
      proc.kill("SIGTERM");
    } catch {}
  }
  await Bun.sleep(400);
  for (const proc of Array.from(spawnedProcs)) {
    try {
      proc.kill("SIGKILL");
    } catch {}
  }
}

process.on("SIGINT", async () => {
  await cleanupAll();
  process.exit(130);
});
process.on("SIGTERM", async () => {
  await cleanupAll();
  process.exit(143);
});

async function main() {
  console.log(
    `[soak] starting label=${config.label} proxy=${config.proxyBin} duration=${config.durationSec}s ws=${config.wsCount} port=${config.proxyPort}`,
  );
  recordEvent({ event: "start", config });

  // 1. Spawn backends
  const blueBackend = await spawnBackend("blue", config.bluePort);
  const greenBackend = await spawnBackend("green", config.greenPort);
  const slowBackend = await spawnBackend("slow", config.slowPort, 5);
  killBackendProc = await spawnBackend("kill", config.killPort, 10);
  void blueBackend;
  void greenBackend;
  void slowBackend;

  // 2. Spawn initial proxy
  activeProxy = await spawnProxy("blue");
  const startedMs = Date.now();

  // Monitor unexpected proxy crashes
  const watchProxyCrash = (proc: Subprocess) => {
    void proc.exited.then((code) => {
      if (running && activeProxy === proc) {
        totals.proxyCrashes++;
        recordEvent({ event: "proxy_crash", pid: proc.pid, code });
      }
    });
  };
  watchProxyCrash(activeProxy);

  // 3. Start WebSocket fleet + workers
  const wsFleetReady = startWsFleet();
  const wsTicker = startWsTrafficLoop();

  const workers: Promise<void>[] = [];
  for (let i = 0; i < config.getConcurrency; i++) workers.push(getWorker());
  for (let i = 0; i < config.downloadConcurrency; i++) workers.push(downloadWorker());
  for (let i = 0; i < config.uploadConcurrency; i++) workers.push(uploadWorker());
  for (let i = 0; i < config.abortConcurrency; i++) workers.push(abortWorker(i));
  for (let i = 0; i < config.slowReaderConcurrency; i++) workers.push(slowReaderWorker());
  for (let i = 0; i < config.killTrafficConcurrency; i++) workers.push(killTrafficWorker());

  // 4. Periodic swap, kill, and handoff schedulers
  const swapTimer =
    config.swapIntervalSec > 0
      ? setInterval(() => void triggerSwap(), config.swapIntervalSec * 1000)
      : null;
  const killTimer =
    config.killIntervalSec > 0
      ? setInterval(() => void triggerBackendKill(), config.killIntervalSec * 1000)
      : null;
  const handoffTimer =
    config.handoffIntervalSec > 0
      ? setInterval(() => {
          void triggerHandoff().then(() => {
            if (activeProxy) watchProxyCrash(activeProxy);
          });
        }, config.handoffIntervalSec * 1000)
      : null;

  // 5. Sampler loop (every 10 s)
  let prevPid = activeProxy.pid;
  let prevCpuTicks = readProcMetrics(prevPid)?.cpuTicks ?? 0;
  let prevSampleMs = Date.now();
  const ticksPerSec = 100; // Linux USER_HZ is 100

  const sampleOnce = () => {
    const now = Date.now();
    const elapsedSec = Math.round((now - startedMs) / 1000);
    const pid = activeProxy?.pid ?? 0;
    const pm = pid ? readProcMetrics(pid) : null;

    let cpuPct = 0;
    const dtSec = Math.max(0.1, (now - prevSampleMs) / 1000);
    if (pm) {
      if (pid === prevPid && pm.cpuTicks >= prevCpuTicks) {
        cpuPct = ((pm.cpuTicks - prevCpuTicks) / ticksPerSec / dtSec) * 100;
      }
      prevPid = pid;
      prevCpuTicks = pm.cpuTicks;
    }
    prevSampleMs = now;

    const getSorted = win.getLatencies.sort((a, b) => a - b);
    const wsSorted = win.wsLatencies.sort((a, b) => a - b);

    const row = {
      elapsed_sec: elapsedSec,
      ts: new Date(now).toISOString(),
      proxy_pid: pid,
      rss_mb: pm ? (pm.rssKb / 1024).toFixed(2) : "0",
      pss_mb: pm ? (pm.pssKb / 1024).toFixed(2) : "0",
      anon_mb: pm ? (pm.anonKb / 1024).toFixed(2) : "0",
      fds: pm?.fds ?? 0,
      threads: pm?.threads ?? 0,
      cpu_pct: cpuPct.toFixed(1),
      ws_open: wsOpenCount,
      get_ok: win.getOk,
      dl_ok: win.dlOk,
      ul_ok: win.ulOk,
      aborts_ok: win.abortsOk,
      slow_ok: win.slowOk,
      kill_ok: win.killOk,
      kill_err: win.killErr,
      app_err: win.appErr,
      slow_err: win.slowErr,
      refused_err: win.refusedErr,
      ws_err: win.wsErr,
      ws_reconnects: win.wsReconnects,
      get_p50_ms: percentile(getSorted, 50).toFixed(2),
      get_p95_ms: percentile(getSorted, 95).toFixed(2),
      get_p99_ms: percentile(getSorted, 99).toFixed(2),
      get_max_ms: (getSorted[getSorted.length - 1] ?? 0).toFixed(2),
      ws_p99_ms: percentile(wsSorted, 99).toFixed(2),
      bytes_mb: (win.bytes / (1024 * 1024)).toFixed(2),
    };

    appendFileSync(csvPath, Object.values(row).join(",") + "\n");
    console.log(
      `[t=${String(elapsedSec).padStart(5)}s] pid=${pid} RSS=${row.rss_mb}MB FDs=${row.fds} CPU=${row.cpu_pct}% WS=${row.ws_open} GET=${row.get_ok} DL=${row.dl_ok} UL=${row.ul_ok} ABORT=${row.aborts_ok} p99=${row.get_p99_ms}ms wsP99=${row.ws_p99_ms}ms appErr=${row.app_err} refused=${row.refused_err} killErr=${row.kill_err}`,
    );

    win = {
      getOk: 0,
      dlOk: 0,
      ulOk: 0,
      abortsOk: 0,
      slowOk: 0,
      killOk: 0,
      killErr: 0,
      appErr: 0,
      slowErr: 0,
      refusedErr: 0,
      wsErr: 0,
      wsReconnects: 0,
      bytes: 0,
      getLatencies: [],
      wsLatencies: [],
    };
  };

  await wsFleetReady;
  // Take t=0 sample right after fleet starts connecting
  sampleOnce();

  const endAt = startedMs + config.durationSec * 1000;
  while (Date.now() < endAt && running) {
    const nextTick = Math.min(endAt, Date.now() + config.sampleIntervalSec * 1000);
    await Bun.sleep(Math.max(50, nextTick - Date.now()));
    sampleOnce();
  }

  if (swapTimer) clearInterval(swapTimer);
  if (killTimer) clearInterval(killTimer);
  if (handoffTimer) clearInterval(handoffTimer);
  clearInterval(wsTicker);

  running = false;
  await Promise.race([Promise.allSettled(workers), Bun.sleep(3000)]);
  await cleanupAll();

  const summary = {
    label: config.label,
    config,
    durationActualSec: Math.round((Date.now() - startedMs) / 1000),
    totals,
  };
  writeFileSync(join(config.outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  recordEvent({ event: "done", totals });

  generateReport(config.outDir);
  console.log(`[soak] finished label=${config.label}. Report written to ${config.outDir}/report.md`);
}

await main();
