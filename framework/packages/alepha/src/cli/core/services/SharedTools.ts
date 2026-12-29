import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

/**
 * Where a build tool was found.
 */
export interface ToolLocation {
  /**
   * The package's directory.
   */
  dir: string;
  /**
   * A file to give `createRequire`, from which the package resolves.
   */
  from: string;
}

/**
 * The build tools `alepha` runs (Vite, Vitest, Playwright, oxlint, oxfmt, tsrs
 * and the plugins they need), installed once per machine instead of in every app
 * (#Q6498).
 *
 * A tool is looked up in the app, then beside `alepha`, and only then in the
 * shared folder, which is installed the first time a command needs it:
 *
 * ```
 * ~/.cache/alepha/tools/<hash>-<platform>-<arch>/
 * ```
 *
 * The hash covers the exact versions and the npm lockfile `alepha` ships
 * (`assets/tools.json`, `assets/tools-lock.json`), so two apps on the same
 * tools share a folder whatever their versions of `alepha`.
 *
 * What an app imports itself (`vitest` in a spec, `vite` in a config) has to
 * resolve from the app, so those packages are linked into its `node_modules`.
 * `npm install` removes the links, so every lookup puts them back.
 *
 * ⚠️ Reads and writes the real disk through `node:fs`, never through
 * `FileSystemProvider`: it finds packages the runtime then loads, and that
 * provider has neither links nor an atomic rename.
 */
export class SharedTools {
  /**
   * The file that says a folder is a shared one, so that a link to it is told
   * from a package the app installed.
   */
  protected static readonly MARKER = "alepha-tools.json";

  /**
   * The packages an app imports, or whose types its config names.
   */
  protected static readonly LINKED = [
    "@playwright/test",
    "vite",
    "vitest",
    "oxlint",
    "oxfmt",
  ];

  protected readonly log = $logger();
  protected readonly shell = $inject(ShellProvider);

  /**
   * Where the lookup beside `alepha` starts.
   */
  protected readonly origin: string = fileURLToPath(import.meta.url);

  protected assets?: { manifest: string; lock: string };
  protected installing?: Promise<string>;

  /**
   * Find a tool, installing the shared folder when neither the app nor
   * `alepha`'s own install has it.
   */
  public async locate(
    name: string,
    root = process.cwd(),
  ): Promise<ToolLocation> {
    const own = this.findInstalled(name, root);
    if (own) {
      return own;
    }

    const folder = await this.install(root);
    this.link(root, folder);
    return {
      dir: join(folder, "node_modules", name),
      from: join(folder, "package.json"),
    };
  }

  /**
   * Load a tool's main entry.
   */
  public async load<T = any>(name: string, root?: string): Promise<T> {
    const { from } = await this.locate(name, root);
    return createRequire(from)(name);
  }

  /**
   * The folder of this machine and this version's tools, installed or not.
   */
  public folder(): string {
    const { manifest, lock } = this.readAssets();
    const hash = createHash("sha256")
      .update(manifest)
      .update(lock)
      .digest("hex")
      .slice(0, 12);
    return join(
      this.directory(),
      `${hash}-${process.platform}-${process.arch}${this.isMusl() ? "-musl" : ""}`,
    );
  }

  /**
   * The directory holding one folder per set of tools.
   */
  protected directory(): string {
    if (process.env.ALEPHA_TOOLS_DIR) {
      return process.env.ALEPHA_TOOLS_DIR;
    }
    const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
    return join(cache, "alepha", "tools");
  }

  // ===========================================
  // Lookup
  // ===========================================

  /**
   * The app's own copy, or the one beside `alepha`.
   *
   * A copy of another major is left to the app: it installed it for something
   * else, and the CLI is not written for it.
   */
  protected findInstalled(
    name: string,
    root: string,
  ): ToolLocation | undefined {
    for (const from of [join(root, "package.json"), this.origin]) {
      const dir = this.lookup(name, from).find((it) => !this.isShared(it));
      if (dir && this.isSupported(name, dir)) {
        return { dir, from: join(dir, "package.json") };
      }
    }
    return undefined;
  }

  /**
   * Every copy of a package that Node would consider from `from`, nearest
   * first.
   */
  protected lookup(name: string, from: string): string[] {
    return (createRequire(from).resolve.paths(name) ?? [])
      .map((it) => join(it, name))
      .filter((it) => existsSync(join(it, "package.json")));
  }

