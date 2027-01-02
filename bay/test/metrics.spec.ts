import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_WS_PATH } from "@lore/core/machine";
import { Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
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
} from "../src/helpers/gaugeParsers.ts";
import { HostGauges } from "../src/metrics/HostGauges.ts";
import { MetricsReporter } from "../src/metrics/MetricsReporter.ts";
import { UnitWatcher } from "../src/metrics/UnitWatcher.ts";

describe("Linux parsers", () => {
  it("reads /proc/loadavg", () => {
    expect(parseLoadavg("0.52 0.58 0.59 1/389 12345\n")).toEqual({
      one: 0.52,
      five: 0.58,
      fifteen: 0.59,
    });
  });

  it("reads /proc/meminfo in bytes", () => {
    const meminfo = [
      "MemTotal:        8000000 kB",
      "MemFree:         1000000 kB",
      "MemAvailable:    6000000 kB",
      "SwapTotal:       2000000 kB",
      "SwapFree:        1500000 kB",
    ].join("\n");
    expect(parseMeminfo(meminfo)).toEqual({
      total: 8_000_000 * 1024,
      available: 6_000_000 * 1024,
      swapTotal: 2_000_000 * 1024,
      swapFree: 1_500_000 * 1024,
    });
  });

  it("computes CPU use between two /proc/stat readings", () => {
    const before = parseProcStat(
      "cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 1 2 3 4\n",
    );
    const after = parseProcStat("cpu  200 0 200 1000 0 0 0 0 0 0\n");
    expect(before).toEqual({ busy: 200, total: 1000 });
    expect(cpuPercent(before!, after!)).toBe(50);
    expect(cpuPercent(after!, after!)).toBeUndefined();
  });

  it("reads /proc/uptime and /proc/net/dev without loopback", () => {
    expect(parseUptime("12345.67 54321.00\n")).toBe(12345.67);
    const dev = [
      "Inter-|   Receive                            |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 999 1 0 0 0 0 0 0 999 1 0 0 0 0 0 0",
      "  eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0",
      "  eth1: 5 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0",
    ].join("\n");
    expect(parseNetDev(dev)).toEqual({ rx: 1005, tx: 2007 });
  });
});

describe("macOS parsers", () => {
  it("reads sysctl vm.loadavg and kern.boottime", () => {
    expect(parseSysctlLoadavg("{ 1.83 1.92 2.03 }\n")).toEqual({
      one: 1.83,
      five: 1.92,
      fifteen: 2.03,
    });
    expect(
      parseBoottime(
        "{ sec = 1700000000, usec = 12345 } Tue Nov 14 22:13:20 2023",
      ),
    ).toBe(1_700_000_000);
  });

  it("reads vm_stat as memory in use", () => {
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages active:                            100.",
      "Pages wired down:                         50.",
      "Pages occupied by compressor:             10.",
    ].join("\n");
    expect(parseVmStat(vmStat)).toEqual({ used: 160 * 16384 });
  });

  it("reads vm.swapusage", () => {
    expect(
      parseSwapUsage(
        "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)",
      ),
    ).toEqual({
      total: 2048 * 1024 ** 2,
      used: Math.round(1024.5 * 1024 ** 2),
    });
  });

  it("reads netstat -ibn's link rows without loopback", () => {
    const netstat = [
      "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
      "lo0        16384 <Link#1>                          100     0       9999      100     0       9999     0",
      "en0        1500  <Link#6>    aa:bb:cc:dd:ee:ff      10     0       1000       20     0       2000     0",
      "en0        1500  192.168.1     192.168.1.2          10     -       1000       20     -       2000     -",
      "utun0      1380  <Link#9>                            1     0          5        1     0          7     0",
    ].join("\n");
    expect(parseNetstatIb(netstat)).toEqual({ rx: 1005, tx: 2007 });
  });
});

describe("watched units", () => {
  it("reads systemctl show", () => {
    expect(
      UnitWatcher.parseUnitShow("ActiveState=failed\nLoadState=loaded\n"),
    ).toBe("failed");
    expect(
      UnitWatcher.parseUnitShow("LoadState=not-found\nActiveState=inactive\n"),
    ).toBe("not-found");
  });

  it("reports changes, and a first look only when it is bad", () => {
    expect(
      UnitWatcher.unitChanges(
        { "a.service": "active", "b.service": "active" },
        {
          "a.service": "failed",
          "b.service": "active",
          "c.service": "active",
          "d.service": "not-found",
        },
      ),
    ).toEqual([
      { unit: "a.service", from: "active", to: "failed" },
      { unit: "d.service", from: "unknown", to: "not-found" },
    ]);
  });
});

describe("HostGauges", () => {
  it("reads this machine's gauges", async () => {
    const gauges = Alepha.create()
      .with({ provide: ShellProvider, use: BunShellProvider })
      .inject(HostGauges);
    const reading = await gauges.read(tmpdir());
    expect(reading["cpu.count"]).toBeGreaterThan(0);
    expect(reading["memory.total"]).toBeGreaterThan(0);
    expect(reading["memory.percent"]).toBeGreaterThan(0);
    expect(reading["memory.percent"]).toBeLessThanOrEqual(100);
    expect(reading["disk.percent"]).toBeGreaterThan(0);
    expect(reading["load.1"]).toBeGreaterThanOrEqual(0);
    expect(reading["uptime.seconds"]).toBeGreaterThan(0);
    const inventory = await gauges.inventory();
    expect(inventory.platform).toBe(process.platform);
    expect(inventory.cpus).toBe(reading["cpu.count"]);
  });
});

