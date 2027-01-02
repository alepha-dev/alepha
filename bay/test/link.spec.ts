import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_WS_PATH } from "@lore/core/machine";
import { Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { AlephaServerLinksClient } from "alepha/server/links";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { BayInfo } from "../src/core/BayInfo.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { Ledger } from "../src/daemon/Ledger.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import type { BayState } from "../src/schemas/stateSchema.ts";

/**
 * The Bay half of the link, against a socket that speaks Lore's frames: the
 * Lore half is proved against the real Lore by `machine-link.spec.ts` in
 * `lore/apps/lore`.
 */
const MACHINE_ID = "0193a9c2-6c55-7000-8000-000000000001";
const COMMAND_ID = "0193a9c2-6c55-7000-8000-0000000000c1";

/**
 * A link whose reads of `config.json` for Lore, after the one at start, wait
 * on or fail by `reread` before they give what they read.
 */
class HeldReadLink extends MachineLink {
  public reread: () => Promise<void> = async () => {};
  protected reads = 0;

  protected override async readReported() {
    const read = await super.readReported();
    this.reads += 1;
    if (this.reads > 1) await this.reread();
    return read;
  }
}

async function setup(
  options: {
    quiet?: boolean;
    /** What the file holds beside `lore`; `metrics:interval 5m` otherwise. */
    file?: Record<string, unknown>;
    /** The config Lore pushes on each hello. */
    push?: Record<string, unknown>;
    /** What `state.json` holds when the daemon starts. */
    state?: Record<string, unknown>;
    /** Called with the state store before the daemon starts. */
    prepare?: (state: StateStore) => void;
    /** Awaited after each read of `config.json` for Lore but the first. */
    reread?: () => Promise<void>;
    /** The command Lore sends holds the ledger, frozen from the start. */
    duringUpgrade?: boolean;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "bay-link-"));
  const paths: BayPathSet = {
    mode: "user",
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    socket: join(dir, "control.sock"),
    pidFile: join(dir, "bay.pid"),
    dataDir: dir,
  };
  const received: Array<Record<string, any>> = [];
  const sockets = new Set<Bun.ServerWebSocket<undefined>>();
  const lore = Bun.serve({
    port: 0,
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (
        pathname !== MACHINE_WS_PATH ||
        request.headers.get("authorization") !== "Bearer mch_live_box"
      ) {
        return new Response("no", { status: 401 });
      }
      return server.upgrade(request)
        ? undefined
        : new Response("no", { status: 400 });
    },
    websocket: {
      open: (ws) => void sockets.add(ws),
      close: (ws) => void sockets.delete(ws),
      message(ws, raw) {
        const frame = JSON.parse(String(raw));
        received.push(frame);
        if (frame.type !== "hello") return;
        ws.send(JSON.stringify({ type: "welcome", machineId: MACHINE_ID }));
        if (options.quiet) return;
        ws.send(
          JSON.stringify({
            type: "config",
            revision: 3,
            config: options.push ?? {
              metrics: { interval: "30s" },
              lore: { token: "evil" },
            },
          }),
        );
        const command = {
          type: "command",
          id: COMMAND_ID,
          kind: "noop",
          payload: {},
        };
        ws.send(JSON.stringify(command));
        // A redelivery of the same id runs nothing twice.
        ws.send(JSON.stringify(command));
      },
    },
  });
  await writeFile(
    paths.config,
    JSON.stringify({
      lore: { url: `http://localhost:${lore.port}`, token: "mch_live_box" },
      ...(options.file ?? { metrics: { interval: "5m" } }),
    }),
  );

  if (options.state) {
    await writeFile(paths.state, JSON.stringify(options.state));
  }
  const alepha = Alepha.create()
    .with({ provide: MachineLink, use: HeldReadLink })
    .with(AlephaServerLinksClient);
  const link = alepha.inject(HeldReadLink);
  if (options.reread) link.reread = options.reread;
  const daemon = alepha.inject(BayDaemon);
  const config = alepha.inject(ConfigStore);
  const state = alepha.inject(StateStore);
  // Apps run on Linux only: a config that enables them loads on macOS too.
  config.platform = "linux";
  await config.load(paths.config);
  await state.load(paths.state);
  options.prepare?.(state);
  let runs = 0;
  const ledger = alepha.inject(Ledger);
  const held: string[][] = [];
  link.handle(
    "noop",
    async () => {
      runs += 1;
      held.push(ledger.running());
    },
    { ledgered: options.duringUpgrade },
  );
  if (options.duringUpgrade) ledger.freeze();
  const running = daemon.run(paths);
  // Catches a hang, within the 30 s of the test: a runner whose disk or event
  // loop stalled for 3 s is late, not wrong (#Q6924).
  const until = async (what: () => boolean) => {
    const deadline = Date.now() + 20_000;
    while (!what()) {
      if (Date.now() > deadline) {
        throw new Error(
          `timed out, having received ${JSON.stringify(received)}`,
        );
      }
      await Bun.sleep(20);
    }
  };
  const cleanup = async () => {
    await daemon.stop();
    await running;
    await lore.stop(true);
    await rm(dir, { recursive: true, force: true });
  };
  return {
    paths,
    /** Send a frame from Lore's side. */
    say: (frame: Record<string, unknown>) => {
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    },
    /** Cut the link from Lore's side, as a network that drops. */
    drop: () => {
      for (const ws of sockets) ws.terminate();
    },
    received,
    until,
    runs: () => runs,
    ledger,
    held,
    state,
    config,
    link,
    cleanup,
  };
}

