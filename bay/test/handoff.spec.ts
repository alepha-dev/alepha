import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";

import { StateStore } from "../src/config/StateStore.ts";
import { ControlClient } from "../src/control/ControlClient.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { Ledger } from "../src/daemon/Ledger.ts";
import { Handoff } from "../src/upgrade/Handoff.ts";

/**
 * The self-upgrade's handoff, between real processes: the running Bay is the
 * real CLI (`fixtures/bay-fixture.ts`), and the version it upgrades to is a
 * folder laid out as the installer lays it out.
 */
const FIXTURE = join(import.meta.dir, "fixtures", "bay-fixture.ts");
const control = Alepha.create().inject(ControlClient);

interface Box {
  home: string;
  /** What its Bays print on stdout. */
  log: string;
  socket: string;
  old: ReturnType<typeof Bun.spawn>;
  root: string;
}

const boxes: Box[] = [];

/**
 * A port under 32768, where Linux starts giving outgoing connections theirs:
 * above it, one may be taken when the Bay binds it.
 */
const somePort = () => 20_000 + Math.floor(Math.random() * 6_000);

afterEach(async () => {
  for (const box of boxes.splice(0)) {
    await control.request(box.socket, "POST", "/v1/stop").catch(() => {});
    box.old.kill("SIGKILL");
    await Bun.sleep(200);
    await rm(box.home, { recursive: true, force: true });
  }
});

/**
 * Lay out version `version` as the installer would, its `bay.js` being
 * `script`, its Bun this one.
 */
const layVersion = async (root: string, version: string, script: string) => {
  const pkg = join(root, "versions", version, "node_modules", "@alepha", "bay");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@alepha/bay", version, bay: { bun: "0.0.1" } }),
  );
  await writeFile(join(pkg, "dist", "bay.js"), script);
  await mkdir(join(root, "bun", "0.0.1"), { recursive: true });
  if (!existsSync(join(root, "bun", "0.0.1", "bun"))) {
    await symlink(process.execPath, join(root, "bun", "0.0.1", "bun"));
  }
};

const startBay = async (
  env: Record<string, string> = {},
  files: Record<string, unknown> = {},
): Promise<Box> => {
  const home = await mkdtemp(join(tmpdir(), "bay-handoff-"));
  for (const [path, value] of Object.entries(files)) {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), JSON.stringify(value));
  }
  const socket = join(home, "data", "control.sock");
  const log = join(home, "bay.log");
  const old = Bun.spawn(
    [process.execPath, FIXTURE, "start", "--user", "--foreground"],
    {
      env: { ...process.env, BAY_HOME: home, ...env },
      // The successor of a handoff writes there too.
      stdout: Bun.file(log),
      stderr: "inherit",
    },
  );
  const box = { home, log, socket, old, root: join(home, "install") };
  boxes.push(box);
  const deadline = Date.now() + 10_000;
  while (!(await control.alive(socket))) {
    if (Date.now() > deadline) throw new Error("the Bay did not start");
    await Bun.sleep(50);
  }
  return box;
};

/**
 * Wait until `count` Bays have said in the box's log that they run: each says so once
 * every part has started.
 */