  protected isSupported(name: string, dir: string): boolean {
    const wanted = JSON.parse(this.readAssets().manifest).dependencies[name];
    const { version } = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8"),
    );
    const supported =
      !wanted || String(version).split(".")[0] === wanted.split(".")[0];
    if (!supported) {
      this.log.debug(`Ignoring ${name} ${version} in ${dir}: not ${wanted}`);
    }
    return supported;
  }

  /**
   * Whether a package sits in a shared folder, this version's or another's.
   */
  protected isShared(dir: string): boolean {
    const parts = realpathSync(dir).split(`${sep}node_modules${sep}`);
    return parts.some(
      (_, index) =>
        index > 0 &&
        existsSync(
          join(
            parts.slice(0, index).join(`${sep}node_modules${sep}`),
            SharedTools.MARKER,
          ),
        ),
    );
  }

  // ===========================================
  // Install
  // ===========================================

  protected async install(root: string): Promise<string> {
    const folder = this.folder();
    if (this.isComplete(folder)) {
      return folder;
    }
    this.installing ??= this.installFolder(root, folder).finally(() => {
      this.installing = undefined;
    });
    return await this.installing;
  }

  protected isComplete(folder: string): boolean {
    const { dependencies } = JSON.parse(this.readAssets().manifest);
    return (
      existsSync(join(folder, SharedTools.MARKER)) &&
      Object.keys(dependencies).every((name) =>
        existsSync(join(folder, "node_modules", name, "package.json")),
      )
    );
  }

  /**
   * Install into a directory of its own, then rename it into place: a folder
   * under its final name is always whole, and two commands that start on an
   * empty cache both end up with one.
   */
  protected async installFolder(root: string, folder: string): Promise<string> {
    const { manifest, lock } = this.readAssets();
    const staging = `${folder}.${randomUUID().slice(0, 8)}.tmp`;
    this.log.info(
      `Installing Vite, Vitest, Playwright and oxc in ${folder}, once for every app on this machine`,
    );

    try {
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, "package.json"), manifest);
      writeFileSync(join(staging, "package-lock.json"), lock);

      // The app's registry and its credentials, for as long as the install.
      const npmrc = join(root, ".npmrc");
      const stagedNpmrc = join(staging, ".npmrc");
      if (existsSync(npmrc)) {
        copyFileSync(npmrc, stagedNpmrc);
      }
      await this.shell.run(await this.installCommand(), {
        root: staging,
        capture: true,
      });
      rmSync(stagedNpmrc, { force: true });

      writeFileSync(join(staging, SharedTools.MARKER), manifest);
      this.publish(staging, folder);
    } catch (error) {
      throw new AlephaError(
        `Could not install Vite, Vitest, Playwright and oxc in ${folder}. They are downloaded once per machine, from the npm registry. ALEPHA_TOOLS_DIR names another directory. ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }

    return folder;
  }

  /**
   * npm, which comes with Node, else Bun, which reads the same lockfile.
   *
   * The flags undo what an app's `.npmrc` or a production environment may
   * set: the native binaries are optional dependencies.
   */
  protected async installCommand(): Promise<string> {
    if (await this.shell.isInstalled("npm")) {
      return "npm ci --ignore-scripts --include=optional --package-lock=true --no-audit --no-fund";
    }
    if (await this.shell.isInstalled("bun")) {
      return "bun install --ignore-scripts";
    }
    throw new AlephaError("Neither npm nor bun is installed.");
  }

  protected publish(staging: string, folder: string): void {
    // One a person emptied in part: whole folders are never replaced.
    if (existsSync(folder) && !this.isComplete(folder)) {
      rmSync(folder, { recursive: true, force: true });
    }
    try {
      renameSync(staging, folder);
    } catch (error) {
      if (!this.isComplete(folder)) {
        throw error;
      }
    }
  }

  // ===========================================
  // Links
  // ===========================================

  /**
   * Make the packages an app imports resolve from it, unless it has its own.
   *
   * A failure is not one of the command: it runs the tools from their folder,
   * and only an app that imports one of them needs the link.
   */
  protected link(root: string, folder: string): void {
    for (const name of SharedTools.LINKED) {
      const target = join(folder, "node_modules", name);
      const path = join(root, "node_modules", name);
      try {
        const [nearest] = this.lookup(name, join(root, "package.json"));
        if (
          nearest &&
          (!this.isShared(nearest) ||
            realpathSync(nearest) === realpathSync(target))
        ) {
          continue;
        }
        const existing = lstatSync(path, { throwIfNoEntry: false });
        if (existing && !existing.isSymbolicLink()) {
          continue;
        }
        if (existing) {
          unlinkSync(path);
        }
        mkdirSync(dirname(path), { recursive: true });
        // A junction, on Windows: a directory link needs a privilege there.
        symlinkSync(target, path, "junction");
      } catch (error) {
        // Another command may have put the same link there first.
        if (!existsSync(path)) {
          this.log.warn(`Could not link ${name} into ${root}`, error);
        }
      }
    }
  }

  // ===========================================
  // Helpers
  // ===========================================

  protected readAssets(): { manifest: string; lock: string } {
    if (!this.assets) {
      const dir = join(
        dirname(createRequire(this.origin).resolve("alepha/package.json")),
        "assets",
      );
      this.assets = {
        manifest: readFileSync(join(dir, "tools.json"), "utf8"),
        lock: readFileSync(join(dir, "tools-lock.json"), "utf8"),
      };
    }
    return this.assets;
  }

  /**
   * Whether this Linux runs on musl (Alpine), whose native binaries differ: a
   * folder shared by two containers must not mix them.
   */
  protected isMusl(): boolean {
    if (process.platform !== "linux") {
      return false;
    }
    try {
      return readdirSync("/lib").some((it) => it.startsWith("ld-musl-"));
    } catch {
      return false;
    }
  }
}
