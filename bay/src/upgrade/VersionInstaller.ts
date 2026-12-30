import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { MACHINE_UPGRADE_VERSION } from "@lore/core/machine";
import { AlephaError, $env, $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BunInstaller } from "./BunInstaller.ts";
import { InstallLayout, type InstallPaths } from "./InstallLayout.ts";
import { type AttestationList, Provenance } from "./Provenance.ts";

export interface InstalledVersion {
  version: string;
  /** The Bun this version pins, installed beside it. */
  bun: string;
  dir: string;
}

export class VersionInstaller {
  public static readonly DEFAULT_REGISTRY = "https://registry.npmjs.org";
  /** A strict `x.y.z`: a release, or the Bun one pins. */
  public static readonly EXACT_VERSION =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  /** What Bay installs: a release, or a `latest` build, `x.y.z-latest.<n>`. */
  public static readonly BAY_VERSION = MACHINE_UPGRADE_VERSION;

  public static insecureRegistry(
    registry: string,
    env: Record<string, string | undefined> = process.env,
  ): boolean {
    if (!env.BAY_INSECURE_REGISTRY || env.BAY_INSECURE_REGISTRY === "0")
      return false;
    let host = "";
    try {
      host = new URL(registry).hostname;
    } catch {
      // Not a URL: not loopback.
    }
    if (["127.0.0.1", "localhost", "[::1]", "::1"].includes(host)) return true;
    throw new AlephaError(
      `BAY_INSECURE_REGISTRY skips the provenance check for a registry on this machine's loopback only, and ${registry} is not one: unset it`,
    );
  }

  /** The integrity `bun.lock` recorded for `@alepha/bay@<version>`. */
  public static lockedIntegrity(
    lock: string,
    version: string,
  ): string | undefined {
    const key = `"${InstallLayout.BAY_PACKAGE}@${version}"`;
    const at = lock.indexOf(key);
    if (at < 0) return undefined;
    const end = lock.indexOf("]", at);
    return /"(sha512-[A-Za-z0-9+/=]+)"/.exec(lock.slice(at, end))?.[1];
  }

  protected readonly log = $logger();
  protected readonly layout = $inject(InstallLayout);
  protected readonly bun = $inject(BunInstaller);
  protected readonly provenance = $inject(Provenance);
  protected readonly config = $inject(ConfigStore);
  protected readonly shell = $inject(ShellProvider);
  protected readonly env = $env(
    z.object({
      BAY_REGISTRY: z.text().optional(),
      BAY_INSECURE_REGISTRY: z.text().optional(),
    }),
  );

  public registry(): string {
    return (
      this.config.current.lore.registry ??
      this.env.BAY_REGISTRY ??
      VersionInstaller.DEFAULT_REGISTRY
    ).replace(/\/$/, "");
  }