const untilRunning = async ({ log }: Box, count: number) => {
  const deadline = Date.now() + 20_000;
  const said = async () =>
    (await Bun.file(log).text()).match(/Bay \S+ running \(/g)?.length ?? 0;
  while ((await said()) < count) {
    if (Date.now() > deadline) {
      throw new Error(`no Bay runs: ${await Bun.file(log).text()}`);
    }
    await Bun.sleep(50);
  }
};

const status = (socket: string) =>
  control.request<{ pid: number; version: string }>(
    socket,
    "GET",
    "/v1/status",
  );

describe("the self-upgrade handoff", () => {
  it("rolls back when the new version is never ready", async () => {
    const box = await startBay({ BAY_HANDOFF_TIMEOUT_MS: "1500" });
    // A version that starts and never says it is ready.
    await layVersion(box.root, "9.0.0", "setInterval(() => {}, 1 << 30);\n");
    const before = await status(box.socket);

    const error = await control
      .request(box.socket, "POST", "/v1/upgrade", { version: "9.0.0" }, 20_000)
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("was not ready within 2 s");

    // The old Bay still serves, and nothing moved.
    const after = await status(box.socket);
    expect(after.pid).toBe(before.pid);
    expect(existsSync(join(box.root, "current"))).toBe(false);
    // Unfrozen: a second attempt is refused for the same reason, not as busy.
    const again = await control
      .request(box.socket, "POST", "/v1/upgrade", { version: "9.0.0" }, 20_000)
      .catch((e: Error) => e);
    expect(again).toBeInstanceOf(Error);
    expect((again as Error).message).toContain("was not ready");
  }, 30_000);

  it("rolls back when the new version exits", async () => {
    const box = await startBay();
    await layVersion(box.root, "9.0.0", "process.exit(3);\n");
    const error = await control
      .request(box.socket, "POST", "/v1/upgrade", { version: "9.0.0" }, 20_000)
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "exited (code 3) before it was ready",
    );
    expect((await status(box.socket)).pid).toBe(box.old.pid);
  }, 30_000);

  // There is no way back once the new Bay is ready (#Q6928): the old one used
  // to stay, its state frozen, until the new one killed it 90 s later.
  it("goes through when the links cannot be moved, and says so", async () => {
    const box = await startBay();
    await layVersion(box.root, "9.0.0", `import ${JSON.stringify(FIXTURE)};\n`);
    // A folder where the link goes: no rename replaces it.
    await mkdir(join(box.root, "current", "taken"), { recursive: true });

    const answer = await control.request(
      box.socket,
      "POST",
      "/v1/upgrade",
      { version: "9.0.0" },
      20_000,
    );
    expect(answer.outcome).toBe("handed-over");
    expect(answer.warning).toContain(
      `Bay 9.0.0 runs, but ${join(box.root, "current")} could not be moved to it`,
    );

    // It left by itself: a kill would be its exit's signal.
    expect(await box.old.exited).toBe(0);
    expect(box.old.signalCode).toBeNull();
    const deadline = Date.now() + 20_000;
    let next: { pid: number } | undefined;
    while (!next && Date.now() < deadline) {
      await Bun.sleep(50);
      next = await status(box.socket).catch(() => undefined);
    }
    expect(next?.pid).toBeGreaterThan(1);
    expect(next?.pid).not.toBe(box.old.pid);

    // Not frozen: what the one left changes reaches the disk. With no Lore
    // link, it clears the upgrade once it is up.
    const state = join(box.home, "data", "state.json");
    let written = await Bun.file(state).json();
    while (written.upgrade && Date.now() < deadline) {
      await Bun.sleep(50);
      written = await Bun.file(state).json();
    }
    expect(written.upgrade).toBeUndefined();
  }, 60_000);

  // reusePort load-balances one port across two processes on Linux only.
  it.skipIf(process.platform !== "linux")(
    "hands over under load without refusing a connection",
    async () => {
      const port = somePort();
      const box = await startBay(
        { FIXTURE_PID_PROXY: "1" },
        {
          "config/config.json": {
            apps: { enabled: true, proxy: { bind: "127.0.0.1", port } },
          },
        },
      );
      await layVersion(
        box.root,
        "9.0.0",
        `import ${JSON.stringify(FIXTURE)};\n`,
      );

      let stop = false;
      let ok = 0;
      const failures: string[] = [];
      const pids = new Set<string>();
      // A connection of its own for every request: kept alive, one that the
      // leaving listener resets in its queue is hardly ever met (#Q6668).
      const ask = async () => {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          headers: { connection: "close" },
        });
        return response.text();
      };
      // The control socket answers before the proxy listens.
      const listening = Date.now() + 10_000;
      while (!(await ask().catch(() => undefined))) {
        if (Date.now() > listening) throw new Error("the proxy never listened");
        await Bun.sleep(20);
      }
      const load = async () => {
        while (!stop) {
          try {
            pids.add(await ask());
            ok += 1;
          } catch (error) {
            failures.push((error as Error).message);
          }
          // Each connection stays in the kernel's tables for a minute or two:
          // with no pause, a few runs in a row fill them.
          await Bun.sleep(5);
        }
      };
      const loads = Array.from({ length: 8 }, load);
      await Bun.sleep(300);

      const answer = await control.request<{ outcome: string }>(
        box.socket,
        "POST",
        "/v1/upgrade",
        { version: "9.0.0" },
        30_000,
      );
      expect(answer.outcome).toBe("handed-over");

      // The new Bay takes the control socket once the old one has left.
      const deadline = Date.now() + 20_000;
      let next: { pid: number } | undefined;
      while (Date.now() < deadline) {
        next = await status(box.socket).catch(() => undefined);
        if (next && next.pid !== box.old.pid) break;
        await Bun.sleep(100);
      }
      expect(next?.pid).not.toBe(box.old.pid);
      await Bun.sleep(500);
      stop = true;
      await Promise.all(loads);

      expect(await box.old.exited).toBe(0);
      expect(failures).toEqual([]);
      expect(ok).toBeGreaterThan(100);
      expect(pids.has(String(box.old.pid))).toBe(true);
      expect(pids.has(String(next?.pid))).toBe(true);
      expect(await readlink(join(box.root, "current"))).toBe(
        join("versions", "9.0.0"),
      );
    },
    60_000,
  );

  // The old Bay has left by the time the new one first writes (#Q6927).
  it.skipIf(process.platform !== "linux")(
    "keeps the new Bay running when it cannot write state.json",
    async () => {
      const port = somePort();
      const box = await startBay(
        { FIXTURE_PID_PROXY: "1", FIXTURE_STATE_FULL: "successor" },
        {
          "config/config.json": {
            apps: { enabled: true, proxy: { bind: "127.0.0.1", port } },
          },
        },
      );
      await layVersion(
        box.root,
        "9.0.0",
        `import ${JSON.stringify(FIXTURE)};\n`,
      );
      await control.request(
        box.socket,
        "POST",
        "/v1/upgrade",
        { version: "9.0.0" },
        30_000,
      );
      expect(await box.old.exited).toBe(0);

      await untilRunning(box, 2);
      const next = await status(box.socket);
      expect(next.pid).not.toBe(box.old.pid);
      const answer = await fetch(`http://127.0.0.1:${port}/`);
      expect(await answer.text()).toBe(String(next.pid));
    },
    60_000,
  );

  // A stack's raw TCP port is Bay's own listener, not the proxy's (#Q6459).
  it.skipIf(process.platform !== "linux")(
    "keeps a stack's TCP port open throughout",
    async () => {
      const echo = createServer((socket) => {
        socket.on("error", () => {});
        socket.pipe(socket);
      });
      await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
      const target = (echo.address() as { port: number }).port;
      const port = somePort();
      const box = await startBay(
        { FIXTURE_BUSY_STOP_MS: "50" },
        {
          "config/config.json": {
            apps: { enabled: true, proxy: { port: port + 6_000 } },
          },
          "data/state.json": {
            stacks: {
              "crm/production": {
                stack: "crm",
                env: "production",
                revision: 1,
                tcp: { [port]: target },
              },
            },
          },
        },
      );
      await layVersion(
        box.root,
        "9.0.0",
        `import ${JSON.stringify(FIXTURE)};\n`,
      );

      // A connection accepted by the Bay that leaves is cut, and its client
      // reconnects. What must never happen to a new one is to be refused, on
      // a port nobody listens on, or reset in the queue of the listener that
      // closes (#Q6682).
      const ask = () =>
        new Promise<string>((resolve) => {
          const socket = connect(port, "127.0.0.1", () => socket.write("ping"));
          socket.once("data", (data) => {
            resolve(data.toString());
            socket.destroy();
          });
          socket.once("error", (error) =>
            resolve((error as NodeJS.ErrnoException).code ?? "error"),
          );
          socket.once("close", () => resolve("cut"));
        });
      const ready = Date.now() + 10_000;
      while ((await ask()) !== "ping" && Date.now() < ready)
        await Bun.sleep(50);

      let stop = false;
      const answers = new Map<string, number>();
      const load = async () => {
        while (!stop) {
          const answer = await ask();
          answers.set(answer, (answers.get(answer) ?? 0) + 1);
          // As above: a pause, or the kernel's tables fill.
          await Bun.sleep(5);
        }
      };
      const loads = Array.from({ length: 8 }, load);

      await control.request(
        box.socket,
        "POST",
        "/v1/upgrade",
        { version: "9.0.0" },
        30_000,
      );
      expect(await box.old.exited).toBe(0);
      const deadline = Date.now() + 20_000;
      while (
        !(await status(box.socket).catch(() => undefined)) &&
        Date.now() < deadline
      )
        await Bun.sleep(100);
      await Bun.sleep(500);
      stop = true;
      await Promise.all(loads);
      echo.close();

      expect(answers.get("ECONNREFUSED") ?? 0).toBe(0);
      expect(answers.get("ECONNRESET") ?? 0).toBe(0);
      expect(answers.get("ping")).toBeGreaterThan(50);
      // Served by the new Bay, the old one having exited.
      expect(await status(box.socket)).not.toMatchObject({
        pid: box.old.pid,
      });
    },
    60_000,
  );
});

