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
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { ControlClient } from "../src/control/ControlClient.ts";

/**
 * The self-upgrade's handoff, between real processes: the running Bay is the
 * real CLI (`fixtures/bay-fixture.ts`), and the version it upgrades to is a
 * folder laid out as the installer lays it out.
 */
const FIXTURE = join(import.meta.dir, "fixtures", "bay-fixture.ts");
const control = Alepha.create().inject(ControlClient);

interface Box {
  home: string;
  socket: string;
  old: ReturnType<typeof Bun.spawn>;
  root: string;
}

const boxes: Box[] = [];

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

const startBay = async (env: Record<string, string> = {}): Promise<Box> => {
  const home = await mkdtemp(join(tmpdir(), "bay-handoff-"));
  const socket = join(home, "data", "control.sock");
  const old = Bun.spawn(
    [process.execPath, FIXTURE, "start", "--user", "--foreground"],
    {
      env: { ...process.env, BAY_HOME: home, ...env },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const box = { home, socket, old, root: join(home, "install") };
  boxes.push(box);
  const deadline = Date.now() + 10_000;
  while (!(await control.alive(socket))) {
    if (Date.now() > deadline) throw new Error("the Bay did not start");
    await Bun.sleep(50);
  }
  return box;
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

  // reusePort load-balances one port across two processes on Linux only.
  it.skipIf(process.platform !== "linux")(
    "hands over under load without refusing a connection",
    async () => {
      const port = 20_000 + Math.floor(Math.random() * 20_000);
      const box = await startBay({ FIXTURE_PORT: String(port) });
      await layVersion(
        box.root,
        "9.0.0",
        `import ${JSON.stringify(FIXTURE)};\n`,
      );

      let stop = false;
      let ok = 0;
      const failures: string[] = [];
      const pids = new Set<string>();
      const load = async () => {
        while (!stop) {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/`);
            pids.add(await response.text());
            ok += 1;
          } catch (error) {
            failures.push((error as Error).message);
          }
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
});
