import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { AlephaError, $env, $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BunInstaller, exists } from "./BunInstaller.ts";
import {
  BAY_PACKAGE,
  InstallLayout,
  type InstallPaths,
} from "./InstallLayout.ts";
import { type AttestationList, Provenance } from "./Provenance.ts";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/**
 * Whether `BAY_INSECURE_REGISTRY=1` may skip the provenance check: only for a
 * registry on this machine's loopback, the local verdaccio an end-to-end
 * test publishes an unsigned build to. Set beside any other registry, it is
 * refused rather than ignored, so a typo never installs an unsigned Bay.
 */
export const insecureRegistry = (
  registry: string,
  env: Record<string, string | undefined> = process.env,
): boolean => {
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
};

/** A strict `x.y.z`: no range, no tag, no prerelease. */
export const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export interface InstalledVersion {
  version: string;
  /** The Bun this version pins, installed beside it. */
  bun: string;
  dir: string;
}

/**
 * Installs one Bay version into `<root>/versions/<x.y.z>/`, the way both the
 * self-upgrade and `install.sh` do it:
 *
 * 1. the registry's metadata for that exact version (its `dist.integrity`);
 * 2. its npm provenance, verified ({@link Provenance}): signed by Alepha's
 *    release workflow, for this very tarball, or refused;
 * 3. `bun add @alepha/bay@x.y.z --exact` into a fresh folder, with the
 *    registry from `lore:registry` (npmjs by default; `HTTPS_PROXY` is
 *    honoured by Bun). Bun checks the tarball against the integrity, and the
 *    lockfile must record the integrity the provenance covers;
 * 4. the Bun it pins (`bay.bun`), installed if missing ({@link BunInstaller});
 * 5. `<its bun> <its bay.js> version --json` must answer the exact version.
 *
 * Only then is the folder renamed into place: a version folder that exists
 * is a version that passed every check.
 */
export class VersionInstaller {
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
      DEFAULT_REGISTRY
    ).replace(/\/$/, "");
  }

  public async install(
    paths: InstallPaths,
    version: string,
  ): Promise<InstalledVersion> {
    if (!EXACT_VERSION.test(version)) {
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
    if (insecureRegistry(registry, this.env)) {
      this.log.warn(
        `BAY_INSECURE_REGISTRY: installing ${BAY_PACKAGE}@${version} from ${registry} WITHOUT checking its provenance`,
      );
    } else {
      this.provenance.verify(
        { name: BAY_PACKAGE, version, integrity: meta.integrity },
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
        [process.execPath, "add", `${BAY_PACKAGE}@${version}`, "--exact"],
        work,
      );

      const locked = lockedIntegrity(
        await readFile(join(work, "bun.lock"), "utf8"),
        version,
      );
      if (locked !== meta.integrity) {
        throw new AlephaError(
          `bun installed ${BAY_PACKAGE}@${version} with integrity ${locked ?? "(none)"}, not the ${meta.integrity} its provenance covers`,
        );
      }

      const manifest = JSON.parse(
        await readFile(this.layout.manifest(work), "utf8"),
      ) as { version?: string; bay?: { bun?: string } };
      if (manifest.version !== version) {
        throw new AlephaError(
          `the registry served ${BAY_PACKAGE}@${manifest.version}, not ${version}`,
        );
      }
      const bunVersion = manifest.bay?.bun;
      if (!bunVersion || !EXACT_VERSION.test(bunVersion)) {
        throw new AlephaError(
          `${BAY_PACKAGE}@${version} names no exact Bun in bay.bun`,
        );
      }
      const bun = await this.bun.ensure(paths, bunVersion);
      const answered = await this.reportedVersion(bun, this.layout.entry(work));
      if (answered !== version) {
        throw new AlephaError(
          `${BAY_PACKAGE}@${version} answers "bay version" with ${answered ?? "nothing"}`,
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
   * The Bun of a version already in place, or undefined when the folder is
   * missing or not that version.
   */
  public async installed(
    dir: string,
    version: string,
  ): Promise<string | undefined> {
    if (!(await exists(this.layout.entry(dir)))) return undefined;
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
    const url = `${registry}/${BAY_PACKAGE.replace("/", "%2f")}/${version}`;
    const response = await fetch(url, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      throw new AlephaError(`${BAY_PACKAGE}@${version} is not on ${registry}`);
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
        `${registry} has no integrity for ${BAY_PACKAGE}@${version}`,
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
    url = `${registry}/-/npm/v1/attestations/${BAY_PACKAGE}@${version}`,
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

  /**
   * Remove every version but `keep`, and every Bun none of them pins.
   */
  public async prune(
    install: InstallPaths,
    keep: Array<string | undefined>,
  ): Promise<void> {
    const kept = new Set(keep.filter((it): it is string => !!it));
    const buns = new Set<string>();
    for (const version of await listDir(install.versions)) {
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
    for (const bun of await listDir(install.bunRoot)) {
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
}

const listDir = async (dir: string): Promise<string[]> => {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
};

/** The integrity `bun.lock` recorded for `@alepha/bay@<version>`. */
export const lockedIntegrity = (
  lock: string,
  version: string,
): string | undefined => {
  const key = `"${BAY_PACKAGE}@${version}"`;
  const at = lock.indexOf(key);
  if (at < 0) return undefined;
  const end = lock.indexOf("]", at);
  return /"(sha512-[A-Za-z0-9+/=]+)"/.exec(lock.slice(at, end))?.[1];
};
