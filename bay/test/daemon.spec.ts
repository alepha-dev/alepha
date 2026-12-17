import { describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { BunShellProvider, ShellProvider } from "alepha/system";

import { appsRestartOn } from "../src/apps/appsRestartOn.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { BayInfo } from "../src/core/BayInfo.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { Upgrader } from "../src/upgrade/Upgrader.ts";

describe("BayDaemon", () => {
  it("restart a part whose config changed, in process, and leave the others", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-daemon-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    await writeFile(paths.config, JSON.stringify({}));
    const alepha = Alepha.create();
    const daemon = alepha.inject(BayDaemon);
    const config = alepha.inject(ConfigStore);
    await alepha.start();
    const log: string[] = [];
    daemon.register({
      name: "steady",
      start: () => void log.push("steady:start"),
      stop: () => void log.push("steady:stop"),
    });
    daemon.register({
      name: "first",
      restartOn: appsRestartOn,
      start: () =>
        void log.push(`first:start:${config.current.apps.proxy.port}`),
      stop: () => void log.push("first:stop"),
    });
    daemon.register({
      name: "second",
      restartOn: appsRestartOn,
      start: () => void log.push("second:start"),
      stop: () => void log.push("second:stop"),
    });
    await config.load(paths.config);
    const running = daemon.run(paths);
    try {
      while (!daemon.running || log.length < 3) await Bun.sleep(10);

      // A change no part restarts on.
      await config.set(paths.config, "metrics:interval", "5s");
      await config.reload();
      expect(log).toEqual(["steady:start", "first:start:8080", "second:start"]);

      log.length = 0;
      await config.set(paths.config, "apps:proxy:port", 8181);
      await config.reload();
      // Stopped last first, started in registration order, with the new config.
      expect(log).toEqual([
        "second:stop",
        "first:stop",
        "first:start:8181",
        "second:start",
      ]);
    } finally {
      log.length = 0;
      await daemon.stop();
      await running;
      await rm(dir, { recursive: true, force: true });
    }
    // The restart kept the stop order.
    expect(log).toEqual(["second:stop", "first:stop", "steady:stop"]);
  });
});

describe("Upgrader", () => {
  it("take an upgrade while the parts before its own are still starting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-daemon-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    await writeFile(paths.config, JSON.stringify({}));
    const alepha = Alepha.create().with({
      provide: ShellProvider,
      use: BunShellProvider,
    });
    const daemon = alepha.inject(BayDaemon);
    await alepha.inject(ConfigStore).load(paths.config);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let starting = false;
    // Registered first, like the Lore link: it starts, and a command can
    // arrive, before the upgrade part's own start runs.
    daemon.register({
      name: "slow",
      start: async () => {
        starting = true;
        await held;
      },
      stop: () => {},
    });
    const upgrader = alepha.inject(Upgrader);
    await alepha.start();
    const running = daemon.run(paths);
    try {
      while (!starting) await Bun.sleep(5);
      const current = alepha.inject(BayInfo).version;
      expect(await upgrader.upgrade(current)).toBe("current");
    } finally {
      release();
      await daemon.stop();
      await running;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("appsRestartOn", () => {
  const config = (apps: Record<string, unknown>) =>
    ({
      apps: {
        enabled: false,
        proxy: { bind: "127.0.0.1", port: 8080 },
        ...apps,
      },
    }) as never;

  it("restart on apps turned on or off, its data folder or the proxy address", () => {
    expect(appsRestartOn(config({ enabled: true }), config({}))).toBe(true);
    expect(appsRestartOn(config({ dataDir: "/srv" }), config({}))).toBe(true);
    expect(
      appsRestartOn(
        config({ proxy: { bind: "127.0.0.1", port: 9090 } }),
        config({}),
      ),
    ).toBe(true);
    expect(appsRestartOn(config({}), config({}))).toBe(false);
  });
});