  public async install(
    paths: InstallPaths,
    version: string,
  ): Promise<InstalledVersion> {
    if (!VersionInstaller.BAY_VERSION.test(version)) {
      throw new AlephaError(`"${version}" is not an exact x.y.z version`);
    }
    const dir = this.layout.versionDir(paths, version);
    const ready = await this.installed(dir, version);
    if (ready) {
      await this.bun.ensure(paths, ready);
      return { version, bun: ready, dir };
    }

    const registry = this.registry();
    const meta = await this.metadata(registry, version);
    if (VersionInstaller.insecureRegistry(registry, this.env)) {
      this.log.warn(
        `BAY_INSECURE_REGISTRY: installing ${InstallLayout.BAY_PACKAGE}@${version} from ${registry} WITHOUT checking its provenance`,
      );
    } else {
      this.provenance.verify(
        {
          name: InstallLayout.BAY_PACKAGE,
          version,
          integrity: meta.integrity,
        },
        await this.attestations(registry, version, meta.attestationsUrl),
      );
    }

    await mkdir(paths.versions, { recursive: true });
    const work = join(paths.versions, `.${version}-${process.pid}`);
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    try {
      await writeFile(
        join(work, "package.json"),
        `${JSON.stringify({ name: "bay-install", private: true }, null, 2)}\n`,
      );
      await writeFile(
        join(work, "bunfig.toml"),
        `[install]\nregistry = "${registry}/"\n`,
      );
      await this.runCmd(
        [
          process.execPath,
          "add",
          `${InstallLayout.BAY_PACKAGE}@${version}`,
          "--exact",
        ],
        work,
      );

      const locked = VersionInstaller.lockedIntegrity(
        await readFile(join(work, "bun.lock"), "utf8"),
        version,
      );
      if (locked !== meta.integrity) {
        throw new AlephaError(
          `bun installed ${InstallLayout.BAY_PACKAGE}@${version} with integrity ${locked ?? "(none)"}, not the ${meta.integrity} its provenance covers`,
        );
      }

      const manifest = JSON.parse(
        await readFile(this.layout.manifest(work), "utf8"),
      ) as { version?: string; bay?: { bun?: string } };
      if (manifest.version !== version) {
        throw new AlephaError(
          `the registry served ${InstallLayout.BAY_PACKAGE}@${manifest.version}, not ${version}`,
        );
      }
      const bunVersion = manifest.bay?.bun;
      if (!bunVersion || !VersionInstaller.EXACT_VERSION.test(bunVersion)) {
        throw new AlephaError(
          `${InstallLayout.BAY_PACKAGE}@${version} names no exact Bun in bay.bun`,
        );
      }
      const bun = await this.bun.ensure(paths, bunVersion);
      const answered = await this.reportedVersion(bun, this.layout.entry(work));
      if (answered !== version) {
        throw new AlephaError(
          `${InstallLayout.BAY_PACKAGE}@${version} answers "bay version" with ${answered ?? "nothing"}`,
        );
      }

      await rm(dir, { recursive: true, force: true });
      await rename(work, dir);
      this.log.info(`Installed Bay ${version} (Bun ${bunVersion})`);
      return { version, bun: bunVersion, dir };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  /**
   * The version one of the registry's dist-tags names, or undefined when the
   * package carries no such tag.
   */
  public async tagged(tag: string): Promise<string | undefined> {
    const url = `${this.registry()}/${InstallLayout.BAY_PACKAGE.replace("/", "%2f")}/${tag}`;
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new AlephaError(`GET ${url} answered ${response.status}`);
    }
    return ((await response.json()) as { version?: string }).version;
  }

  public async installed(
    dir: string,
    version: string,
  ): Promise<string | undefined> {
    if (!(await BunInstaller.exists(this.layout.entry(dir)))) return undefined;
    try {
      const manifest = JSON.parse(
        await readFile(this.layout.manifest(dir), "utf8"),
      ) as { version?: string; bay?: { bun?: string } };
      return manifest.version === version ? manifest.bay?.bun : undefined;
    } catch {
      return undefined;
    }
  }

  protected async metadata(
    registry: string,
    version: string,
  ): Promise<{ integrity: string; attestationsUrl?: string }> {
    const url = `${registry}/${InstallLayout.BAY_PACKAGE.replace("/", "%2f")}/${version}`;
    const response = await fetch(url, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      throw new AlephaError(
        `${InstallLayout.BAY_PACKAGE}@${version} is not on ${registry}`,
      );
    }
    if (!response.ok) {
      throw new AlephaError(`GET ${url} answered ${response.status}`);
    }
    const body = (await response.json()) as {
      version?: string;
      dist?: { integrity?: string; attestations?: { url?: string } };
    };
    if (body.version !== version || !body.dist?.integrity) {
      throw new AlephaError(
        `${registry} has no integrity for ${InstallLayout.BAY_PACKAGE}@${version}`,
      );
    }
    return {
      integrity: body.dist.integrity,
      attestationsUrl: body.dist.attestations?.url,
    };
  }

  protected async attestations(
    registry: string,
    version: string,
    url = `${registry}/-/npm/v1/attestations/${InstallLayout.BAY_PACKAGE}@${version}`,
  ): Promise<AttestationList> {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      return {};
    }
    if (!response.ok) {
      throw new AlephaError(`GET ${url} answered ${response.status}`);
    }
    return (await response.json()) as AttestationList;
  }

  public async prune(
    install: InstallPaths,
    keep: Array<string | undefined>,
  ): Promise<void> {
    const kept = new Set(keep.filter((it): it is string => !!it));
    const buns = new Set<string>();
    for (const version of await this.listDir(install.versions)) {
      if (version.startsWith(".")) continue;
      const dir = this.layout.versionDir(install, version);
      if (kept.has(version)) {
        const bun = await this.installed(dir, version);
        if (bun) buns.add(bun);
        continue;
      }
      await rm(dir, { recursive: true, force: true });
    }
    const active = await this.layout.activeBun(install);
    if (active) buns.add(active);
    for (const bun of await this.listDir(install.bunRoot)) {
      if (bun === "current" || bun.startsWith(".") || buns.has(bun)) continue;
      await rm(join(install.bunRoot, bun), { recursive: true, force: true });
    }
  }

  protected async runCmd(cmd: string[], cwd: string): Promise<void> {
    const result = await this.shell.capture(cmd, {
      root: cwd,
      env: { BUN_BE_BUN: "1" },
    });
    if (result.exitCode !== 0) {
      throw new AlephaError(
        `${cmd.slice(1).join(" ")} failed (${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(-2000)}`,
      );
    }
  }

  protected async reportedVersion(
    bun: string,
    entry: string,
  ): Promise<string | undefined> {
    const result = await this.shell.capture([bun, entry, "version", "--json"]);
    if (result.exitCode !== 0) return undefined;
    try {
      return (JSON.parse(result.stdout) as { version?: string }).version;
    } catch {
      return undefined;
    }
  }

  protected async listDir(dir: string): Promise<string[]> {
    try {
      return await readdir(dir);
    } catch {
      return [];
    }
  }
}
