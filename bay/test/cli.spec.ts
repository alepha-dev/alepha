import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pkg from "../package.json" with { type: "json" };

const bin = join(import.meta.dir, "../src/bin/bay.ts");

async function bay(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", bin, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("bay CLI", () => {
  it("answers version as JSON", async () => {
    const { stdout, code } = await bay(["version", "--json"]);
    expect(code).toBe(0);
    const version = JSON.parse(stdout);
    expect(version.version).toBe(pkg.version);
    expect(version.bun).toBe(Bun.version);
    expect(version.pinnedBun).toBe(pkg.bay.bun);
  });

  it("reports the Bun range in doctor", async () => {
    const { stdout } = await bay(["doctor", "--json", "--user"]);
    const report = JSON.parse(stdout);
    const bun = report.checks.find((it: { name: string }) => it.name === "bun");
    expect(bun.status).toBe("ok");
  });

  it("runs in the foreground until SIGTERM", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-cli-"));
    try {
      const proc = Bun.spawn(["bun", bin, "start", "--user", "--foreground"], {
        env: { ...process.env, BAY_HOME: home },
        stdout: "pipe",
        stderr: "pipe",
      });
      let seen = "";
      const decoder = new TextDecoder();
      const drain = async (stream: ReadableStream<Uint8Array>) => {
        for await (const chunk of stream) {
          seen += decoder.decode(chunk);
        }
      };
      const drained = Promise.all([drain(proc.stdout), drain(proc.stderr)]);
      const deadline = Date.now() + 10_000;
      while (!seen.includes("running") && Date.now() < deadline) {
        await Bun.sleep(50);
      }
      expect(seen).toContain("running (user mode");
      proc.kill("SIGTERM");
      expect(await proc.exited).toBe(0);
      await drained;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("refuses to start a service that is not installed", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-cli-"));
    try {
      const { code, stderr, stdout } = await bay(["start", "--user"], {
        BAY_HOME: home,
        XDG_CONFIG_HOME: home,
        HOME: home,
      });
      expect(code).not.toBe(0);
      expect(stdout + stderr).toContain("--foreground");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