// On a full disk, `bay start` was stopped and started again by its supervisor
// for as long as the disk stayed full, its apps down (#Q6927).
describe("a start on a disk that refuses writes", () => {
  it.skipIf(process.platform !== "linux")(
    "serves without its state.json, nor its PID file",
    async () => {
      const port = somePort();
      const box = await startBay(
        { FIXTURE_PID_PROXY: "1", FIXTURE_STATE_FULL: "always" },
        {
          "config/config.json": {
            apps: { enabled: true, proxy: { bind: "127.0.0.1", port } },
          },
          // An upgrade to settle: one more write, with no Lore to tell.
          "data/state.json": {
            upgrade: {
              from: "0.0.1",
              to: "9.0.0",
              at: "2027-01-01T00:00:00.000Z",
              step: "handoff",
            },
          },
          // A folder where the PID file goes: writing it fails.
          "data/bay.pid/taken": {},
        },
      );
      await untilRunning(box, 1);
      const answer = await fetch(`http://127.0.0.1:${port}/`);
      expect(await answer.text()).toBe(String(box.old.pid));
      expect((await status(box.socket)).pid).toBe(box.old.pid);
      expect(box.old.exitCode).toBeNull();
    },
    30_000,
  );
});

describe("a handoff that fails on a disk that refuses writes", () => {
  for (const refused of ["the PID file", "state.json"] as const) {
    it(`says why the new Bay did not start when ${refused} cannot be written (#Q6927)`, async () => {
      const dir = await mkdtemp(join(tmpdir(), "bay-handoff-"));
      try {
        const paths: BayPathSet = {
          mode: "user",
          config: join(dir, "config.json"),
          state: join(dir, "state.json"),
          socket: join(dir, "control.sock"),
          // A folder is there already: writing the file fails.
          pidFile: refused === "the PID file" ? dir : join(dir, "bay.pid"),
          dataDir: dir,
        };
        const alepha = Alepha.create();
        const handoff = alepha.inject(Handoff);
        const state = alepha.inject(StateStore);
        const ledger = alepha.inject(Ledger);
        await state.load(paths.state);
        if (refused === "state.json") {
          Object.assign(state, {
            persist: async () => {
              throw new Error("ENOSPC");
            },
          });
        }
        await expect(
          handoff.handOver(paths, [process.execPath, "-e", "process.exit(3)"]),
        ).rejects.toThrow("exited (code 3) before it was ready");
        expect(state.isFrozen).toBe(false);
        expect(ledger.isFrozen).toBe(false);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
});
