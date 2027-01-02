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
import { Ledger, LedgerBusy } from "../src/daemon/Ledger.ts";
import { Runners } from "../src/runners/Runners.ts";
import { Restarter } from "../src/upgrade/Restarter.ts";

/**
 * `bay-restart` (#Q5284): refused while a job runs or with no supervisor,
 * else the supervisor is asked and the Bay that comes up in a new process
 * acknowledges it.
 */
const MACHINE_ID = "0193a9c2-6c55-7000-8000-000000000001";
const COMMAND_ID = "0193a9c2-6c55-7000-8000-0000000000e1";

async function setup(
  options: {
    jobs?: string[];
    pulling?: string[];
    supervised?: boolean;
    restartCmd?: string[];
    state?: Record<string, unknown>;
    send?: boolean;
    /** Which of the restarter's state writes fail, the first being 1. */
    refuseWrite?: (write: number) => boolean;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "bay-restart-"));
  const paths: BayPathSet = {
    mode: "user",
    config: join(dir, "config.json"),
    state: join(dir, "state.json"),
    socket: join(dir, "control.sock"),
    pidFile: join(dir, "bay.pid"),
    dataDir: dir,
  };
  const received: Array<Record<string, any>> = [];
  const lore = Bun.serve({
    port: 0,
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname !== MACHINE_WS_PATH) {
        return new Response("no", { status: 404 });
      }
      return server.upgrade(request)
        ? undefined
        : new Response("no", { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const frame = JSON.parse(String(raw));
        received.push(frame);
        if (frame.type !== "hello") return;
        ws.send(JSON.stringify({ type: "welcome", machineId: MACHINE_ID }));
        if (options.send === false) return;
        ws.send(
          JSON.stringify({
            type: "command",
            id: COMMAND_ID,
            kind: "bay-restart",
            payload: { app: "", environment: "" },
          }),
        );
      },
    },
  });
  await writeFile(
    paths.config,
    JSON.stringify({
      lore: { url: `http://localhost:${lore.port}`, token: "mch_live_box" },
      metrics: { enabled: false },
    }),
  );
  if (options.state) {
    await writeFile(paths.state, JSON.stringify(options.state));
  }
  const alepha = Alepha.create()
    .with(AlephaServerLinksClient)
    .with({ provide: ShellProvider, use: BunShellProvider });
  const restarter = alepha.inject(Restarter);
  restarter.delayMillis = 0;
  const services = alepha.inject(ServiceManager);
  services.supervised = () => options.supervised ?? false;
  let restarts = 0;
  services.selfRestart = () => ({
    cmd: options.restartCmd ?? ["true"],
  });
  const run = services.run.bind(services);
  services.run = async (command) => {
    restarts += 1;
    await run(command);
  };
  const runners = alepha.inject(Runners);
  runners.runningIds = () => options.jobs ?? [];
  for (const id of options.pulling ?? []) {
    (runners as unknown as { starting: Set<string> }).starting.add(id);
  }
  const daemon = alepha.inject(BayDaemon);
  const ledger = alepha.inject(Ledger);
  const state = alepha.inject(StateStore);
  await alepha.inject(ConfigStore).load(paths.config);
  await state.load(paths.state);
  // The restarter's own writes only: the link writes the same state.
  let writes = 0;
  Object.assign(restarter, {
    state: Object.assign(Object.create(state), {
      update: async (change: Parameters<StateStore["update"]>[0]) => {
        writes += 1;
        if (!options.refuseWrite?.(writes)) return state.update(change);
        change(state.current);
        throw new Error("ENOSPC");
      },
    }),
  });
  const running = daemon.run(paths);
  const until = async (what: () => unknown) => {
    const deadline = Date.now() + 5000;
    while (!what()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await Bun.sleep(20);
    }
  };
  const acks = () =>
    received.filter((f) => f.type === "ack" && f.id === COMMAND_ID);
  const final = () => acks().find((f) => f.status !== "running");
  const cleanup = async () => {
    await daemon.stop();
    await running;
    await lore.stop(true);
    await rm(dir, { recursive: true, force: true });
  };
  return {
    until,
    acks,
    final,
    state,
    runners,
    ledger,
    restarts: () => restarts,
    cleanup,
  };
}

