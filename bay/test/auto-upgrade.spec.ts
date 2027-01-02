import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  machineConfigSchema,
  machineUpgradePayloadSchema,
} from "@lore/core/machine";
import { Alepha } from "alepha";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { BayInfo } from "../src/core/BayInfo.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { ServiceManager } from "../src/core/ServiceManager.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { Ledger, LedgerBusy } from "../src/daemon/Ledger.ts";
import { AlephaBay } from "../src/index.ts";
import { MachineInventory } from "../src/link/MachineInventory.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { Runners } from "../src/runners/Runners.ts";
import { AutoUpgrade } from "../src/upgrade/AutoUpgrade.ts";
import { Handoff } from "../src/upgrade/Handoff.ts";
import { InstallLayout } from "../src/upgrade/InstallLayout.ts";
import { RestartWatch } from "../src/upgrade/RestartWatch.ts";
import { UpgradeMemory } from "../src/upgrade/UpgradeMemory.ts";
import { Upgrader } from "../src/upgrade/Upgrader.ts";
import { VersionInstaller } from "../src/upgrade/VersionInstaller.ts";
import { type FakeRelease, fakeRelease } from "./fixtures/release.ts";

/** What this machine runs in every case below. */
const RUNNING = "1.2.0";

describe("what an upgrade may install", () => {
  it("takes a release or a latest build, and no other prerelease", () => {
    for (const version of ["1.2.3", "1.2.4-latest.1", "1.2.4-latest.42"]) {
      expect(VersionInstaller.BAY_VERSION.test(version)).toBe(true);
      expect(machineUpgradePayloadSchema.parse({ version }).version).toBe(
        version,
      );
    }
    for (const version of [
      "1.2.4-latest",
      "1.2.4-latest.0",
      "1.2.4-latest.01",
      "1.2.4-latest.1.2",
      "1.2.4-latest.x",
      "1.2.4-rc.1",
      "1.2.4+latest.1",
      "latest",
      "01.2.3",
      "1.2.4-latest.1\n",
    ]) {
      expect(VersionInstaller.BAY_VERSION.test(version)).toBe(false);
      expect(machineUpgradePayloadSchema.safeParse({ version }).success).toBe(
        false,
      );
    }
    // The Bun a version pins stays a release.
    expect(VersionInstaller.EXACT_VERSION.test("1.2.4-latest.1")).toBe(false);
  });

  it("orders latest builds by number, between two releases", () => {
    const order = Bun.semver.order;
    expect(order("1.2.4-latest.10", "1.2.4-latest.9")).toBe(1);
    expect(order("1.2.4-latest.1", "1.2.3")).toBe(1);
    expect(order("1.2.4", "1.2.4-latest.99")).toBe(1);
  });
});

