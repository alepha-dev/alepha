/**
 * Pure parsers for what Linux (`/proc`) and macOS (`sysctl`, `vm_stat`,
 * `netstat`) print, one per source. Each takes the text and returns numbers,
 * or undefined for what it cannot read: a gauge missing from a frame is
 * better than a gauge that lies.
 */

const num = (text: string | undefined): number | undefined => {
  if (text === undefined) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
};

/** `/proc/loadavg`: `0.52 0.58 0.59 1/389 12345`. */
export const parseLoadavg = (text: string) => {
  const [one, five, fifteen] = text.trim().split(/\s+/);
  return { one: num(one), five: num(five), fifteen: num(fifteen) };
};

/** `sysctl -n vm.loadavg`: `{ 1.83 1.92 2.03 }`. */
export const parseSysctlLoadavg = (text: string) =>
  parseLoadavg(text.replace(/[{}]/g, " "));

/**
 * `/proc/meminfo`, in bytes: total, available (what can be used without
 * swapping), swap total and free.
 */
export const parseMeminfo = (text: string) => {
  const kb: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const match = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (match?.[1] && match[2]) kb[match[1]] = Number(match[2]);
  }
  const bytes = (key: string) =>
    kb[key] === undefined ? undefined : (kb[key] as number) * 1024;
  return {
    total: bytes("MemTotal"),
    available: bytes("MemAvailable"),
    swapTotal: bytes("SwapTotal"),
    swapFree: bytes("SwapFree"),
  };
};

/**
 * The `cpu` line of `/proc/stat`: busy and total jiffies. CPU use is the
 * ratio of their deltas between two readings.
 */
export const parseProcStat = (text: string) => {
  const line = text.split("\n").find((it) => it.startsWith("cpu "));
  if (!line) return undefined;
  const fields = line.trim().split(/\s+/).slice(1).map(Number);
  if (fields.length < 4 || fields.some((it) => !Number.isFinite(it))) {
    return undefined;
  }
  // user nice system idle iowait irq softirq steal (guest is in user).
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
  const total = fields.slice(0, 8).reduce((sum, it) => sum + it, 0);
  return { busy: total - idle, total };
};

/** Percent busy between two `/proc/stat` readings. */
export const cpuPercent = (
  before: { busy: number; total: number },
  after: { busy: number; total: number },
): number | undefined => {
  const total = after.total - before.total;
  if (total <= 0) return undefined;
  return round(((after.busy - before.busy) / total) * 100);
};

/** `/proc/uptime`: `12345.67 54321.00`, seconds. */
export const parseUptime = (text: string) => num(text.trim().split(/\s+/)[0]);

/** `sysctl -n kern.boottime`: `{ sec = 1700000000, usec = 12345 } ...`. */
export const parseBoottime = (text: string) =>
  num(/sec\s*=\s*(\d+)/.exec(text)?.[1]);

/**
 * `/proc/net/dev`: bytes received and sent, summed over every interface
 * but loopback.
 */
export const parseNetDev = (text: string) => {
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const line of text.split("\n").slice(2)) {
    const [name, rest] = line.split(":");
    if (!name || rest === undefined || name.trim() === "lo") continue;
    const fields = rest.trim().split(/\s+/).map(Number);
    if (fields.length < 9) continue;
    rx += fields[0] ?? 0;
    tx += fields[8] ?? 0;
    seen = true;
  }
  return seen ? { rx, tx } : undefined;
};

/**
 * `netstat -ibn` on macOS: the `<Link#n>` row of each interface carries its
 * byte counters (the address rows repeat them). Loopback left out.
 */
export const parseNetstatIb = (text: string) => {
  const lines = text.trim().split("\n");
  const header = lines[0]?.trim().split(/\s+/) ?? [];
  const ibytes = header.indexOf("Ibytes");
  const obytes = header.indexOf("Obytes");
  if (ibytes < 0 || obytes < 0) return undefined;
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const line of lines.slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (!fields[2]?.startsWith("<Link#") || fields[0]?.startsWith("lo")) {
      continue;
    }
    // A row with no address has one field fewer than the header.
    const shift = fields.length < header.length ? -1 : 0;
    rx += Number(fields[ibytes + shift]) || 0;
    tx += Number(fields[obytes + shift]) || 0;
    seen = true;
  }
  return seen ? { rx, tx } : undefined;
};

/**
 * `vm_stat` on macOS, in bytes: memory in use the way Activity Monitor
 * counts it (active, wired, compressed).
 */
export const parseVmStat = (text: string) => {
  const pageSize = num(/page size of (\d+) bytes/.exec(text)?.[1]) ?? 4096;
  const pages = (label: string) =>
    num(new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text)?.[1]);
  const active = pages("Pages active");
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor") ?? 0;
  if (active === undefined || wired === undefined) return undefined;
  return { used: (active + wired + compressed) * pageSize };
};

/** `sysctl -n vm.swapusage`: `total = 2048.00M  used = 1024.50M  free = ...`. */
export const parseSwapUsage = (text: string) => {
  const read = (key: string) => {
    const match = new RegExp(`${key} = ([\\d.]+)([KMG])`).exec(text);
    if (!match?.[1] || !match[2]) return undefined;
    const scale = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[
      match[2] as "K" | "M" | "G"
    ];
    return Math.round(Number(match[1]) * scale);
  };
  return { total: read("total"), used: read("used") };
};

/** One decimal: enough for a chart, short on the wire. */
export const round = (value: number) => Math.round(value * 10) / 10;

export const percent = (part: number, whole: number) =>
  whole > 0 ? round((part / whole) * 100) : undefined;
