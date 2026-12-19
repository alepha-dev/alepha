import { afterEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pkg from "../package.json" with { type: "json" };
import { type FakeRelease, fakeRelease } from "./fixtures/release.ts";

/**
 * `install.sh` itself, run by `sh` against a local registry and a
 * fake Bun release. What it hands to (`bay install`) is the code the upgrade
 * spec proves; here the fake Bay only records how it was called.
 */
const SCRIPT = join(import.meta.dir, "..", "install.sh");
const BUN_VERSION = pkg.bay.bun;

let release: FakeRelease | undefined;
let home: string | undefined;

afterEach(async () => {
  await release?.stop();
  release = undefined;
  if (home) await rm(home, { recursive: true, force: true });
  home = undefined;
});

const runScript = async (env: Record<string, string>) => {
  home = await mkdtemp(join(tmpdir(), "bay-sh-"));
  const proc = Bun.spawn(["sh", SCRIPT], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      BAY_USER: "1",
      BAY_PREFIX: join(home, "prefix"),
      BUN_INSTALL_CACHE_DIR: join(home, "bun-cache"),
      // bunx keeps what it installed under TMPDIR, by name and version.
      TMPDIR: home,
      FAKE_BAY_ARGV: join(home, "argv.json"),
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { out, err, code, home };
};

describe("install.sh", () => {
  it("pins the Bun package.json names", async () => {
    const script = await readFile(SCRIPT, "utf8");
    expect(script).toContain(`BUN_VERSION="${BUN_VERSION}"`);
  });

  it("installs the pinned Bun, checked, then hands over to bay install", async () => {
    release = await fakeRelease([{ version: "1.0.0", bun: BUN_VERSION }]);
    const run = await runScript({
      BAY_REGISTRY: release.registry,
      BAY_BUN_RELEASES: release.buns,
      BAY_VERSION: "1.0.0",
    });
    expect(run.err).not.toContain("install.sh:");
    expect(run.code).toBe(0);
    expect(
      existsSync(join(run.home, "prefix", "bun", BUN_VERSION, "bun")),
    ).toBe(true);
    expect(
      JSON.parse(await readFile(join(run.home, "argv.json"), "utf8")),
    ).toEqual(["install", "--user", "--version", "1.0.0"]);
  }, 60_000);

  it("retries transient failures when downloading Bun release assets (#Q5624)", async () => {
    release = await fakeRelease([{ version: "1.0.0", bun: BUN_VERSION }], {
      transientBunFailures: 1,
    });
    const run = await runScript({
      BAY_REGISTRY: release.registry,
      BAY_BUN_RELEASES: release.buns,
      BAY_VERSION: "1.0.0",
    });
    expect(run.err).not.toContain("install.sh:");
    expect(run.code).toBe(0);
    expect(
      existsSync(join(run.home, "prefix", "bun", BUN_VERSION, "bun")),
    ).toBe(true);
    expect(
      release.requests.filter((p) => p.endsWith("/SHASUMS256.txt")).length,
    ).toBe(2);
    expect(release.requests.filter((p) => p.endsWith(".zip")).length).toBe(2);
  }, 60_000);

  it("refuses a Bun zip that does not match SHASUMS256.txt", async () => {
    release = await fakeRelease([{ version: "1.0.0", bun: BUN_VERSION }], {
      corruptBun: BUN_VERSION,
    });
    const run = await runScript({
      BAY_REGISTRY: release.registry,
      BAY_BUN_RELEASES: release.buns,
    });
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("does not match SHASUMS256.txt");
    expect(
      existsSync(join(run.home, "prefix", "bun", BUN_VERSION, "bun")),
    ).toBe(false);
  });

  it("refuses a 32-bit ARM host, saying why", async () => {
    const run = await runScript({ BAY_ARCH: "armv7l" });
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("32-bit ARM");
  });

  it("refuses the Go Bay's enrolment secret", async () => {
    const run = await runScript({ LORE_ESTATE_SECRET: "est_x" });
    expect(run.code).not.toBe(0);
    expect(run.err).toContain("LORE_TOKEN");
  });

  it("refuses to run over a Go Bay, printing how to remove it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bay-go-"));
    await mkdir(join(dir, "bin"), { recursive: true });
    await writeFile(join(dir, "bin", "bay"), "go");
    try {
      const run = await runScript({ BAY_PREFIX: dir });
      expect(run.code).not.toBe(0);
      expect(run.err).toContain("a Go Bay is installed here");
      expect(run.err).toContain("systemctl disable --now bay");
      expect(existsSync(join(dir, "bin", "bay"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
