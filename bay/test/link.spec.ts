import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_WS_PATH } from "@lore/core/machine";
import { Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { MachineLink } from "../src/link/MachineLink.ts";

/**
 * The Bay half of the link, against a socket that speaks Lore's frames: the
 * Lore half is proved against the real Lore by `machine-link.spec.ts` in
 * `lore/apps/lore`.
 */
const MACHINE_ID = "0193a9c2-6c55-7000-8000-000000000001";
const COMMAND_ID = "0193a9c2-6c55-7000-8000-0000000000c1";

async function setup(options: { quiet?: boolean } = {}) {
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
            config: { metrics: { interval: "30s" }, lore: { token: "evil" } },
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
      metrics: { interval: "5m" },
    }),
  );

  const alepha = Alepha.create().with(AlephaServerLinksClient);
  const link = alepha.inject(MachineLink);
  const daemon = alepha.inject(BayDaemon);
  const config = alepha.inject(ConfigStore);
  const state = alepha.inject(StateStore);
  await config.load(paths.config);
  await state.load(paths.state);
  let runs = 0;
  link.handle("noop", async () => {
    runs += 1;
  });
  const running = daemon.run(paths);
  const until = async (what: () => boolean) => {
    const deadline = Date.now() + 3000;
    while (!what()) {
      if (Date.now() > deadline) throw new Error("timed out");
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
    received,
    until,
    runs: () => runs,
    state,
    config,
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
        expect.objectContaining({ configRevision: 0, modules: ["metrics"] }),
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

      // A change that leaves the modules alone says nothing more.
      await ctx.config.set(ctx.paths.config, "metrics:interval", "1m");
      await ctx.config.reload();
      await Bun.sleep(200);
      expect(ctx.received.filter((f) => f.type === "hello")).toHaveLength(2);
    } finally {
      await ctx.cleanup();
    }
  });
});