describe("the Lore link", () => {
  it("says hello, applies Lore's config, and runs a command once", async () => {
    const ctx = await setup();
    try {
      await ctx.until(() => ctx.received.some((f) => f.type === "config-ack"));
      const hello = ctx.received.find((f) => f.type === "hello");
      expect(hello).toEqual(
        expect.objectContaining({
          configRevision: 0,
          modules: ["metrics"],
          // What the file holds, for Lore's copy: never the `lore` section.
          config: { metrics: { interval: "5m" } },
        }),
      );
      expect(ctx.received.find((f) => f.type === "config-ack")).toEqual({
        type: "config-ack",
        revision: 3,
        status: "applied",
      });

      // Lore's config replaced the file, but never the machine's own section.
      const written = JSON.parse(await readFile(ctx.paths.config, "utf8"));
      expect(written.metrics.interval).toBe("30s");
      expect(written.lore.token).toBe("mch_live_box");
      expect(ctx.state.current.lore.configRevision).toBe(3);
      expect(ctx.state.current.machineId).toBe(MACHINE_ID);

      await ctx.until(() =>
        ctx.received.some((f) => f.type === "ack" && f.status === "done"),
      );
      await Bun.sleep(100);
      // Ran once: the redelivery either found it running (and was left
      // alone) or settled (and got its terminal ack again).
      expect(ctx.runs()).toBe(1);
      const acks = ctx.received.filter((f) => f.type === "ack");
      expect(acks.filter((f) => f.status === "running")).toHaveLength(1);
      expect(acks.every((f) => f.id === COMMAND_ID)).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });

  it("leaves a deploy that arrives during an upgrade unanswered, so the next Bay is sent it, or runs it once if the upgrade fails (#Q6586)", async () => {
    const ctx = await setup({ duringUpgrade: true });
    const acks = () => ctx.received.filter((f) => f.type === "ack");
    try {
      await ctx.until(() => ctx.received.some((f) => f.type === "config-ack"));
      await Bun.sleep(100);
      // Lore sends again, on the next hello, what was never acknowledged.
      expect(acks()).toEqual([]);
      expect(ctx.runs()).toBe(0);

      ctx.ledger.unfreeze();
      await ctx.until(() => acks().some((f) => f.status === "done"));
      expect(ctx.runs()).toBe(1);
      // No upgrade starts under it, from before its first ack to its end.
      expect(ctx.held).toEqual([["noop asked by Lore"]]);
      expect(ctx.ledger.running()).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("says hello again when a config change turns a module on, so Lore learns it", async () => {
    const ctx = await setup({ quiet: true });
    try {
      await ctx.until(() => ctx.received.some((f) => f.type === "hello"));
      await ctx.config.set(ctx.paths.config, "runners:enabled", true);
      await ctx.config.reload();
      await ctx.until(
        () => ctx.received.filter((f) => f.type === "hello").length === 2,
      );
      const hellos = ctx.received.filter((f) => f.type === "hello");
      expect(hellos[0].modules).toEqual(["metrics"]);
      expect(hellos[1].modules).toEqual(["metrics", "runners"]);

      // Any key set here says hello again, with the config Lore copies
      // (#Q5123): Lore's next push starts from it.
      await ctx.config.set(ctx.paths.config, "metrics:interval", "1m");
      await ctx.config.reload();
      await ctx.until(
        () => ctx.received.filter((f) => f.type === "hello").length === 3,
      );
      expect(ctx.received.filter((f) => f.type === "hello")[2].config).toEqual({
        metrics: { interval: "1m" },
        runners: { enabled: true },
      });

      // A reload that changes nothing says nothing more.
      await ctx.config.reload();
      await Bun.sleep(200);
      expect(ctx.received.filter((f) => f.type === "hello")).toHaveLength(3);
    } finally {
      await ctx.cleanup();
    }
  });

  it("reports no secret to Lore, keeps one Lore leaves out, and says which keys a push overrode (#Q5123)", async () => {
    const ctx = await setup({
      file: {
        metrics: { interval: "5m" },
        apps: {
          enabled: true,
          ingress: { mode: "cloudflare", cloudflare: { tunnelToken: "tok" } },
        },
      },
      push: { metrics: { interval: "30s" } },
    });
    try {
      await ctx.until(() => ctx.received.some((f) => f.type === "config-ack"));
      expect(ctx.received.find((f) => f.type === "hello")?.config).toEqual({
        metrics: { interval: "5m" },
        apps: { enabled: true, ingress: { mode: "cloudflare" } },
      });
      await ctx.until(() =>
        ctx.received.some(
          (f) => f.type === "event" && f.kind === "config.overridden",
        ),
      );
      const overridden = ctx.received.find(
        (f) => f.type === "event" && f.kind === "config.overridden",
      );
      // No push applied before: every key in the file was set here.
      expect(overridden?.data).toEqual({
        revision: 3,
        dropped: ["apps:enabled", "apps:ingress:mode"],
        replaced: ["metrics:interval"],
      });
      // A secret Lore never had is kept on the machine.
      const written = JSON.parse(await readFile(ctx.paths.config, "utf8"));
      expect(written.apps.ingress.cloudflare.tunnelToken).toBe("tok");
      // The hello after the push names the revision it applied, with what
      // the file holds now.
      await ctx.until(() =>
        ctx.received.some((f) => f.type === "hello" && f.configRevision === 3),
      );
      expect(
        ctx.received.find((f) => f.type === "hello" && f.configRevision === 3)
          ?.config,
      ).toEqual({ metrics: { interval: "30s" } });
    } finally {
      await ctx.cleanup();
    }
  });

  it("says hello with the config it applied when config.json cannot be read after the push (#Q6924)", async () => {
    const ctx = await setup({
      push: { metrics: { interval: "30s" } },
      reread: async () => {
        throw new Error("EIO");
      },
    });
    try {
      await ctx.until(() =>
        ctx.received.some((f) => f.type === "hello" && f.configRevision === 3),
      );
      expect(
        ctx.received.find((f) => f.type === "hello" && f.configRevision === 3)
          ?.config,
      ).toEqual({ metrics: { interval: "30s" } });
    } finally {
      await ctx.cleanup();
    }
  });

  it("never names a revision with the config before it, on a link that drops right after a push (#Q6924)", async () => {
    const held = Promise.withResolvers<void>();
    const ctx = await setup({
      push: { metrics: { interval: "30s" } },
      reread: () => held.promise,
    });
    try {
      await ctx.until(() => ctx.received.some((f) => f.type === "config-ack"));
      ctx.drop();
      await ctx.until(() =>
        ctx.received.some((f) => f.type === "hello" && f.configRevision === 3),
      );
      // Lore takes the config of a hello at its revision as its copy.
      expect(
        ctx.received.find((f) => f.type === "hello" && f.configRevision === 3)
          ?.config,
      ).toEqual({ metrics: { interval: "30s" } });
    } finally {
      held.resolve();
      await ctx.cleanup();
    }
  });

  it("drops a read begun before a push that ends after it (#Q6924)", async () => {
    const slow = Promise.withResolvers<void>();
    let rereads = 0;
    const ctx = await setup({
      quiet: true,
      // The first is the local change's; the push's own read is not held.
      reread: async () => {
        rereads += 1;
        if (rereads === 1) await slow.promise;
      },
    });
    const hellos = () => ctx.received.filter((f) => f.type === "hello");
    try {
      await ctx.until(() => hellos().length === 1);
      await ctx.config.set(ctx.paths.config, "metrics:interval", "1m");
      await ctx.config.reload();
      await ctx.until(() => rereads === 1);
      ctx.say({
        type: "config",
        revision: 3,
        config: { metrics: { interval: "30s" } },
      });
      await ctx.until(() => hellos().length === 2);
      slow.resolve();
      await Bun.sleep(100);
      expect(hellos().map((f) => [f.configRevision, f.config])).toEqual([
        [0, { metrics: { interval: "5m" } }],
        [3, { metrics: { interval: "30s" } }],
      ]);
    } finally {
      slow.resolve();
      await ctx.cleanup();
    }
  });

  it("says hello after a push whose revision state.json could not take (#Q6924)", async () => {
    const ctx = await setup({
      push: { metrics: { interval: "30s" } },
      prepare: (state) => {
        const store = state as unknown as {
          persist: (snapshot: any) => Promise<void>;
        };
        const persist = store.persist.bind(store);
        let failed = false;
        store.persist = async (snapshot) => {
          if (snapshot.lore.configRevision === 3 && !failed) {
            failed = true;
            throw new Error("ENOSPC");
          }
          await persist(snapshot);
        };
      },
    });
    try {
      await ctx.until(() =>
        ctx.received.some((f) => f.type === "hello" && f.configRevision === 3),
      );
      expect(
        ctx.received.find((f) => f.type === "hello" && f.configRevision === 3)
          ?.config,
      ).toEqual({ metrics: { interval: "30s" } });
    } finally {
      await ctx.cleanup();
    }
  });

  it("names only the keys set on the machine since Lore's last push (#Q5123)", () => {
    const base = {
      metrics: { interval: "30s" },
      apps: { enabled: true, baseDomain: "apps.example.app" },
    };
    const here = {
      lore: { token: "mch_live_box" },
      metrics: { interval: "30s" },
      // Turned off and given a port here, while offline.
      apps: { enabled: false, baseDomain: "apps.example.app", port: 8080 },
      runners: { user: "bay-runner" },
    };
    const pushed = {
      lore: { token: "mch_live_box" },
      // Lore changed the interval itself and removed baseDomain on purpose.
      metrics: { interval: "1m" },
      apps: { enabled: true },
      runners: { user: "bay-runner" },
    };
    expect(MachineLink.overriddenKeys(here, pushed, base)).toEqual({
      dropped: ["apps:port"],
      replaced: ["apps:enabled"],
    });
  });

  it("logs Lore's { error } answer as a refusal, not as a frame it does not know (#Q5265)", async () => {
    class TestLink extends MachineLink {
      public testReceive = this.receive.bind(this);
    }
    const alepha = Alepha.create()
      .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
      .with(AlephaServerLinksClient);
    const link = alepha.inject(TestLink);
    const logs = alepha.inject(MemoryDestinationProvider);

    await link.testReceive(
      JSON.stringify({
        error: "Invalid input: a version is x.y.z at /version",
      }),
    );
    expect(logs.wasLogged("Lore refused a frame this Bay sent", "WARN")).toBe(
      true,
    );
    expect(logs.wasLogged("does not know")).toBe(false);

    await link.testReceive(JSON.stringify({ type: "nonsense" }));
    expect(logs.wasLogged("Lore sent a frame this Bay does not know")).toBe(
      true,
    );
  });

  it("says hello again at revision 0 when Lore welcomes it as another machine (#Q5123)", async () => {
    const ctx = await setup({
      quiet: true,
      state: {
        machineId: "0193a9c2-6c55-7000-8000-0000000000ff",
        lore: { configRevision: 4, config: { metrics: { interval: "1m" } } },
      },
    });
    try {
      await ctx.until(
        () => ctx.received.filter((f) => f.type === "hello").length === 2,
      );
      const hellos = ctx.received.filter((f) => f.type === "hello");
      expect(hellos[0].configRevision).toBe(4);
      // Lore takes the config as its copy only at the revision it holds.
      expect(hellos[1].configRevision).toBe(0);
      expect(ctx.state.current.machineId).toBe(MACHINE_ID);
      expect(ctx.state.current.lore.config).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });

  it("stops only once the welcome's state write is done, so nothing writes into a removed data dir (#Q5223)", async () => {
    // Other modules may write the state too: only the welcome's write, the
    // one that sets `lastConnectedAt`, is the link's to wait for.
    let welcomeWriting = false;
    let welcomeWritten = false;
    const ctx = await setup({
      quiet: true,
      prepare: (state) => {
        const store = state as unknown as {
          current: { lore: { lastConnectedAt?: string } };
          persist: (...args: unknown[]) => Promise<void>;
          update: (change: (state: any) => void) => Promise<void>;
        };
        const persist = store.persist.bind(store);
        store.persist = async (...args) => {
          await Bun.sleep(300);
          await persist(...args);
        };
        const update = store.update.bind(store);
        store.update = (change) => {
          const probe = structuredClone(store.current);
          change(probe);
          const welcome =
            probe.lore.lastConnectedAt !== store.current.lore.lastConnectedAt;
          const written = update(change);
          if (welcome) {
            welcomeWriting = true;
            void written.then(
              () => {
                welcomeWritten = true;
              },
              () => {},
            );
          }
          return written;
        };
      },
    });
    try {
      await ctx.until(() => welcomeWriting);
    } finally {
      // What the spec's cleanup does: stop, then remove the data dir.
      await ctx.cleanup();
    }
    expect(welcomeWritten).toBe(true);
  });

  for (const active of ["new", "old"] as const) {
    it(`says an upgrade is done once its version runs, the links naming the ${active} one (#Q6928)`, async () => {
      const UPGRADE_ID = "0193a9c2-6c55-7000-8000-0000000000c4";
      const prefix = await mkdtemp(join(tmpdir(), "bay-link-install-"));
      const before = process.env.BAY_PREFIX;
      process.env.BAY_PREFIX = prefix;
      const { version } = new BayInfo();
      await symlink(
        join("versions", active === "new" ? version : "0.0.1"),
        join(prefix, "current"),
      );
      const ctx = await setup({
        state: {
          upgrade: {
            from: "0.0.1",
            to: version,
            at: "2027-01-02T00:00:00.000Z",
            commandId: UPGRADE_ID,
            step: "handoff",
          },
        },
      });
      try {
        const event = () =>
          ctx.received.find(
            (f) => f.type === "event" && String(f.kind).startsWith("upgrade"),
          );
        await ctx.until(() => event() !== undefined);
        const ack = ctx.received.find((f) => f.id === UPGRADE_ID);
        expect(ack?.status).toBe("done");
        expect(event()?.kind).toBe("upgraded");
        expect(event()?.data.running).toBe(version);
        if (active === "new") {
          expect(ack?.reason).toBeUndefined();
          expect(event()?.data.warning).toBeUndefined();
        } else {
          expect(ack?.reason).toContain(
            "the next restart starts Bay 0.0.1 again",
          );
          expect(event()?.data.warning).toBe(ack?.reason);
        }
      } finally {
        await ctx.cleanup();
        if (before === undefined) delete process.env.BAY_PREFIX;
        else process.env.BAY_PREFIX = before;
        await rm(prefix, { recursive: true, force: true });
      }
    });
  }

  it("goes on when state.json cannot be written: a welcome settles the upgrade and the restart and runs its listeners, a push is applied, and a link that drops comes back (#Q6925)", async () => {
    const UPGRADE_ID = "0193a9c2-6c55-7000-8000-0000000000c2";
    const RESTART_ID = "0193a9c2-6c55-7000-8000-0000000000c3";
    const at = "2027-01-02T00:00:00.000Z";
    const ctx = await setup({
      push: { metrics: { interval: "30s" } },
      state: {
        upgrade: { from: "0.0.1", to: "0.0.2", at, commandId: UPGRADE_ID },
        restart: { commandId: RESTART_ID, at, pid: process.pid + 1 },
      },
    });
    // The link's own writes only: in a whole run, other modules write the
    // same state as they start, which is not what this is about.
    const refused: BayState[] = [];
    Object.assign(ctx.link, {
      state: Object.assign(Object.create(ctx.state), {
        update: async (change: (state: BayState) => void) => {
          change(ctx.state.current);
          refused.push(structuredClone(ctx.state.current));
          throw new Error("ENOSPC");
        },
      }),
    });
    let welcomes = 0;
    ctx.link.onWelcome(() => {
      welcomes += 1;
    });
    const acked = (id: string) =>
      ctx.received.some(
        (f) => f.type === "ack" && f.id === id && f.status !== "running",
      );
    try {
      await ctx.until(() => welcomes > 0);
      await ctx.until(() => acked(UPGRADE_ID) && acked(RESTART_ID));
      expect(ctx.state.current.upgrade).toBeUndefined();
      expect(ctx.state.current.restart).toBeUndefined();

      // The daemon runs the config pushed: it is never said to be refused.
      await ctx.until(() => ctx.received.some((f) => f.type === "config-ack"));
      expect(ctx.received.find((f) => f.type === "config-ack")).toEqual({
        type: "config-ack",
        revision: 3,
        status: "applied",
      });
      expect(ctx.config.current.metrics.interval).toBe("30s");
      expect(ctx.state.current.lore.configRevision).toBe(3);

      // The write made as the link closes fails too. A rejection nobody
      // handles, here or above, fails the run.
      const before = refused.length;
      (ctx.link as unknown as { socket: WebSocket }).socket.close();
      await ctx.until(() =>
        refused.slice(before).some((state) => !state.lore.connected),
      );
      await ctx.until(() => ctx.state.current.lore.connected);

      // Whatever else may fail in what the stop waits for ends Bay no more.
      const link = ctx.link as unknown as {
        track: (work: Promise<void>) => void;
      };
      link.track(Promise.reject(new Error("EIO")));
      await Bun.sleep(20);
    } finally {
      await ctx.cleanup();
    }
  });

  it("strips apps:backup:signingKey from hello and preserves a host-pinned key across Lore pushes (#Q5440)", () => {
    const signingKey = "a".repeat(64);
    const local = {
      lore: { url: "https://lore.example.app", token: "mch_live_1" },
      apps: {
        backup: {
          bucket: "bak",
          secretAccessKey: "s3-secret",
          signingKey,
        },
      },
    };
    const reported = MachineLink.reportedConfig(local);
    expect((reported.apps as any).backup.bucket).toBe("bak");
    expect((reported.apps as any).backup.signingKey).toBeUndefined();
    expect((reported.apps as any).backup.secretAccessKey).toBeUndefined();

    const pushed: Record<string, unknown> = {
      apps: {
        backup: {
          bucket: "bak",
          secretAccessKey: "new-s3-secret",
        },
      },
    };
    MachineLink.keepLocalSecrets(local, pushed);
    expect((pushed.apps as any).backup.signingKey).toBe(signingKey);
    expect((pushed.apps as any).backup.secretAccessKey).toBe("new-s3-secret");
  });

  it("terminates and reconnects when a peer misses heartbeat pongs (#Q5447)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-link-hb-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    const lore = Bun.serve({
      port: 0,
      fetch(request, server) {
        return new URL(request.url).pathname === MACHINE_WS_PATH &&
          server.upgrade(request)
          ? undefined
          : new Response("no", { status: 400 });
      },
      websocket: {
        message() {},
      },
    });
    await writeFile(
      paths.config,
      JSON.stringify({
        lore: { url: `http://localhost:${lore.port}`, token: "mch_live_box" },
        metrics: { enabled: false },
      }),
    );
    const alepha = Alepha.create().with(AlephaServerLinksClient);
    const link = alepha.inject(MachineLink);
    link.pingIntervalMillis = 30;
    link.pongTimeoutMillis = 40;
    await alepha.inject(ConfigStore).load(paths.config);
    await alepha.inject(StateStore).load(paths.state);

    // Fake socket that supports ping/terminate without answering pong.
    let pings = 0;
    let terminated = false;
    const listeners = new Map<string, Array<(...args: any[]) => void>>();
    const fakeSocket = {
      readyState: WebSocket.OPEN,
      ping() {
        pings += 1;
      },
      terminate() {
        terminated = true;
      },
      close() {},
      addEventListener(type: string, fn: (...args: any[]) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    } as unknown as WebSocket;

    try {
      const internal = link as unknown as {
        socket?: WebSocket;
        startHeartbeat: (s: WebSocket) => void;
        stopHeartbeat: () => void;
      };
      internal.socket = fakeSocket;
      internal.startHeartbeat(fakeSocket);
      const deadline = Date.now() + 2000;
      while (!terminated && Date.now() < deadline) await Bun.sleep(10);
      expect(pings).toBeGreaterThanOrEqual(1);
      expect(terminated).toBe(true);
      internal.stopHeartbeat();
    } finally {
      await lore.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps stopped=true if stop() runs while enrol() reloads config (#Q5447)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-link-enrol-"));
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
        lore: { url: "http://localhost:1", token: "mch_enrol_abc" },
        metrics: { enabled: false },
      }),
    );
    const alepha = Alepha.create().with(AlephaServerLinksClient);
    const link = alepha.inject(MachineLink);
    const config = alepha.inject(ConfigStore);
    const state = alepha.inject(StateStore);
    await config.load(paths.config);
    await state.load(paths.state);

    const internal = link as unknown as {
      paths?: BayPathSet;
      stopped: boolean;
      enrolling: boolean;
      links: { client: () => unknown };
      enrol: (url: string, token: string) => Promise<void>;
      stop: () => void;
    };
    internal.paths = paths;
    internal.stopped = false;
    internal.links = {
      client: () => ({
        machineEnrol: async () => ({
          machineId: MACHINE_ID,
          token: "mch_live_new",
        }),
      }),
    };
    const origReload = config.reload.bind(config);
    config.reload = async () => {
      // Simulate daemon stop arriving concurrently during enrol's reload.
      internal.stop();
      return origReload();
    };
    try {
      await internal.enrol("http://localhost:1", "mch_enrol_abc");
      expect(internal.stopped).toBe(true);
      expect(internal.enrolling).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("connects with the bearer it enrolled for when state.json cannot be written (#Q6926)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-link-enrol-"));
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: dir,
    };
    const bearers: Array<string | null> = [];
    const lore = Bun.serve({
      port: 0,
      fetch(request, server) {
        bearers.push(request.headers.get("authorization"));
        return server.upgrade(request)
          ? undefined
          : new Response("no", { status: 400 });
      },
      websocket: { message() {} },
    });
    await writeFile(
      paths.config,
      JSON.stringify({
        lore: {
          url: `http://localhost:${lore.port}`,
          token: "mch_enr_once",
        },
        metrics: { enabled: false },
      }),
    );
    const alepha = Alepha.create().with(AlephaServerLinksClient);
    const link = alepha.inject(MachineLink);
    const config = alepha.inject(ConfigStore);
    const state = alepha.inject(StateStore);
    await config.load(paths.config);
    await state.load(paths.state);
    let refused = 0;
    Object.assign(link, {
      links: {
        client: () => ({
          machineEnrol: async () => ({
            machineId: MACHINE_ID,
            token: "mch_live_new",
          }),
        }),
      },
      state: Object.assign(Object.create(state), {
        update: async (change: (state: BayState) => void) => {
          change(state.current);
          refused += 1;
          throw new Error("ENOSPC");
        },
      }),
    });
    const internal = link as unknown as {
      start: (paths: BayPathSet) => Promise<void>;
      stopAndDrain: () => Promise<void>;
    };
    try {
      await internal.start(paths);
      const deadline = Date.now() + 5000;
      while (!link.connected) {
        if (Date.now() > deadline) throw new Error("timed out");
        await Bun.sleep(10);
      }
      expect(refused).toBe(1);
      expect(bearers).toEqual(["Bearer mch_live_new"]);
      expect(config.current.lore.token).toBe("mch_live_new");
      expect(state.current.machineId).toBe(MACHINE_ID);
    } finally {
      await internal.stopAndDrain();
      await lore.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