describe("the metrics module", () => {
  it("sends stats and the inventory over the link, and stops when switched off", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-metrics-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    const frames: Array<Record<string, any>> = [];
    const lore = Bun.serve({
      port: 0,
      fetch(request, server) {
        return new URL(request.url).pathname === MACHINE_WS_PATH &&
          server.upgrade(request)
          ? undefined
          : new Response("no", { status: 400 });
      },
      websocket: {
        message(ws, raw) {
          const frame = JSON.parse(String(raw));
          frames.push(frame);
          if (frame.type === "hello") {
            ws.send(
              JSON.stringify({
                type: "welcome",
                machineId: "0193a9c2-6c55-7000-8000-000000000001",
              }),
            );
          }
        },
      },
    });
    await writeFile(
      paths.config,
      JSON.stringify({
        lore: { url: `http://localhost:${lore.port}`, token: "mch_live_box" },
        metrics: { interval: "200ms" },
      }),
    );
    const alepha = Alepha.create().with(AlephaServerLinksClient);
    alepha.inject(MetricsReporter);
    // The inventory's read outlasts three ticks of stats, as it does on a
    // busy host: the spec waits for its frame, never counts on it (#Q6089).
    const gauges = alepha.inject(HostGauges);
    const readInventory = gauges.inventory.bind(gauges);
    gauges.inventory = async () => {
      await Bun.sleep(1000);
      return readInventory();
    };
    const daemon = alepha.inject(BayDaemon);
    const config = alepha.inject(ConfigStore);
    await config.load(paths.config);
    await alepha.inject(StateStore).load(paths.state);
    const running = daemon.run(paths);
    const until = async (what: () => boolean) => {
      const deadline = Date.now() + 5000;
      while (!what()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await Bun.sleep(20);
      }
    };
    try {
      await until(() => frames.filter((it) => it.type === "stats").length >= 3);
      const stats = frames.find((it) => it.type === "stats");
      expect(stats?.gauges["memory.total"]).toBeGreaterThan(0);
      await until(() => frames.some((it) => it.type === "inventory"));

      await config.set(paths.config, "metrics:enabled", false);
      await config.reload();
      await Bun.sleep(100);
      const count = frames.filter((it) => it.type === "stats").length;
      await Bun.sleep(600);
      expect(frames.filter((it) => it.type === "stats").length).toBe(count);
    } finally {
      await daemon.stop();
      await running;
      await lore.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not collect or spool inventory frames while disconnected (#Q5447)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-metrics-offline-"));
    try {
      const alepha = Alepha.create().with(AlephaServerLinksClient);
      const reporter = alepha.inject(MetricsReporter);
      const link = alepha.inject(
        (await import("../src/link/MachineLink.ts")).MachineLink,
      );
      const inventory = alepha.inject(
        (await import("../src/link/MachineInventory.ts")).MachineInventory,
      );
      await alepha.inject(ConfigStore).load(join(dir, "config.json"));
      await alepha.inject(StateStore).load(join(dir, "state.json"));

      let collects = 0;
      inventory.register("probe", async () => {
        collects += 1;
        return { ok: true };
      });

      await reporter.tick();
      await reporter.tick();
      expect(collects).toBe(0);

      // Direct inventory sends while disconnected are dropped rather than spooled.
      link.send({
        type: "inventory",
        at: new Date().toISOString(),
        data: {},
      });
      link.send({
        type: "event",
        id: "ev-1",
        kind: "test",
        at: new Date().toISOString(),
        data: {},
      });
      const spool = (link as unknown as { spool: Array<{ type: string }> })
        .spool;
      expect(spool.map((f) => f.type)).toEqual(["event"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("forgets the units no longer watched even when state.json cannot be written (#Q6926)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-metrics-units-"));
    try {
      const alepha = Alepha.create().with(AlephaServerLinksClient);
      const reporter = alepha.inject(MetricsReporter);
      const state = alepha.inject(StateStore);
      await alepha.inject(ConfigStore).load(join(dir, "config.json"));
      await writeFile(
        join(dir, "state.json"),
        JSON.stringify({ metrics: { units: { "a.service": "active" } } }),
      );
      await state.load(join(dir, "state.json"));
      alepha.inject(ServiceManager).supervisor = () => "systemd";
      let refused = 0;
      Object.assign(reporter, {
        paths: { mode: "user" },
        state: Object.assign(Object.create(state), {
          update: async (change: Parameters<StateStore["update"]>[0]) => {
            change(state.current);
            refused += 1;
            throw new Error("ENOSPC");
          },
        }),
      });

      // Its timer awaits nothing: a rejection here would end Bay.
      await reporter.pollUnits();
      expect(refused).toBe(1);
      expect(state.current.metrics.units).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
