import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppCommands } from "../src/apps/AppCommands.ts";
import { Apps } from "../src/apps/Apps.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { ControlClient } from "../src/control/ControlClient.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { CoreParts } from "../src/daemon/CoreParts.ts";
import { InFlight } from "../src/daemon/InFlight.ts";
import { StackCommands } from "../src/stacks/StackCommands.ts";
import { Stacks } from "../src/stacks/Stacks.ts";

/** A loopback port nothing listens on now. */
const freePort = async (): Promise<number> => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = server.port as number;
  await server.stop(true);
  return port;
};

/**
 * A part's stop waits for the work it has in flight (#Q5258), so the state
 * write that work makes is queued before the state store closes.
 */
describe("InFlight", () => {
  it("drains the work tracked, work started meanwhile included, and gives up at its bound", async () => {
    const work = new InFlight();
    const order: string[] = [];
    void work.track(
      (async () => {
        await Bun.sleep(30);
        order.push("first");
        void work.track(
          (async () => {
            await Bun.sleep(30);
            order.push("second");
          })(),
        );
      })(),
    );
    expect(await work.drain(5_000)).toBe(true);
    expect(order).toEqual(["first", "second"]);
    expect(work.size).toBe(0);

    // A rejection settles it as well, and is the caller's to read.
    const failed = work.run(async () => {
      throw new Error("no");
    });
    expect(String(await failed.catch((error: Error) => error))).toContain("no");
    expect(await work.drain(1_000)).toBe(true);

    work.close();
    expect(() => work.refuseIfClosed()).toThrow(InFlight.STOPPING);
    work.open();
    work.refuseIfClosed();

    void work.track(new Promise(() => {}));
    expect(await work.drain(50)).toBe(false);
    expect(work.size).toBe(1);
  });
});

describe("apps' stop", () => {
  it("waits for an app operation in flight, whose record is in state.json once the daemon stopped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-inflight-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    await writeFile(
      paths.config,
      JSON.stringify({
        metrics: { enabled: false },
        apps: {
          enabled: true,
          dataDir: join(dir, "apps"),
          // Its own port: another spec's proxy may hold the default.
          proxy: { port: await freePort() },
        },
      }),
    );
    const alepha = Alepha.create();
    alepha.inject(CoreParts);
    const apps = alepha.inject(Apps);
    alepha.inject(AppCommands);
    const store = alepha.inject(AppStore);
    const daemon = alepha.inject(BayDaemon);
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(paths.config);
    await alepha.inject(StateStore).load(paths.state);

    // The operation holds until released, then records what it did: a
    // deploy's AppStore write, after its container work.
    let entered = false;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    (apps as unknown as { stop: (key: string) => Promise<void> }).stop = async (
      key,
    ) => {
      entered = true;
      await gate;
      await store.patch(key, (app) => {
        app.stopped = true;
      });
    };

    const running = daemon.run(paths);
    try {
      const client = alepha.inject(ControlClient);
      while (!(await client.alive(paths.socket)) || !existsSync(paths.pidFile))
        await Bun.sleep(10);
      await store.upsert({
        name: "web",
        env: "prod",
        domains: [],
        release: "r1",
        port: 3000,
        runtime: "node",
        static: false,
      });
      const answer = client.request(paths.socket, "POST", "/v1/apps/stop", {
        key: "web/prod",
      });
      while (!entered) await Bun.sleep(10);

      const stopped = daemon.stop();
      await Bun.sleep(100);
      // A call that arrives once the stop began is refused: nothing would
      // drain it.
      const refused = await client
        .request(paths.socket, "POST", "/v1/apps/restart", { key: "web/prod" })
        .then(
          () => "answered",
          (error: Error) => error.message,
        );
      expect(refused).toContain(InFlight.STOPPING);
      release();
      await stopped;
      expect(await answer).toEqual({ ok: true });
      const onDisk = JSON.parse(await readFile(paths.state, "utf8"));
      expect(onDisk.apps["web/prod"]).toEqual(
        expect.objectContaining({ release: "r1", stopped: true }),
      );
    } finally {
      release();
      await daemon.stop();
      await running;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("stacks' stop", () => {
  it("tracks StackCommands control routes in Stacks.inFlight and drains them on stop (#Q5447)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-stacks-inflight-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    await writeFile(
      paths.config,
      JSON.stringify({
        metrics: { enabled: false },
        apps: {
          enabled: true,
          dataDir: join(dir, "apps"),
          proxy: { port: await freePort() },
        },
      }),
    );
    const alepha = Alepha.create();
    alepha.inject(CoreParts);
    alepha.inject(StackCommands);
    const stacks = alepha.inject(Stacks);
    const daemon = alepha.inject(BayDaemon);
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(paths.config);
    await alepha.inject(StateStore).load(paths.state);

    let entered = false;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stacks.status = async () => {
      entered = true;
      await gate;
      return [];
    };

    const running = daemon.run(paths);
    try {
      const client = alepha.inject(ControlClient);
      while (!(await client.alive(paths.socket)) || !existsSync(paths.pidFile))
        await Bun.sleep(10);
      const pending = client.request(paths.socket, "GET", "/v1/stacks");
      while (!entered) await Bun.sleep(10);
      expect(stacks.inFlight.size).toBeGreaterThanOrEqual(1);

      const stopped = daemon.stop();
      await Bun.sleep(50);
      const refused = await client
        .request(paths.socket, "GET", "/v1/stacks")
        .then(
          () => "answered",
          (error: Error) => error.message,
        );
      expect(refused).toContain(InFlight.STOPPING);
      release();
      await stopped;
      expect(await pending).toEqual({ stacks: [] });
    } finally {
      release();
      await daemon.stop();
      await running;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