describe("bay-restart", () => {
  it("is refused while a job runs, and nothing restarts", async () => {
    const ctx = await setup({ jobs: ["job-1"], supervised: true });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: expect.stringContaining("while 1 job(s) run (job-1)"),
        }),
      );
      expect(ctx.restarts()).toBe(0);
      expect(ctx.state.current.restart).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });

  it("is refused where no supervisor runs this Bay", async () => {
    const ctx = await setup({ supervised: false });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()?.reason).toContain("No supervisor runs this Bay");
      expect(ctx.restarts()).toBe(0);
    } finally {
      await ctx.cleanup();
    }
  });

  it("asks the supervisor, says it is restarting, and leaves the done to the next process", async () => {
    const ctx = await setup({ supervised: true });
    try {
      await ctx.until(() => ctx.restarts() === 1);
      expect(ctx.acks()).toContainEqual(
        expect.objectContaining({
          status: "running",
          step: Restarter.STEP_RESTARTING,
        }),
      );
      expect(ctx.state.current.restart).toEqual({
        commandId: COMMAND_ID,
        at: expect.any(String),
        pid: process.pid,
      });
      // No job is taken until the stop (#Q5290), and the ledger is frozen (#Q5447).
      expect(ctx.runners.closedFor).toBe(Restarter.RESTARTING_REASON);
      expect(ctx.ledger.isFrozen).toBe(true);
      expect(() => ctx.ledger.begin("deploy web/prod")).toThrow(LedgerBusy);
      await Bun.sleep(100);
      expect(ctx.final()).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });

  it("fails the command when the supervisor refuses to restart", async () => {
    const ctx = await setup({ supervised: true, restartCmd: ["false"] });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: expect.stringContaining("false failed"),
        }),
      );
      expect(ctx.state.current.restart).toBeUndefined();
      // It did not restart: jobs are taken again (#Q5290) and ledger is unfrozen (#Q5447).
      expect(ctx.runners.closedFor).toBeUndefined();
      expect(ctx.ledger.isFrozen).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  it("still fails the command when the supervisor refuses and state.json cannot be written (#Q6926)", async () => {
    const ctx = await setup({
      supervised: true,
      restartCmd: ["false"],
      refuseWrite: (write) => write > 1,
    });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: expect.stringContaining("false failed"),
        }),
      );
      expect(ctx.state.current.restart).toBeUndefined();
      expect(ctx.runners.closedFor).toBeUndefined();
      expect(ctx.ledger.isFrozen).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  it("does not restart when it cannot write down that it does, and forgets the restart (#Q6926)", async () => {
    const ctx = await setup({ supervised: true, refuseWrite: () => true });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()).toEqual(
        expect.objectContaining({
          status: "failed",
          reason: expect.stringContaining("ENOSPC"),
        }),
      );
      expect(ctx.restarts()).toBe(0);
      expect(ctx.state.current.restart).toBeUndefined();
      expect(ctx.ledger.isFrozen).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  });

  it("counts a job still pulling its spec as one that runs (#Q5290)", async () => {
    const ctx = await setup({ jobs: [], pulling: ["job-2"], supervised: true });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()?.reason).toContain("while 1 job(s) run (job-2)");
      expect(ctx.runners.closedFor).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });

  it("is acknowledged done by the Bay that comes up in a new process", async () => {
    const ctx = await setup({
      send: false,
      state: {
        restart: {
          commandId: COMMAND_ID,
          at: new Date().toISOString(),
          pid: process.pid + 1,
        },
      },
    });
    try {
      await ctx.until(ctx.final);
      expect(ctx.final()).toEqual({
        type: "ack",
        id: COMMAND_ID,
        status: "done",
      });
      await ctx.until(() => !ctx.state.current.restart);
    } finally {
      await ctx.cleanup();
    }
  });
});
