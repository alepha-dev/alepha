import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { InstallCommand } from "../src/commands/InstallCommand.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { BayOutput } from "../src/core/BayOutput.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { Ledger, LedgerBusy } from "../src/daemon/Ledger.ts";
import { AlephaBay } from "../src/index.ts";
import { Runners } from "../src/runners/Runners.ts";
import { InstallLayout } from "../src/upgrade/InstallLayout.ts";
import { Provenance } from "../src/upgrade/Provenance.ts";
import { Upgrader } from "../src/upgrade/Upgrader.ts";
import { VersionInstaller } from "../src/upgrade/VersionInstaller.ts";
import attested from "./fixtures/provenance/alepha-1.1.0.json" with { type: "json" };
import attestedBay from "./fixtures/provenance/bay-1.2.0.json" with { type: "json" };
import {
  type FakeBay,
  type FakeRelease,
  fakeRelease,
  UnsignedProvenance,
} from "./fixtures/release.ts";

/** The message a promise rejects with, or "" when it resolves. */
const failure = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "",
    (error: unknown) => String(error),
  );

const ALEPHA_INTEGRITY =
  "sha512-EXNgGukfrDYaFXKcF/AGJA8A0ZVTDeXnm3/TcP/KgURgMozpebQJvpWl3pPdg5Ic3M6Ei56nhj4KweXcuzoFhg==";

describe("Provenance", () => {
  // A real npm attestation: Alepha's release workflow signed alepha@1.1.0.
  it("verifies a real Sigstore bundle from the release workflow", () => {
    expect(() =>
      new Provenance().verify(
        { name: "alepha", version: "1.1.0", integrity: ALEPHA_INTEGRITY },
        attested,
      ),
    ).not.toThrow();
  });

  // A scoped package: npm names it `pkg:npm/%40alepha/bay@1.2.0`.
  it("verifies a real bundle for a scoped package, its purl percent-encoded", () => {
    expect(() =>
      new Provenance().verify(
        {
          name: "@alepha/bay",
          version: "1.2.0",
          integrity:
            "sha512-imayuwvI7Wts12NN4rkzbjx9vRYFtMAo9tRgkJhu5dRGi9Y6/jP6jOy2eVpCL1N8HqRWnmZzGYpHGZ3WntIsFQ==",
        },
        attestedBay,
      ),
    ).not.toThrow();
  });

  it("refuses a tarball the provenance does not name", () => {
    expect(() =>
      new Provenance().verify(
        {
          name: "alepha",
          version: "1.1.0",
          integrity: `sha512-${Buffer.alloc(64).toString("base64")}`,
        },
        attested,
      ),
    ).toThrow("names another tarball");
  });

  it("refuses another package's provenance", () => {
    expect(() =>
      new Provenance().verify(
        { name: "@alepha/bay", version: "1.1.0", integrity: ALEPHA_INTEGRITY },
        attested,
      ),
    ).toThrow("is for another package");
  });

  it("refuses a bundle whose signature was tampered with", () => {
    const copy = structuredClone(attested) as any;
    const slsa = copy.attestations.find((it: any) =>
      it.predicateType.includes("slsa"),
    );
    slsa.bundle.dsseEnvelope.signatures[0].sig =
      Buffer.alloc(72).toString("base64");
    expect(() =>
      new Provenance().verify(
        { name: "alepha", version: "1.1.0", integrity: ALEPHA_INTEGRITY },
        copy,
      ),
    ).toThrow("does not verify");
  });

  it("refuses a package with no provenance", () => {
    expect(() =>
      new Provenance().verify(
        { name: "alepha", version: "1.1.0", integrity: ALEPHA_INTEGRITY },
        { attestations: [] },
      ),
    ).toThrow("has no SLSA provenance");
  });
});

describe("insecureRegistry", () => {
  it("skips the check only for a loopback registry, and refuses any other", () => {
    const on = { BAY_INSECURE_REGISTRY: "1" };
    expect(VersionInstaller.insecureRegistry("http://127.0.0.1:4873", on)).toBe(
      true,
    );
    expect(VersionInstaller.insecureRegistry("http://localhost:4873", on)).toBe(
      true,
    );
    expect(VersionInstaller.insecureRegistry("http://[::1]:4873", on)).toBe(
      true,
    );
    expect(
      VersionInstaller.insecureRegistry("https://registry.npmjs.org", {}),
    ).toBe(false);
    expect(
      VersionInstaller.insecureRegistry("http://127.0.0.1:4873", {
        BAY_INSECURE_REGISTRY: "0",
      }),
    ).toBe(false);
    for (const registry of [
      "https://registry.npmjs.org",
      "http://127.0.0.1.example.com",
      "http://10.0.0.2:4873",
    ])
      expect(() => VersionInstaller.insecureRegistry(registry, on)).toThrow(
        "loopback only",
      );
  });
});

