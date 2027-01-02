import { mkdir, readlink, rename, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { $env, z } from "alepha";

import type { BayMode } from "../core/BayPaths.ts";

/**
 * Where Bay's own code lives, apart from its config and state (which an
 * upgrade never touches):
 *
 * ```
 * <root>/bun/<x.y.z>/bun           each Bun a Bay version pinned
 * <root>/bun/current -> <x.y.z>    the active one
 * <root>/versions/<x.y.z>/         package.json, bun.lock, node_modules/@alepha/bay
 * <root>/current -> versions/<x.y.z>
 * <shim>                           exec <root>/bun/current/bun <root>/current/.../bay.js "$@"
 * ```
 *
 * Root is `/opt/bay` in system mode, `~/.local/share/bay` in user mode; the
 * shim is `/usr/local/bin/bay` or `~/.local/bin/bay`. `BAY_PREFIX` and
 * `BAY_SHIM` move them (the installer's own options); `BAY_HOME`, which the
 * specs use, puts both under it.
 */
export interface InstallPaths {
  root: string;
  bunRoot: string;
  bunCurrent: string;
  versions: string;
  current: string;
  shim: string;
}

export class InstallLayout {
  public static readonly BAY_PACKAGE = "@alepha/bay";
  protected readonly env = $env(
    z.object({
      BAY_HOME: z.text().optional(),
      BAY_PREFIX: z.text().optional(),
      BAY_SHIM: z.text().optional(),
    }),
  );

  public resolve(mode: BayMode): InstallPaths {
    const home = this.env.BAY_HOME;
    const root =
      this.env.BAY_PREFIX ??
      (home
        ? join(home, "install")
        : mode === "system"
          ? "/opt/bay"
          : join(homedir(), ".local", "share", "bay"));
    const shim =
      this.env.BAY_SHIM ??
      (home
        ? join(home, "bin", "bay")
        : mode === "system"
          ? "/usr/local/bin/bay"
          : join(homedir(), ".local", "bin", "bay"));
    return {
      root,
      bunRoot: join(root, "bun"),
      bunCurrent: join(root, "bun", "current"),
      versions: join(root, "versions"),
      current: join(root, "current"),
      shim,
    };
  }

  public bunBinary(paths: InstallPaths, version: string): string {
    return join(paths.bunRoot, version, "bun");
  }

  public versionDir(paths: InstallPaths, version: string): string {
    return join(paths.versions, version);
  }

  /** The bundle a version directory runs. */
  public entry(versionDir: string): string {
    return join(
      versionDir,
      "node_modules",
      InstallLayout.BAY_PACKAGE,
      "dist",
      "bay.js",
    );
  }

  /** The package.json of the Bay a version directory holds. */
  public manifest(versionDir: string): string {
    return join(
      versionDir,
      "node_modules",
      InstallLayout.BAY_PACKAGE,
      "package.json",
    );
  }

  /** The version `current` points at, or undefined before the first install. */
  public async active(paths: InstallPaths): Promise<string | undefined> {
    return this.linkTarget(paths.current);
  }

  public async activeBun(paths: InstallPaths): Promise<string | undefined> {
    return this.linkTarget(paths.bunCurrent);
  }

  /**
   * Point both links at a version and its Bun, each in one `rename(2)`: a
   * reader sees the old target or the new one, never no link.
   */
  public async activate(
    paths: InstallPaths,
    version: string,
    bunVersion: string,
  ): Promise<void> {
    await InstallLayout.swapLink(paths.bunCurrent, bunVersion);
    await InstallLayout.swapLink(paths.current, join("versions", version));
  }

  /**
   * What to tell when `version` runs and `current` does not name it: what the
   * next restart does, and how to put it right. Undefined when it does.
   */
  public async unmoved(
    paths: InstallPaths,
    version: string,
    bunVersion: string,
  ): Promise<string | undefined> {
    const active = await this.active(paths);
    if (active === version) return undefined;
    return [
      `Bay ${version} runs, but ${paths.current} could not be moved to it:`,
      active
        ? `the next restart starts Bay ${active} again.`
        : "the next restart may not start Bay.",
      `Once the disk takes writes, run both: ln -sfn ${bunVersion} ${paths.bunCurrent} and: ln -sfn versions/${version} ${paths.current}`,
    ].join(" ");
  }

  /**
   * The two-line launcher on PATH. Never `bunx`: a service that resolved the
   * package at every start would not start during a registry outage.
   */
  public shimScript(paths: InstallPaths): string {
    return [
      "#!/bin/sh",
      `exec ${join(paths.bunCurrent, "bun")} ${this.entry(paths.current)} "$@"`,
      "",
    ].join("\n");
  }

  protected async linkTarget(link: string): Promise<string | undefined> {
    try {
      return basename(await readlink(link));
    } catch {
      return undefined;
    }
  }

  /**
   * Replace (or create) a symlink atomically: a temporary link renamed over it.
   */
  public static async swapLink(link: string, target: string): Promise<void> {
    await mkdir(dirname(link), { recursive: true });
    const temporary = `${link}.next-${process.pid}`;
    await rm(temporary, { force: true });
    await symlink(target, temporary);
    await rename(temporary, link);
  }
}
