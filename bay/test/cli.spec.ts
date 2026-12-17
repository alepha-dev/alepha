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
    const home = await mkdtemp(join(tmpdir(), "bay-cli-doc-"));
    try {
      const { stdout } = await bay(["doctor", "--json", "--user"], {
        BAY_HOME: home,
        HOME: home,
        XDG_CONFIG_HOME: home,
      });
      const report = JSON.parse(stdout);
      const bun = report.checks.find(
        (it: { name: string }) => it.name === "bun",
      );
      expect(bun.status).toBe("ok");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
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

  it("sets, gets and deletes keys, reloading a running Bay, and stops it over its socket", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-cli-"));
    const env = { BAY_HOME: home, HOME: home, XDG_CONFIG_HOME: home };
    try {
      expect(
        (await bay(["set", "metrics:interval", "5m"], env)).stdout,
      ).toContain("not running");
      const proc = Bun.spawn(["bun", bin, "start", "--user", "--foreground"], {
        env: { ...process.env, ...env },
        stdout: "ignore",
        stderr: "ignore",
      });
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (
          (await bay(["doctor", "--json", "--user"], env)).stdout.includes(
            '"running',
          )
        ) {
          break;
        }
        await Bun.sleep(100);
      }
      const set = await bay(["set", "apps:proxy:port", "8081"], env);
      expect(set.stdout).toContain("apps:proxy:port set, Bay reloaded");
      expect((await bay(["get", "apps:proxy:port"], env)).stdout.trim()).toBe(
        "8081",
      );
      await bay(["del", "apps:proxy:port"], env);
      expect((await bay(["get", "apps:proxy:port"], env)).stdout.trim()).toBe(
        "8080",
      );
      // An unset optional key: one line and exit 1, never a stack trace.
      const unset = await bay(["get", "apps:dataDir"], env);
      expect(unset.code).toBe(1);
      expect(`${unset.stdout}${unset.stderr}`).toContain(
        "apps:dataDir is not set and has no default",
      );
      expect(`${unset.stdout}${unset.stderr}`).not.toContain("    at ");
      const refused = await bay(["set", "apps:proxy:port", "high"], env);
      expect(refused.code).not.toBe(0);
      expect((await bay(["stop", "--user"], env)).code).toBe(0);
      expect(await proc.exited).toBe(0);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("pins apps:backup:signingKey with --pin and refuses invalid invocations (#Q5440)", async () => {
    const home = await mkdtemp(join(tmpdir(), "bay-cli-pin-"));
    const env = { BAY_HOME: home, HOME: home, XDG_CONFIG_HOME: home };
    try {
      // Refused without secretAccessKey.
      const noSecret = await bay(
        ["set", "apps:backup:signingKey", "--pin", "--user"],
        env,
      );
      expect(noSecret.code).not.toBe(0);
      expect(noSecret.stdout + noSecret.stderr).toContain("secretAccessKey");

      // Refused on any other key.
      const wrongKey = await bay(
        ["set", "apps:backup:bucket", "--pin", "--user"],
        env,
      );
      expect(wrongKey.code).not.toBe(0);
      expect(wrongKey.stdout + wrongKey.stderr).toContain(
        "apps:backup:signingKey",
      );

      // Refused with a value argument.
      const withVal = await bay(
        ["set", "apps:backup:signingKey", "abcd", "--pin", "--user"],
        env,
      );
      expect(withVal.code).not.toBe(0);
      expect(withVal.stdout + withVal.stderr).toContain("no value argument");

      // Refused when value omitted without --pin.
      const missingVal = await bay(
        ["set", "apps:backup:bucket", "--user"],
        env,
      );
      expect(missingVal.code).not.toBe(0);
      expect(missingVal.stdout + missingVal.stderr).toContain("missing value");

      // Set secretAccessKey and pin it.
      expect(
        (
          await bay(
            ["set", "apps:backup:secretAccessKey", "my-r2-secret", "--user"],
            env,
          )
        ).code,
      ).toBe(0);
      const pinned = await bay(
        ["set", "apps:backup:signingKey", "--pin", "--user"],
        env,
      );
      expect(pinned.code).toBe(0);
      expect(pinned.stdout).toContain("apps:backup:signingKey pinned");

      // Masked by default, 64-char hex when revealed.
      const masked = await bay(
        ["get", "apps:backup:signingKey", "--user"],
        env,
      );
      expect(masked.code).toBe(0);
      expect(masked.stdout.trim()).toMatch(/^[0-9a-f]{4}…$/);

      const revealed = await bay(
        ["get", "apps:backup:signingKey", "--reveal", "--user"],
        env,
      );
      expect(revealed.code).toBe(0);
      expect(revealed.stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);
});