describe("lockedIntegrity", () => {
  it("reads the integrity bun.lock recorded for one version", () => {
    const lock = `{
  "packages": {
    "@alepha/bay": ["@alepha/bay@1.2.3", "", { "bin": "dist/bay.js" }, "sha512-abc+/="],
  }
}`;
    expect(VersionInstaller.lockedIntegrity(lock, "1.2.3")).toBe(
      "sha512-abc+/=",
    );
    expect(VersionInstaller.lockedIntegrity(lock, "1.2.4")).toBeUndefined();
  });
});

/**
 * What a command printed, kept rather than written to stdout.
 */
class RecordedOutput extends BayOutput {
  public readonly lines: string[] = [];

  public override line(text = ""): void {
    this.lines.push(text);
  }
}

/**
 * Installs against a local registry and a fake Bun release, in-process, with
 * the Sigstore signature check stood in for (proved above on a real one).
 */
describe("installing and upgrading from a registry", () => {
  let home: string;
  let release: FakeRelease | undefined;
  const saved = { ...process.env };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "bay-install-"));
    process.env.BAY_HOME = home;
    // Never the user's own Bun cache: these are fake packages.
    process.env.BUN_INSTALL_CACHE_DIR = join(home, "bun-cache");
    delete process.env.BAY_PREFIX;
    delete process.env.BAY_SHIM;
    delete process.env.LORE_URL;
    delete process.env.LORE_TOKEN;
    delete process.env.LORE_ESTATE_SECRET;
    delete process.env.BAY_INGRESS;
    delete process.env.BAY_ACME_EMAIL;
    delete process.env.BAY_ACME_CA;
  });

  afterEach(async () => {
    await release?.stop();
    release = undefined;
    process.env = { ...saved };
    await rm(home, { recursive: true, force: true });
  });

  const createContainer = async () => {
    const alepha = Alepha.create()
      .with({ provide: Provenance, use: UnsignedProvenance })
      .with({ provide: BayOutput, use: RecordedOutput })
      .with(AlephaBay);
    const paths: BayPathSet = alepha.inject(BayPaths).resolve(true);
    await alepha.inject(ConfigStore).load(paths.config);
    const layout = alepha.inject(InstallLayout);
    return {
      alepha,
      paths,
      layout,
      install: layout.resolve("user"),
      installer: alepha.inject(VersionInstaller),
      output: alepha.inject(BayOutput) as RecordedOutput,
      config: alepha.inject(ConfigStore),
      command: alepha.inject(InstallCommand) as unknown as {
        run: (
          p: BayPathSet,
          v: string | undefined,
          skip: boolean,
        ) => Promise<void>;
      },
    };
  };

  const serve = async (bays: FakeBay[], options = {}) => {
    release = await fakeRelease(bays, options);
    process.env.BAY_REGISTRY = release.registry;
    process.env.BAY_BUN_RELEASES = release.buns;
    return createContainer();
  };

  it("installs a version with its pinned Bun, links and shim", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    await ctx.command.run(ctx.paths, undefined, true);

    expect(await readlink(ctx.install.current)).toBe(join("versions", "1.0.0"));
    expect(await readlink(ctx.install.bunCurrent)).toBe("9.9.1");
    expect(existsSync(ctx.layout.bunBinary(ctx.install, "9.9.1"))).toBe(true);
    const shim = await readFile(ctx.install.shim, "utf8");
    expect(shim).toContain(`${join(ctx.install.bunCurrent, "bun")} `);
    expect(shim).toContain(
      join("current", "node_modules", "@alepha", "bay", "dist", "bay.js"),
    );
    expect(shim).not.toContain("bunx");
  });

  it("refuses a Bun whose zip does not match SHASUMS256.txt", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }], {
      corruptBun: "9.9.1",
    });
    expect(
      await failure(ctx.installer.install(ctx.install, "1.0.0")),
    ).toContain("does not match its SHASUMS256.txt");
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.0.0"))).toBe(false);
    expect(existsSync(ctx.layout.bunBinary(ctx.install, "9.9.1"))).toBe(false);
  });

  it("refuses a version with no attestation", async () => {
    const ctx = await serve([
      { version: "1.0.0", bun: "9.9.1", unattested: true },
    ]);
    expect(
      await failure(ctx.installer.install(ctx.install, "1.0.0")),
    ).toContain("has no SLSA provenance");
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.0.0"))).toBe(false);
  });

  it("installs an unsigned version from a loopback registry with BAY_INSECURE_REGISTRY", async () => {
    process.env.BAY_INSECURE_REGISTRY = "1";
    const ctx = await serve([
      { version: "1.0.0", bun: "9.9.1", unattested: true },
    ]);
    await ctx.installer.install(ctx.install, "1.0.0");
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.0.0"))).toBe(true);
  });

  it("refuses a version built by another workflow", async () => {
    const ctx = await serve([
      { version: "1.0.0", bun: "9.9.1", workflow: ".github/workflows/x.yml" },
    ]);
    expect(
      await failure(ctx.installer.install(ctx.install, "1.0.0")),
    ).toContain("was built by");
  });

  it("refuses a version the registry does not have", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    expect(
      await failure(ctx.installer.install(ctx.install, "1.0.7")),
    ).toContain("is not on");
    expect(
      await failure(ctx.installer.install(ctx.install, "^1.0.0")),
    ).toContain("not an exact x.y.z");
  });

  it("installs the new Bun when a version pins another, and prunes older versions", async () => {
    const ctx = await serve([
      { version: "1.0.0", bun: "9.9.1" },
      { version: "1.1.0", bun: "9.9.2" },
      { version: "1.2.0", bun: "9.9.3" },
    ]);
    await ctx.command.run(ctx.paths, "1.0.0", true);
    await ctx.command.run(ctx.paths, "1.1.0", true);
    expect(await readlink(ctx.install.bunCurrent)).toBe("9.9.2");
    // The previous version and its Bun are kept, for a rollback by hand.
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.0.0"))).toBe(true);
    expect(existsSync(ctx.layout.bunBinary(ctx.install, "9.9.1"))).toBe(true);

    await ctx.command.run(ctx.paths, "1.2.0", true);
    expect(await readlink(ctx.install.current)).toBe(join("versions", "1.2.0"));
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.1.0"))).toBe(true);
    expect(existsSync(ctx.layout.versionDir(ctx.install, "1.0.0"))).toBe(false);
    expect(existsSync(ctx.layout.bunBinary(ctx.install, "9.9.1"))).toBe(false);
    expect(existsSync(ctx.layout.bunBinary(ctx.install, "9.9.2"))).toBe(true);
  });

  it("keeps config.json on a re-run, and only sets the Lore keys it is given", async () => {
    process.env.LORE_URL = "https://lore.example.com";
    process.env.LORE_TOKEN = "mch_enr_once";
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    await mkdir(join(home, "config"), { recursive: true });
    await writeFile(
      ctx.paths.config,
      JSON.stringify({
        runners: { path: "/opt/tools/bin" },
        metrics: { interval: "5m" },
      }),
    );
    await ctx.command.run(ctx.paths, "1.0.0", true);
    delete process.env.LORE_TOKEN;
    const rerun = await createContainer();
    await rerun.command.run(rerun.paths, "1.0.0", true);

    const written = JSON.parse(await readFile(ctx.paths.config, "utf8"));
    expect(written.runners.path).toBe("/opt/tools/bin");
    expect(written.metrics.interval).toBe("5m");
    expect(written.lore).toEqual({
      url: "https://lore.example.com",
      token: "mch_enr_once",
    });
  });

  it("refuses to install over a Go Bay, printing how to remove it", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    await mkdir(join(ctx.install.root, "bin"), { recursive: true });
    await writeFile(join(ctx.install.root, "bin", "bay"), "go");
    const error = await ctx.command
      .run(ctx.paths, "1.0.0", true)
      .catch((e: Error) => e);
    expect(String(error)).toContain("A Go Bay is installed here");
    expect(String(error)).toContain("rm ");
    expect(existsSync(ctx.install.current)).toBe(false);
  });

  it("sets a Caddy ingress for a Bay with no Lore link, and refuses one it cannot run", async () => {
    process.env.BAY_INGRESS = "caddy";
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    expect(await failure(ctx.command.run(ctx.paths, "1.0.0", true))).toContain(
      "BAY_ACME_EMAIL",
    );
    process.env.BAY_INGRESS = "cloudflare";
    const cf = await createContainer();
    expect(await failure(cf.command.run(cf.paths, "1.0.0", true))).toContain(
      "Cloudflare Account",
    );
    process.env.BAY_INGRESS = "caddy";
    process.env.BAY_ACME_EMAIL = "ops@example.app";
    process.env.BAY_ACME_CA =
      "https://acme-staging-v02.api.letsencrypt.org/directory";
    const ok = await createContainer();
    await ok.command.run(ok.paths, "1.0.0", true);
    const written = JSON.parse(await readFile(ok.paths.config, "utf8"));
    expect(written.apps.ingress).toEqual({
      mode: "caddy",
      caddy: {
        acmeEmail: "ops@example.app",
        acmeCa: "https://acme-staging-v02.api.letsencrypt.org/directory",
      },
    });
  });

  describe("the hint for a Bay with no Lore link (#Q5260)", () => {
    const hint = (lines: string[]) =>
      lines.filter((it) => it.startsWith("No Lore link"));

    it("prints it on Linux once the install succeeded", async () => {
      const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
      ctx.config.platform = "linux";
      await ctx.command.run(ctx.paths, "1.0.0", true);
      expect(hint(ctx.output.lines)).toHaveLength(1);
      // After the install line, never before it.
      const installed = ctx.output.lines.findIndex((it) =>
        it.startsWith("Bay 1.0.0 installed"),
      );
      expect(ctx.output.lines.indexOf(hint(ctx.output.lines)[0])).toBe(
        installed + 1,
      );
    });

    it("never prints it on macOS, where apps and their ingress do not run", async () => {
      const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
      ctx.config.platform = "darwin";
      await ctx.command.run(ctx.paths, "1.0.0", true);
      expect(ctx.output.lines.some((it) => it.startsWith("Bay 1.0.0"))).toBe(
        true,
      );
      expect(hint(ctx.output.lines)).toEqual([]);
    });

    it("never prints it before an install it refuses", async () => {
      const ctx = await serve([
        { version: "1.0.0", bun: "9.9.1", unattested: true },
      ]);
      ctx.config.platform = "linux";
      expect(
        await failure(ctx.command.run(ctx.paths, "1.0.0", true)),
      ).toContain("has no SLSA provenance");
      expect(hint(ctx.output.lines)).toEqual([]);
    });

    it("never prints it for a Bay given a Lore link", async () => {
      process.env.LORE_URL = "https://lore.example.app";
      const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
      ctx.config.platform = "linux";
      await ctx.command.run(ctx.paths, "1.0.0", true);
      expect(hint(ctx.output.lines)).toEqual([]);
    });
  });

  it("refuses the Go Bay's enrolment secret", async () => {
    process.env.LORE_ESTATE_SECRET = "est_old";
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    expect(await failure(ctx.command.run(ctx.paths, "1.0.0", true))).toContain(
      "LORE_TOKEN",
    );
  });

  it("refuses a downgrade and treats the running version as done", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    const upgrader = ctx.alepha.inject(Upgrader) as unknown as {
      paths?: BayPathSet;
      upgrade: (v: string) => Promise<string>;
    };
    upgrader.paths = ctx.paths;
    expect(await failure(upgrader.upgrade("0.0.1"))).toContain(
      "does not downgrade",
    );
    const running = (await import("../package.json")).version;
    expect(await upgrader.upgrade(running)).toBe("current");
  });

  it("takes no new job while it upgrades, and takes them again when it fails (#Q5290)", async () => {
    // No fake release: the install is replaced, and fails.
    const alepha = Alepha.create().with(AlephaBay);
    const upgrader = alepha.inject(Upgrader) as unknown as {
      paths?: BayPathSet;
      upgrade: (v: string) => Promise<string>;
    };
    upgrader.paths = alepha.inject(BayPaths).resolve(true);
    const runners = alepha.inject(Runners);
    let during: string | undefined;
    alepha.inject(VersionInstaller).install = async () => {
      during = runners.closedFor;
      throw new Error("the registry is down");
    };
    expect(await failure(upgrader.upgrade("99.0.0"))).toContain(
      "the registry is down",
    );
    expect(during).toBe(Upgrader.UPGRADING_REASON);
    expect(runners.closedFor).toBeUndefined();
  });

  it("refuses while a deploy runs, saying to try again, and installs nothing (#Q5301)", async () => {
    const ctx = await serve([{ version: "1.0.0", bun: "9.9.1" }]);
    const upgrader = ctx.alepha.inject(Upgrader) as unknown as {
      paths?: BayPathSet;
      upgrade: (v: string) => Promise<string>;
    };
    upgrader.paths = ctx.paths;
    const ledger = ctx.alepha.inject(Ledger);
    const end = ledger.begin("deploy web.production");
    try {
      const error = await upgrader.upgrade("99.0.0").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(LedgerBusy);
      expect((error as LedgerBusy).data.status).toBe(503);
      expect((error as Error).message).toContain(
        "while this is running: deploy web.production",
      );
    } finally {
      end();
    }
    expect(ledger.running()).toEqual([]);

    // Frozen while it installs, so no work starts; thawed when it fails.
    const failing = upgrader.upgrade("99.0.0");
    expect(ledger.isFrozen).toBe(true);
    expect(() => ledger.begin("deploy web.production")).toThrow(LedgerBusy);
    expect(await failure(failing)).toBeTruthy();
    expect(ledger.isFrozen).toBe(false);
  });
});
