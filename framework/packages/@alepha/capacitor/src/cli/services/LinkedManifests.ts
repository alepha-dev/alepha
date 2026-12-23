import { realpath } from "node:fs/promises";
import { relative } from "node:path";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

/**
 * The `Package.swift` of the plugins that are packages of the workspace.
 *
 * `cap sync ios` rewrites every plugin's manifest in place, to depend on the
 * Capacitor of the app being synced by a path inside that app. Under
 * `node_modules` the file is nobody's. A plugin linked from the workspace is
 * source: its checkout is left dirty, with a manifest that breaks every other
 * app once committed. Xcode needs the rewritten file while it compiles, so
 * the commands that compile (`build`, `dev`) put the original back after.
 *
 * The originals are kept on disk, beside the dev server's own state: a Ctrl+C
 * during a build ends the process before anything can be restored, and a
 * plain sync leaves the rewritten file on purpose. The next command that
 * compiles puts them back all the same.
 */
export class LinkedManifests {
  /**
   * The dependency only `cap sync` writes: a link it made inside one app.
   */
  protected static readonly REWRITTEN =
    /path:\s*"[^"]*CapApp-SPM\/symlinks\/capacitor-ios"/;

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Keep what each manifest holds, before a sync rewrites it. One a previous
   * sync left rewritten keeps the original recorded then.
   */
  public async keep(root: string): Promise<void> {
    const before = await this.journal(root);
    const next: ManifestJournal = {};
    for (const name of await this.dependencies(root)) {
      const dir = await this.linkedDir(root, name);
      if (!dir) continue;
      const file = this.fs.join(dir, "Package.swift");
      if (!(await this.fs.exists(file))) continue;

      const path = relative(root, file);
      const content = await this.fs.readTextFile(file);
      if (!LinkedManifests.REWRITTEN.test(content)) {
        next[path] = { original: content };
        continue;
      }
      const known = before[path];
      if (known && (known.synced ?? content) === content) {
        next[path] = { original: known.original };
      } else {
        this.log.warn(
          `${path} points at an app and its original is not known: restore it with git checkout before you commit.`,
        );
      }
    }
    await this.write(root, next);
  }

  /**
   * Record what the sync wrote, so an edit made since is told from it, and
   * answer the paths it changed.
   */
  public async synced(root: string): Promise<string[]> {
    const journal = await this.journal(root);
    const changed: string[] = [];
    for (const [path, entry] of Object.entries(journal)) {
      entry.synced = await this.read(root, path);
      if (entry.synced !== entry.original) changed.push(path);
    }
    await this.write(root, journal);
    return changed;
  }

  /**
   * Put the originals back. A manifest that is no longer what the sync wrote
   * was edited since, and stays as it is.
   */
  public async restore(root: string): Promise<void> {
    for (const [path, entry] of Object.entries(await this.journal(root))) {
      const content = await this.read(root, path);
      if (content === undefined || !LinkedManifests.REWRITTEN.test(content)) {
        continue;
      }
      if (entry.synced !== undefined && entry.synced !== content) {
        this.log.warn(
          `${path} was edited since cap sync rewrote it, and is left as it is: it still points at this app.`,
        );
        continue;
      }
      await this.fs.writeFile(this.fs.join(root, path), entry.original);
    }
    await this.fs.rm(this.journalPath(root), { force: true });
  }

  protected journalPath(root: string): string {
    return this.fs.join(
      root,
      "node_modules",
      ".alepha",
      "capacitor-manifests.json",
    );
  }

  protected async journal(root: string): Promise<ManifestJournal> {
    const path = this.journalPath(root);
    return (await this.fs.exists(path))
      ? JSON.parse(await this.fs.readTextFile(path))
      : {};
  }

  protected async write(root: string, journal: ManifestJournal): Promise<void> {
    const path = this.journalPath(root);
    if (Object.keys(journal).length === 0) {
      await this.fs.rm(path, { force: true });
      return;
    }
    await this.fs.mkdir(this.fs.join(path, ".."), { recursive: true });
    await this.fs.writeFile(path, `${JSON.stringify(journal, null, 2)}\n`);
  }

  protected async read(
    root: string,
    path: string,
  ): Promise<string | undefined> {
    return await this.fs
      .readTextFile(this.fs.join(root, path))
      .catch(() => undefined);
  }

  protected async dependencies(root: string): Promise<string[]> {
    const path = this.fs.join(root, "package.json");
    if (!(await this.fs.exists(path))) return [];
    const pkg = JSON.parse(await this.fs.readTextFile(path)) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  }

  /**
   * Where a dependency really is, when that is outside `node_modules`: found
   * the way Node finds it, in the nearest `node_modules` up from the app.
   */
  protected async linkedDir(
    root: string,
    name: string,
  ): Promise<string | undefined> {
    let dir = root;
    while (true) {
      const candidate = this.fs.join(dir, "node_modules", name);
      if (await this.fs.exists(this.fs.join(candidate, "package.json"))) {
        const real = await this.realPath(candidate);
        return real && !/[\\/]node_modules[\\/]/.test(real) ? real : undefined;
      }
      const parent = this.fs.join(dir, "..");
      if (parent === dir) return undefined;
      dir = parent;
    }
  }

  /**
   * A path with its links followed. A method so a spec can answer for the
   * links a memory file system has not.
   */
  protected async realPath(path: string): Promise<string | undefined> {
    return await realpath(path).catch(() => undefined);
  }
}

/**
 * By path from the app root: what a manifest held, and what the last sync
 * wrote in its place once that sync is over.
 */
type ManifestJournal = Record<string, { original: string; synced?: string }>;
