/**
 * Parses samples.csv + summary.json from one or two soak runs (Bun & Go),
 * checks the #Q4985 pass criteria, and writes:
 *   - report.md  (Markdown summary + tables + pass/fail check)
 *   - charts.svg (Multi-panel SVG: RSS MB, Open FDs, GET p99 ms over time)
 *
 * Usage:
 *   bun soak-proxy/report.ts <dir>
 *   bun soak-proxy/report.ts --compare <bun-dir> <go-dir> <out-md>
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SampleRow {
  elapsedSec: number;
  ts: string;
  pid: number;
  rssMb: number;
  pssMb: number;
  anonMb: number;
  fds: number;
  threads: number;
  cpuPct: number;
  wsOpen: number;
  getOk: number;
  dlOk: number;
  ulOk: number;
  abortsOk: number;
  slowOk: number;
  killOk: number;
  killErr: number;
  appErr: number;
  slowErr: number;
  refusedErr: number;
  wsErr: number;
  wsReconnects: number;
  getP50Ms: number;
  getP95Ms: number;
  getP99Ms: number;
  getMaxMs: number;
  wsP99Ms: number;
  bytesMb: number;
}

export interface RunSummary {
  label: string;
  durationActualSec: number;
  config: {
    durationSec: number;
    sampleIntervalSec?: number;
    wsCount: number;
    warmupWindowSec: number;
  };
  totals: Record<string, number>;
}

export function loadSamples(dir: string): SampleRow[] {
  const raw = readFileSync(join(dir, "samples.csv"), "utf8").trim();
  const lines = raw.split("\n").slice(1).filter(Boolean);
  return lines.map((line) => {
    const c = line.split(",");
    return {
      elapsedSec: Number(c[0]),
      ts: c[1] ?? "",
      pid: Number(c[2]),
      rssMb: Number(c[3]),
      pssMb: Number(c[4]),
      anonMb: Number(c[5]),
      fds: Number(c[6]),
      threads: Number(c[7]),
      cpuPct: Number(c[8]),
      wsOpen: Number(c[9]),
      getOk: Number(c[10]),
      dlOk: Number(c[11]),
      ulOk: Number(c[12]),
      abortsOk: Number(c[13]),
      slowOk: Number(c[14]),
      killOk: Number(c[15]),
      killErr: Number(c[16]),
      appErr: Number(c[17]),
      slowErr: Number(c[18]),
      refusedErr: Number(c[19]),
      wsErr: Number(c[20]),
      wsReconnects: Number(c[21]),
      getP50Ms: Number(c[22]),
      getP95Ms: Number(c[23]),
      getP99Ms: Number(c[24]),
      getMaxMs: Number(c[25]),
      wsP99Ms: Number(c[26]),
      bytesMb: Number(c[27]),
    };
  });
}

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

export interface ComputedStats {
  warmupSecUsed: number;
  rssStartMb: number;
  rssWarmupMb: number;
  rssEndMb: number;
  rssMaxMb: number;
  rssGrowthPct: number;
  fdsWarmup: number;
  fdsEnd: number;
  fdsMax: number;
  fdsGrowthPct: number;
  getP50MedianMs: number;
  getP99MedianMs: number;
  getP99MaxMs: number;
  wsP99MedianMs: number;
  cpuMedianPct: number;
  wsOpenMedian: number;
}

export function computeStats(rows: SampleRow[], configuredWarmupSec: number): ComputedStats {
  const maxElapsed = rows[rows.length - 1]?.elapsedSec ?? 0;
  // For runs >= 3 hours, use hour-2 (7200s); for shorter runs, use 25% mark as warmup baseline.
  const warmupSecUsed =
    maxElapsed >= configuredWarmupSec + 600
      ? configuredWarmupSec
      : Math.max(30, Math.round(maxElapsed * 0.25));

  const postWarmup = rows.filter((r) => r.elapsedSec >= warmupSecUsed && r.rssMb > 0);
  const headSlice = postWarmup.slice(0, Math.max(1, Math.min(6, Math.ceil(postWarmup.length * 0.15))));
  const tailSlice = postWarmup.slice(-Math.max(1, Math.min(6, Math.ceil(postWarmup.length * 0.15))));

  const rssStartMb = rows.find((r) => r.rssMb > 0)?.rssMb ?? 0;
  const rssWarmupMb = median(headSlice.map((r) => r.rssMb));
  const rssEndMb = median(tailSlice.map((r) => r.rssMb));
  const rssMaxMb = Math.max(0, ...rows.map((r) => r.rssMb));
  const rssGrowthPct = rssWarmupMb > 0 ? ((rssEndMb - rssWarmupMb) / rssWarmupMb) * 100 : 0;

  const fdsWarmup = median(headSlice.map((r) => r.fds));
  const fdsEnd = median(tailSlice.map((r) => r.fds));
  const fdsMax = Math.max(0, ...rows.map((r) => r.fds));
  const fdsGrowthPct = fdsWarmup > 0 ? ((fdsEnd - fdsWarmup) / fdsWarmup) * 100 : 0;

  const steady = postWarmup.length > 0 ? postWarmup : rows;
  return {
    warmupSecUsed,
    rssStartMb,
    rssWarmupMb,
    rssEndMb,
    rssMaxMb,
    rssGrowthPct,
    fdsWarmup,
    fdsEnd,
    fdsMax,
    fdsGrowthPct,
    getP50MedianMs: median(steady.map((r) => r.getP50Ms)),
    getP99MedianMs: median(steady.map((r) => r.getP99Ms)),
    getP99MaxMs: Math.max(0, ...steady.map((r) => r.getP99Ms)),
    wsP99MedianMs: median(steady.map((r) => r.wsP99Ms)),
    cpuMedianPct: median(steady.map((r) => r.cpuPct)),
    wsOpenMedian: median(steady.map((r) => r.wsOpen)),
  };
}

function renderSvgChart(title: string, rows: SampleRow[]): string {
  const width = 920;
  const panelH = 190;
  const padL = 70;
  const padR = 25;
  const padT = 30;
  const padB = 30;
  const totalH = panelH * 3 + 40;
  const maxT = Math.max(1, rows[rows.length - 1]?.elapsedSec ?? 1);

  const panels: Array<{
    label: string;
    color: string;
    unit: string;
    extract: (r: SampleRow) => number;
  }> = [
    { label: "Proxy RSS (MB)", color: "#2563eb", unit: "MB", extract: (r) => r.rssMb },
    { label: "Proxy Open FDs", color: "#059669", unit: "fds", extract: (r) => r.fds },
    { label: "HTTP GET p99 Latency (ms)", color: "#d97706", unit: "ms", extract: (r) => r.getP99Ms },
  ];

  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalH}" viewBox="0 0 ${width} ${totalH}" style="background:#ffffff;font-family:monospace">`,
    `<text x="${padL}" y="22" font-size="14" font-weight="bold" fill="#111827">${title}</text>`,
  ];

  panels.forEach((panel, idx) => {
    const yOff = 32 + idx * panelH;
    const plotW = width - padL - padR;
    const plotH = panelH - padT - padB;
    const vals = rows.map(panel.extract);
    const maxV = Math.max(1, ...vals) * 1.1;

    const pts = rows
      .map((r) => {
        const x = padL + (r.elapsedSec / maxT) * plotW;
        const y = yOff + padT + plotH - (panel.extract(r) / maxV) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    svgParts.push(
      `<text x="${padL}" y="${yOff + 18}" font-size="12" fill="#374151">${panel.label} (max ${Math.max(0, ...vals).toFixed(1)} ${panel.unit})</text>`,
    );
    svgParts.push(
      `<rect x="${padL}" y="${yOff + padT}" width="${plotW}" height="${plotH}" fill="#f9fafb" stroke="#e5e7eb"/>`,
    );
    for (let g = 0; g <= 4; g++) {
      const gy = yOff + padT + (plotH * g) / 4;
      const v = maxV * (1 - g / 4);
      svgParts.push(
        `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${padL + plotW}" y2="${gy.toFixed(1)}" stroke="#e5e7eb" stroke-dasharray="3,3"/>`,
      );
      svgParts.push(
        `<text x="${padL - 6}" y="${(gy + 4).toFixed(1)}" font-size="10" text-anchor="end" fill="#6b7280">${v.toFixed(0)}</text>`,
      );
    }
    if (pts) {
      svgParts.push(
        `<polyline fill="none" stroke="${panel.color}" stroke-width="2" points="${pts}"/>`,
      );
    }
    svgParts.push(
      `<text x="${padL + plotW}" y="${yOff + panelH - 8}" font-size="10" text-anchor="end" fill="#6b7280">elapsed: 0s .. ${maxT}s</text>`,
    );
  });

  svgParts.push("</svg>");
  return svgParts.join("\n");
}

export interface PidWindowStats {
  pid: number;
  samples: number;
  durationSec: number;
  rssAfterWarmupMb: number;
  rssEndMb: number;
  rssMaxMb: number;
  rssGrowthPct: number;
  fdsAfterWarmup: number;
  fdsEnd: number;
  fdsMax: number;
}

export function computePerPidStats(rows: SampleRow[]): PidWindowStats[] {
  const byPid = new Map<number, SampleRow[]>();
  for (const r of rows) {
    if (r.pid <= 0 || r.rssMb <= 0) continue;
    const list = byPid.get(r.pid) ?? [];
    list.push(r);
    byPid.set(r.pid, list);
  }
  const out: PidWindowStats[] = [];
  for (const [pid, list] of byPid) {
    const startSec = list[0]!.elapsedSec;
    const endSec = list[list.length - 1]!.elapsedSec;
    const skip = Math.min(2, Math.floor(list.length * 0.25));
    const steady = list.slice(skip);
    const head = steady.slice(0, Math.max(1, Math.min(3, Math.ceil(steady.length * 0.2))));
    const tail = steady.slice(-Math.max(1, Math.min(3, Math.ceil(steady.length * 0.2))));
    const rssAfterWarmupMb = median(head.map((r) => r.rssMb));
    const rssEndMb = median(tail.map((r) => r.rssMb));
    const rssMaxMb = Math.max(0, ...list.map((r) => r.rssMb));
    const rssGrowthPct =
      rssAfterWarmupMb > 0 ? ((rssEndMb - rssAfterWarmupMb) / rssAfterWarmupMb) * 100 : 0;
    const fdsAfterWarmup = median(head.map((r) => r.fds));
    const fdsEnd = median(tail.map((r) => r.fds));
    const fdsMax = Math.max(0, ...list.map((r) => r.fds));
    out.push({
      pid,
      samples: list.length,
      durationSec: Math.max(0, endSec - startSec),
      rssAfterWarmupMb,
      rssEndMb,
      rssMaxMb,
      rssGrowthPct,
      fdsAfterWarmup,
      fdsEnd,
      fdsMax,
    });
  }
  return out;
}

export function generateReport(dir: string) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")) as RunSummary;
  const rows = loadSamples(dir);
  const stats = computeStats(rows, summary.config.warmupWindowSec);
  const perPid = computePerPidStats(rows);
  const t = summary.totals;
  const sampleSec = summary.config.sampleIntervalSec ?? 10;

  const rssPass = stats.rssGrowthPct <= 10;
  const fdsPass = stats.fdsGrowthPct <= 10;
  const noCrash = (t.proxyCrashes ?? 0) === 0;
  const noRefused = (t.refusedErr ?? 0) === 0;
  const noSwapHandoffErr = (t.swapWindowErr ?? 0) === 0 && (t.handoffWindowErr ?? 0) === 0;

  const pidRows = perPid.map(
    (p) =>
      `| ${p.pid} | ${p.durationSec}s (${p.samples}) | ${p.rssAfterWarmupMb.toFixed(1)} -> ${p.rssEndMb.toFixed(1)} MB (${p.rssGrowthPct >= 0 ? "+" : ""}${p.rssGrowthPct.toFixed(1)}%, peak ${p.rssMaxMb.toFixed(1)} MB) | ${p.fdsAfterWarmup.toFixed(0)} -> ${p.fdsEnd.toFixed(0)} (peak ${p.fdsMax}) |`,
  );

  const md = [
    `# Soak Report: ${summary.label}`,
    "",
    `- Duration: **${summary.durationActualSec}s** (target WS fleet: ${summary.config.wsCount}, median open: ${stats.wsOpenMedian}, sample interval: ${sampleSec}s)`,
    `- Warm-up baseline window: **t >= ${stats.warmupSecUsed}s**`,
    "",
    "## Pass Criteria Check",
    "",
    `| Criterion | Measured | Threshold | Result |`,
    `| --- | --- | --- | --- |`,
    `| RSS plateau growth (baseline -> end) | ${stats.rssWarmupMb.toFixed(1)} MB -> ${stats.rssEndMb.toFixed(1)} MB (${stats.rssGrowthPct >= 0 ? "+" : ""}${stats.rssGrowthPct.toFixed(1)}%, peak ${stats.rssMaxMb.toFixed(1)} MB) | <= +10% | ${rssPass ? "PASS" : "FAIL"} |`,
    `| Open FDs plateau growth | ${stats.fdsWarmup.toFixed(0)} -> ${stats.fdsEnd.toFixed(0)} (${stats.fdsGrowthPct >= 0 ? "+" : ""}${stats.fdsGrowthPct.toFixed(1)}%, peak ${stats.fdsMax}) | <= +10% | ${fdsPass ? "PASS" : "FAIL"} |`,
    `| Proxy crashes | ${t.proxyCrashes ?? 0} | 0 | ${noCrash ? "PASS" : "FAIL"} |`,
    `| Refused connections | ${t.refusedErr ?? 0} | 0 | ${noRefused ? "PASS" : "FAIL"} |`,
    `| Swap / handoff window errors | swap=${t.swapWindowErr ?? 0}, handoff=${t.handoffWindowErr ?? 0} | 0 | ${noSwapHandoffErr ? "PASS" : "FAIL"} |`,
    "",
    "## Per-PID Memory & FD Stability (Single-Process Lifetimes)",
    "",
    "| PID | Window (samples) | RSS (post-warmup -> end) | Open FDs (post-warmup -> end) |",
    "| --- | --- | --- | --- |",
    ...pidRows,
    "",
    "## Throughput & Latency",
    "",
    `- Small GETs: **${t.getOk}** ok, **${t.appErr}** app errors`,
    `- 10 MB streamed downloads: **${t.dlOk}** ok`,
    `- 1 MB streamed uploads: **${t.ulOk}** ok`,
    `- Aborted mid-response / pre-header requests: **${t.abortsOk}**`,
    `- Slow-reader downloads: **${t.slowOk}** ok, **${t.slowErr}** errors`,
    `- Killable backend: **${t.killsTriggered}** SIGKILLs, **${t.killOk}** ok, **${t.killErr}** expected errors`,
    `- Swaps: **${t.swapsVerified}/${t.swapsAttempted}** verified`,
    `- Handoffs (reusePort): **${t.handoffsSucceeded}/${t.handoffsAttempted}** clean drains`,
    `- WebSockets: **${t.wsMessagesEchoed}** echoed messages, **${t.wsHandoffCloses}** handoff 1001 closes, **${t.wsReconnects}** reconnects, **${t.wsErr}** unexpected WS errors`,
    `- Total streamed bytes: **${((t.bytesTransferred ?? 0) / (1024 * 1024 * 1024)).toFixed(2)} GiB**`,
    `- GET latency (post-warmup median of ${sampleSec} s windows): p50 **${stats.getP50MedianMs.toFixed(2)} ms**, p99 **${stats.getP99MedianMs.toFixed(2)} ms** (max window p99: **${stats.getP99MaxMs.toFixed(2)} ms**)`,
    `- WS echo RTT p99 (median of ${sampleSec} s windows): **${stats.wsP99MedianMs.toFixed(2)} ms**`,
    `- Proxy CPU (median): **${stats.cpuMedianPct.toFixed(1)}%**`,
    "",
  ].join("\n");

  writeFileSync(join(dir, "report.md"), md);
  writeFileSync(join(dir, "charts.svg"), renderSvgChart(`Soak Test: ${summary.label}`, rows));
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args[0] === "--compare" && args[1] && args[2] && args[3]) {
    const bunSum = JSON.parse(readFileSync(join(args[1], "summary.json"), "utf8")) as RunSummary;
    const goSum = JSON.parse(readFileSync(join(args[2], "summary.json"), "utf8")) as RunSummary;
    const bunStats = computeStats(loadSamples(args[1]), bunSum.config.warmupWindowSec);
    const goStats = computeStats(loadSamples(args[2]), goSum.config.warmupWindowSec);
    const p99Ratio = goStats.getP99MedianMs > 0 ? bunStats.getP99MedianMs / goStats.getP99MedianMs : 0;

    const md = [
      "# Bun vs Go Bay Proxy Soak Comparison (#Q4985)",
      "",
      "| Metric | Bun 1.4.x | Go Bay | Pass Criterion |",
      "| --- | --- | --- | --- |",
      `| Duration | ${bunSum.durationActualSec}s | ${goSum.durationActualSec}s | - |`,
      `| RSS baseline -> end (growth) | ${bunStats.rssWarmupMb.toFixed(1)} -> ${bunStats.rssEndMb.toFixed(1)} MB (${bunStats.rssGrowthPct.toFixed(1)}%) | ${goStats.rssWarmupMb.toFixed(1)} -> ${goStats.rssEndMb.toFixed(1)} MB (${goStats.rssGrowthPct.toFixed(1)}%) | <= +10% |`,
      `| RSS peak | ${bunStats.rssMaxMb.toFixed(1)} MB | ${goStats.rssMaxMb.toFixed(1)} MB | - |`,
      `| Open FDs baseline -> end | ${bunStats.fdsWarmup.toFixed(0)} -> ${bunStats.fdsEnd.toFixed(0)} (${bunStats.fdsGrowthPct.toFixed(1)}%) | ${goStats.fdsWarmup.toFixed(0)} -> ${goStats.fdsEnd.toFixed(0)} (${goStats.fdsGrowthPct.toFixed(1)}%) | <= +10% |`,
      `| GET p99 median | ${bunStats.getP99MedianMs.toFixed(2)} ms | ${goStats.getP99MedianMs.toFixed(2)} ms | Bun <= 2x Go (${p99Ratio.toFixed(2)}x) |`,
      `| WS RTT p99 median | ${bunStats.wsP99MedianMs.toFixed(2)} ms | ${goStats.wsP99MedianMs.toFixed(2)} ms | - |`,
      `| CPU median | ${bunStats.cpuMedianPct.toFixed(1)}% | ${goStats.cpuMedianPct.toFixed(1)}% | - |`,
      `| App / refused errors | ${bunSum.totals.appErr} / ${bunSum.totals.refusedErr} | ${goSum.totals.appErr} / ${goSum.totals.refusedErr} | 0 |`,
      `| Swap / handoff errors | ${bunSum.totals.swapWindowErr} / ${bunSum.totals.handoffWindowErr} | ${goSum.totals.swapWindowErr} / ${goSum.totals.handoffWindowErr} | 0 |`,
      `| Proxy crashes | ${bunSum.totals.proxyCrashes} | ${goSum.totals.proxyCrashes} | 0 |`,
      "",
    ].join("\n");
    writeFileSync(args[3], md);
    console.log(md);
  } else if (args[0]) {
    generateReport(args[0]);
    console.log(readFileSync(join(args[0], "report.md"), "utf8"));
  } else {
    console.error("Usage: bun report.ts <dir> | --compare <bun-dir> <go-dir> <out.md>");
    process.exit(1);
  }
}