describe("AutoUpgrade", () => {
  let home: string;
  let release: FakeRelease | undefined;
  const saved = { ...process.env };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "bay-auto-"));
    process.env.BAY_HOME = home;
    delete process.env.BAY_PREFIX;
    delete process.env.BAY_SHIM;
  });

  afterEach(async () => {
    await release?.stop();
    release = undefined;
    process.env = { ...saved };
    await rm(home, { recursive: true, force: true });
  });

  const tags = async (names: Record<string, string>) => {
    release = await fakeRelease(
      [...new Set(Object.values(names))].map((version) => ({
        version,
        bun: "9.9.1",
      })),
      { tags: names },
    );
    process.env.BAY_REGISTRY = release.registry;
  };

  /** A Bay at {@link RUNNING}, whose upgrades are recorded and not run. */
  const create = async (config: Record<string, unknown> = {}) => {
    const alepha = Alepha.create().with(AlephaBay);
    const paths: BayPathSet = alepha.inject(BayPaths).resolve(true);
    await mkdir(dirname(paths.config), { recursive: true });
    await mkdir(dirname(paths.state), { recursive: true });
    await writeFile(paths.config, JSON.stringify(config));
    await alepha.inject(ConfigStore).load(paths.config);
    await alepha.inject(StateStore).load(paths.state);
    (alepha.inject(BayInfo) as { version: string }).version = RUNNING;
    const auto = alepha.inject(AutoUpgrade) as unknown as {
      check: () => Promise<string | undefined>;
      enabled: boolean;
      installed: (entry?: string) => boolean;
      paths?: BayPathSet;
    };
    auto.paths = paths;
    auto.installed = () => true;
    const upgrader = alepha.inject(Upgrader) as unknown as {
      paths?: BayPathSet;
      upgrade: Upgrader["upgrade"];
    };
    upgrader.paths = paths;
    const asked: unknown[] = [];
    const real = upgrader.upgrade.bind(upgrader);
    upgrader.upgrade = async (version, options) => {
      asked.push([version, options]);
      return "handed-over";
    };
    return {
      alepha,
      auto,
      asked,
      upgrader,
      real,
      paths,
      state: alepha.inject(StateStore),
      memory: alepha.inject(UpgradeMemory),
      runners: alepha.inject(Runners),
      ledger: alepha.inject(Ledger),
    };
  };

  it("is on by default, on the stable channel", () => {
    expect(machineConfigSchema.parse({}).upgrade).toEqual({
      auto: true,
      channel: "stable",
    });
    expect(
      machineConfigSchema.safeParse({ upgrade: { channel: "main" } }).success,
    ).toBe(false);
  });

  it("upgrades to the last release on stable, only while no job runs", async () => {
    await tags({ latest: "1.3.0", main: "1.3.1-latest.4" });
    const { auto, asked } = await create();
    expect(await auto.check()).toBe("1.3.0");
    expect(asked).toEqual([["1.3.0", { onlyIdle: true }]]);
  });

  it("follows main's build on latest, or the release once it is newer", async () => {
    await tags({ latest: "1.2.0", main: "1.2.1-latest.4" });
    const build = await create({ upgrade: { channel: "latest" } });
    expect(await build.auto.check()).toBe("1.2.1-latest.4");
    await release?.stop();

    await tags({ latest: "1.3.0", main: "1.2.1-latest.9" });
    const after = await create({ upgrade: { channel: "latest" } });
    expect(await after.auto.check()).toBe("1.3.0");
  });

  it("does nothing when up to date, turned off, or linked to Lore", async () => {
    await tags({ latest: RUNNING });
    const current = await create();
    expect(await current.auto.check()).toBeUndefined();
    await release?.stop();

    await tags({ latest: "1.3.0" });
    const off = await create({ upgrade: { auto: false } });
    expect(await off.auto.check()).toBeUndefined();
    const linked = await create({
      lore: { url: "http://127.0.0.1:9", token: "mch_live_x" },
    });
    expect(await linked.auto.check()).toBeUndefined();
    // Neither even asked the registry.
    expect(release?.requests).toEqual([]);
    expect([current, off, linked].flatMap((it) => it.asked)).toEqual([]);
  });

  it("never upgrades a Bay that runs from outside its install folder", async () => {
    const { alepha, auto, paths } = await create();
    const real = Object.getPrototypeOf(auto).installed.bind(auto) as (
      entry?: string,
    ) => boolean;
    expect(real()).toBe(false);
    const entry = join(home, "install", "current", "bay.js");
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(entry, "");
    expect(real(entry)).toBe(true);
    expect(paths.mode).toBe("user");

    auto.installed = () => false;
    await alepha.start();
    const inventory = await alepha.inject(MachineInventory).collect();
    expect(inventory.upgrade).toEqual({ auto: false, channel: "stable" });
  });

  it("reports what applies, defaults filled in, and again once it changes", async () => {
    const { alepha, paths } = await create();
    await alepha.start();
    const inventory = alepha.inject(MachineInventory);
    const parts = (inventory as any).parts as Map<string, () => unknown>;
    expect(await parts.get("upgrade")?.()).toEqual({
      auto: true,
      channel: "stable",
    });
    const config = alepha.inject(ConfigStore);
    await config.set(paths.config, "upgrade:channel", "latest");
    await config.set(paths.config, "upgrade:auto", false);
    await config.reload();
    expect(await parts.get("upgrade")?.()).toEqual({
      auto: false,
      channel: "latest",
    });
  });

  it("tells Lore at once when auto or the channel changes, and of nothing else", async () => {
    const { alepha, paths } = await create({
      lore: { url: "https://lore.test", token: "t" },
    });
    await alepha.start();
    const inventory = alepha.inject(MachineInventory);
    let sent = 0;
    inventory.send = async () => {
      sent++;
    };
    const config = alepha.inject(ConfigStore);
    await config.set(paths.config, "upgrade:auto", false);
    await config.reload();
    expect(sent).toBe(1);
    await config.set(paths.config, "upgrade:channel", "latest");
    await config.reload();
    expect(sent).toBe(2);
    await config.set(paths.config, "runners:lanes:read", 3);
    await config.reload();
    expect(sent).toBe(2);
  });

  it("tries again after a busy machine, and does not hold it against the version", async () => {
    await tags({ latest: "1.3.0" });
    const { auto, upgrader, real, ledger, state } = await create();
    upgrader.upgrade = real;
    const end = ledger.begin("deploy web.production");
    expect(await auto.check()).toBeUndefined();
    end();
    expect(state.current.autoUpgrade.skipped).toBeUndefined();
    expect(state.current.autoUpgrade.installFailures).toBeUndefined();
  });

  it("gives a version up after three failed installs, and tries the next one", async () => {
    await tags({ latest: "1.3.0" });
    const { alepha, auto, upgrader, real, memory } = await create();
    upgrader.upgrade = real;
    let installs = 0;
    alepha.inject(VersionInstaller).install = async () => {
      installs += 1;
      throw new Error("the registry is down");
    };
    for (let i = 0; i < 3; i += 1) {
      await auto.check().catch(() => undefined);
    }
    expect(installs).toBe(3);
    expect(memory.skips("1.3.0")).toBe(true);
    expect(await auto.check()).toBeUndefined();
    expect(installs).toBe(3);

    // Somebody asking still gets it; a newer version is tried.
    await real("1.3.0").catch(() => undefined);
    expect(installs).toBe(4);
    await release?.stop();
    await tags({ latest: "1.3.1" });
    alepha.inject(VersionInstaller).registry = () =>
      (release as FakeRelease).registry;
    await auto.check().catch(() => undefined);
    expect(installs).toBe(5);
  });

  it("gives a version up at once when its handoff failed, and says so to Lore", async () => {
    const { alepha, real, memory } = await create();
    const frames: any[] = [];
    alepha.inject(MachineLink).send = (frame) => void frames.push(frame);
    alepha.inject(VersionInstaller).install = async () => ({
      version: "1.3.0",
      bun: "9.9.1",
      dir: join(home, "missing"),
    });
    const error = await real("1.3.0").catch((e: Error) => e);
    expect(String(error)).toContain("the new Bay did not start");
    expect(alepha.inject(StateStore).isFrozen).toBe(false);
    expect(memory.skips("1.3.0")).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "upgrade-failed",
      data: { from: RUNNING, to: "1.3.0", step: "handoff" },
    });
  });

  describe("once the new Bay of a handoff is ready (#Q6928)", () => {
    const handedOver = async () => {
      const made = await create();
      const { alepha } = made;
      const frames: unknown[] = [];
      alepha.inject(MachineLink).send = (frame) => void frames.push(frame);
      alepha.inject(VersionInstaller).install = async () => ({
        version: "1.3.0",
        bun: "9.9.1",
        dir: join(home, "missing"),
      });
      alepha.inject(ServiceManager).underLaunchd = () => false;
      alepha.inject(Handoff).handOver = async () => {};
      const left = Promise.withResolvers<void>();
      alepha.inject(BayDaemon).stop = async () => left.resolve();
      const layout = alepha.inject(InstallLayout);
      const install = layout.resolve("user");
      await layout.activate(install, RUNNING, "9.9.0");
      const warnings: string[] = [];
      const warn = (message: string) => void warnings.push(message);
      return { ...made, frames, left, layout, install, warnings, warn };
    };

    it("leaves although older versions cannot be removed, and fails nothing", async () => {
      const it = await handedOver();
      it.alepha.inject(VersionInstaller).prune = async () => {
        throw new Error("EACCES");
      };
      expect(await it.real("1.3.0", { warn: it.warn })).toBe("handed-over");
      await it.left.promise;
      expect(await it.layout.active(it.install)).toBe("1.3.0");
      expect(it.warnings).toEqual([]);
      expect(it.frames).toEqual([]);
      expect(it.memory.skips("1.3.0")).toBe(false);
      // No job nor deploy starts in the Bay that leaves.
      expect(it.runners.closedFor).toBe(Upgrader.UPGRADING_REASON);
      expect(it.ledger.isFrozen).toBe(true);
    });

    it("leaves although only the Bun's link moved, which goes back beside its version", async () => {
      const it = await handedOver();
      const activate = it.layout.activate.bind(it.layout);
      it.layout.activate = async (install, version, bun) => {
        if (version === RUNNING) return activate(install, version, bun);
        await InstallLayout.swapLink(install.bunCurrent, bun);
        throw new Error("ENOSPC");
      };
      expect(await it.real("1.3.0", { warn: it.warn })).toBe("handed-over");
      await it.left.promise;
      expect(await it.layout.active(it.install)).toBe(RUNNING);
      expect(await it.layout.activeBun(it.install)).toBe("9.9.0");
      expect(it.warnings).toHaveLength(1);
      expect(it.warnings[0]).toContain(
        `the next restart starts Bay ${RUNNING} again`,
      );
      expect(it.frames).toEqual([]);
      expect(it.memory.skips("1.3.0")).toBe(false);
    });
  });

  it("says a restart launchd refused failed, to the command and as an event, when neither state.json nor the links can be written (#Q6926)", async () => {
    const { alepha, real, upgrader, memory, state, runners, ledger } =
      await create();
    const frames: any[] = [];
    alepha.inject(MachineLink).send = (frame) => void frames.push(frame);
    alepha.inject(VersionInstaller).install = async () => ({
      version: "1.3.0",
      bun: "9.9.1",
      dir: join(home, "missing"),
    });
    const services = alepha.inject(ServiceManager);
    services.underLaunchd = () => true;
    services.command = () => ({ cmd: ["launchctl"] });
    services.run = async () => {
      throw new Error("launchctl failed");
    };
    let calledOff = 0;
    alepha.inject(RestartWatch).start = () => () => {
      calledOff += 1;
    };
    const layout = alepha.inject(InstallLayout);
    await layout.activate(layout.resolve("user"), RUNNING, "9.9.0");
    const activate = layout.activate.bind(layout);
    layout.activate = async (install, version, bun) => {
      if (version === RUNNING) throw new Error("ENOSPC");
      await activate(install, version, bun);
    };

    // The write before the restart passes, the ones after it do not.
    let writes = 0;
    const refusing = Object.assign(Object.create(state), {
      update: async (change: Parameters<StateStore["update"]>[0]) => {
        writes += 1;
        if (writes === 1) return state.update(change);
        change(state.current);
        throw new Error("ENOSPC");
      },
    });
    Object.assign(upgrader, { state: refusing });
    Object.assign(memory, { state: refusing });

    const commandId = "0193a9c2-6c55-7000-8000-0000000000d1";
    expect(await real("1.3.0", { commandId })).toBe("restarting");
    const deadline = Date.now() + 5000;
    while (!frames.some((it) => it.type === "ack")) {
      if (Date.now() > deadline) throw new Error("timed out");
      await Bun.sleep(10);
    }
    expect(frames).toEqual([
      expect.objectContaining({
        kind: "upgrade-failed",
        data: expect.objectContaining({ to: "1.3.0", step: "restart" }),
      }),
      {
        type: "ack",
        id: commandId,
        status: "failed",
        reason:
          "launchd did not restart Bay: launchctl failed; the links could not be moved back to 1.2.0, so its next start may run 1.3.0",
      },
    ]);
    expect(writes).toBe(3);
    expect(calledOff).toBe(1);
    expect(state.current.upgrade).toBeUndefined();
    expect(memory.skips("1.3.0")).toBe(true);
    expect(runners.closedFor).toBeUndefined();
    expect(ledger.isFrozen).toBe(false);
  });

  describe("what it remembers across a start", () => {
    it("skips an upgrade that did not come up", async () => {
      const { state, memory } = await create();
      await state.update((it) => {
        it.upgrade = { from: RUNNING, to: "1.3.0", at: "" };
      });
      await memory.started(RUNNING);
      expect(state.current.autoUpgrade.skipped).toEqual({
        version: "1.3.0",
        reason: "failed",
      });
    });

    it("skips a version a person rolled back from, until a newer one runs", async () => {
      const { state, memory } = await create();
      await memory.started("1.3.0");
      await memory.started(RUNNING);
      expect(state.current.autoUpgrade.skipped).toEqual({
        version: "1.3.0",
        reason: "rolled-back",
      });
      // Still, after a plain restart.
      await memory.started(RUNNING);
      expect(memory.skips("1.3.0")).toBe(true);
      expect(memory.skips("1.3.1")).toBe(false);
      await memory.started("1.3.1");
      expect(state.current.autoUpgrade.skipped).toBeUndefined();
    });
  });

  describe("onlyIdle", () => {
    it("refuses while a job of any lane runs, kills none, and takes jobs again", async () => {
      const { alepha, real, runners, ledger } = await create();
      let installs = 0;
      alepha.inject(VersionInstaller).install = async () => {
        installs += 1;
        throw new Error("stop here");
      };
      let closed: string | undefined;
      runners.activeIds = () => {
        // Read only once no other job can start.
        closed = runners.closedFor;
        return ["chat-1"];
      };
      const error = await real("1.3.0", { onlyIdle: true }).catch((e) => e);
      expect(error).toBeInstanceOf(LedgerBusy);
      expect(closed).toBe(Upgrader.UPGRADING_REASON);
      expect(installs).toBe(0);
      expect(runners.closedFor).toBeUndefined();
      expect(ledger.isFrozen).toBe(false);

      // The button's: it goes on, the read and chat jobs notwithstanding.
      await expect(real("1.3.0")).rejects.toThrow("stop here");
      expect(installs).toBe(1);
      // And a machine with no job upgrades.
      runners.activeIds = () => [];
      await expect(real("1.3.0", { onlyIdle: true })).rejects.toThrow(
        "stop here",
      );
      expect(installs).toBe(2);
    });
  });
});
