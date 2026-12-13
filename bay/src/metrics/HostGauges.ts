import { readFile, statfs } from "node:fs/promises";
import { cpus, hostname, release, totalmem } from "node:os";

import {
  cpuPercent,
  parseBoottime,
  parseLoadavg,
  parseMeminfo,
  parseNetDev,
  parseNetstatIb,
  parseProcStat,
  parseSwapUsage,
  parseSysctlLoadavg,
  parseUptime,
  parseVmStat,
  percent,
  round,
} from "./gaugeParsers.ts";

/**
 * The machine's gauges, read natively: `/proc` and `statfs` on Linux,
 * `sysctl`, `vm_stat` and `netstat` on macOS. Names are dotted and stable,
 * values are numbers (bytes, percent, seconds):
 *
 * `load.1` `load.5` `load.15` `cpu.count` `cpu.percent` (Linux)
 * `memory.total` `memory.used` `memory.percent` `swap.total` `swap.used`
 * `disk.total` `disk.used` `disk.percent` `uptime.seconds`
 * `net.rx.bytes` `net.tx.bytes` (counters since boot)
 *
 * A source that fails leaves its gauges out of the frame.
 */
export type Gauges = Record<string, number>;

export class HostGauges {
  protected lastCpu?: { busy: number; total: number };

  /** Where `disk.*` is measured: the apps' data folder when set, else `/`. */
  public async read(diskPath = "/"): Promise<Gauges> {
    const gauges: Gauges = { "cpu.count": cpus().length };
    const set = (name: string, value: number | undefined) => {
      if (value !== undefined && Number.isFinite(value)) gauges[name] = value;
    };

    if (process.platform === "linux") {
      const load = parseLoadavg(await text("/proc/loadavg"));
      set("load.1", load.one);
      set("load.5", load.five);
      set("load.15", load.fifteen);
      const stat = parseProcStat(await text("/proc/stat"));
      if (stat && this.lastCpu)
        set("cpu.percent", cpuPercent(this.lastCpu, stat));
      if (stat) this.lastCpu = stat;
      const mem = parseMeminfo(await text("/proc/meminfo"));
      if (mem.total !== undefined && mem.available !== undefined) {
        set("memory.total", mem.total);
        set("memory.used", mem.total - mem.available);
        set("memory.percent", percent(mem.total - mem.available, mem.total));
      }
      if (mem.swapTotal !== undefined && mem.swapFree !== undefined) {
        set("swap.total", mem.swapTotal);
        set("swap.used", mem.swapTotal - mem.swapFree);
      }
      set(
        "uptime.seconds",
        round(parseUptime(await text("/proc/uptime")) ?? Number.NaN),
      );
      const net = parseNetDev(await text("/proc/net/dev"));
      set("net.rx.bytes", net?.rx);
      set("net.tx.bytes", net?.tx);
    } else if (process.platform === "darwin") {
      const load = parseSysctlLoadavg(
        await command(["sysctl", "-n", "vm.loadavg"]),
      );
      set("load.1", load.one);
      set("load.5", load.five);
      set("load.15", load.fifteen);
      const total = totalmem();
      const used = parseVmStat(await command(["vm_stat"]))?.used;
      set("memory.total", total);
      set("memory.used", used);
      if (used !== undefined) set("memory.percent", percent(used, total));
      const swap = parseSwapUsage(
        await command(["sysctl", "-n", "vm.swapusage"]),
      );
      set("swap.total", swap.total);
      set("swap.used", swap.used);
      const boot = parseBoottime(
        await command(["sysctl", "-n", "kern.boottime"]),
      );
      if (boot !== undefined)
        set("uptime.seconds", Math.round(Date.now() / 1000 - boot));
      const net = parseNetstatIb(await command(["netstat", "-ibn"]));
      set("net.rx.bytes", net?.rx);
      set("net.tx.bytes", net?.tx);
    }

    try {
      const fs = await statfs(diskPath);
      const total = fs.blocks * fs.bsize;
      const used = total - fs.bavail * fs.bsize;
      set("disk.total", total);
      set("disk.used", used);
      set("disk.percent", percent(used, total));
    } catch {
      // A data folder not created yet: no disk gauges this time.
    }
    return gauges;
  }

  /** What the machine is, sent on start and every few hours. */
  public async inventory(): Promise<Record<string, unknown>> {
    const list = cpus();
    return {
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      kernel: release(),
      os: await this.osName(),
      cpus: list.length,
      cpuModel: list[0]?.model?.trim(),
      memoryTotal: totalmem(),
      bun: Bun.version,
    };
  }

  protected async osName(): Promise<string | undefined> {
    if (process.platform === "linux") {
      const os = await text("/etc/os-release");
      return /^PRETTY_NAME="?([^"\n]+)"?/m.exec(os)?.[1];
    }
    if (process.platform === "darwin") {
      const version = (await command(["sw_vers", "-productVersion"])).trim();
      return version ? `macOS ${version}` : undefined;
    }
    return undefined;
  }
}

const text = async (path: string): Promise<string> => {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
};

const command = async (cmd: string[]): Promise<string> => {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(proc.stdout).text();
    return (await proc.exited) === 0 ? out : "";
  } catch {
    return "";
  }
};
