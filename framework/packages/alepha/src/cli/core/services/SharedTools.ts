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

import type { Toolchain } from "../schemas/toolchainSchema.ts";
import { ToolchainResolver } from "./ToolchainResolver.ts";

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
 * One toolchain's tools, as `alepha` ships them.
 */
interface ToolSet {
  /**
   * The `package.json` naming each tool at its exact version.
   */
  manifest: string;
  /**
   * The npm lockfile the install follows.
   */
  lock: string;
  /**
   * The packages of declarations only, by name: each file's content, by its
   * path in the package.
   */
  types: Record<string, Record<string, string>>;
}

/**
 * The build tools `alepha` runs, installed once per machine instead of in every
 * app (#Q6498): Vite, Playwright and the plugins they need, with Vitest, oxlint,
 * oxfmt and tsrs on the `node` toolchain, or Bun on the `bun` one (#Q6714).
 *
 * A tool is looked up in the app, then beside `alepha`, and only then in the
 * shared folder, which is installed the first time a command needs it:
 *
 * ```
 * ~/.cache/alepha/tools/<hash>-<platform>-<arch>/
 * ```
 *
 * The hash covers the exact versions and the npm lockfile `alepha` ships
 * (`assets/tools.json`, `assets/tools-lock.json`, and `tools-bun*.json`), so two
 * apps on the same tools share a folder whatever their versions of `alepha`,
 * and each toolchain has its own.
 *
 * What an app imports itself (`vitest` in a spec, `vite` in a config) has to
 * resolve from the app, so those packages are linked into its `node_modules`.
 * `npm install` removes the links, so every lookup puts them back. On `bun`,
 * `vitest`, `oxlint` and `oxfmt` are links too, to packages that hold their
 * types and no code (`assets/types`, #Q6716): Bun runs the specs, lints and
 * formats, and TypeScript still reads a spec and `alepha.config.ts`.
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

  /**
   * The files under `assets/` of each toolchain, and the packages under
   * `assets/types/` it needs.
   */
  protected static readonly ASSETS: Record<
    Toolchain,
    { manifest: string; lock: string; types: string[] }
  > = {
    node: { manifest: "tools.json", lock: "tools-lock.json", types: [] },
    bun: {
      manifest: "tools-bun.json",
      lock: "tools-bun-lock.json",
      types: ["oxfmt", "oxlint", "vitest"],
    },
  };

  /**
   * What each set is called in a message.
   */
  protected static readonly LABELS: Record<Toolchain, string> = {
    node: "Vite, Vitest, Playwright and oxc",
    bun: "Vite, Playwright and Bun",
  };

  protected readonly log = $logger();
  protected readonly shell = $inject(ShellProvider);
  protected readonly toolchain = $inject(ToolchainResolver);

  /**
   * Where the lookup beside `alepha` starts.
   */
  protected readonly origin: string = fileURLToPath(import.meta.url);

  protected readonly assets = new Map<Toolchain, ToolSet>();
  protected readonly installing = new Map<string, Promise<string>>();
  protected readonly started = new Map<string, Promise<void>>();

  /**
   * Find a tool, installing the shared folder of the app's toolchain when
   * neither the app nor `alepha`'s own install has it.
   */
  public async locate(
    name: string,
    root = process.cwd(),
  ): Promise<ToolLocation> {
    const toolchain = await this.toolchain.resolve(root);
    const own = this.findInstalled(name, root);
    if (own) {
      return own;
    }
    if (!this.versions(toolchain)[name]) {
      throw new AlephaError(
        `${name} is not one of the tools of toolchain "${toolchain}".`,
      );
    }

    const folder = await this.install(root, toolchain);
    this.link(root, folder, toolchain);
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
   * The Bun executable of the `bun` toolchain, once it is known to start.
   *
   * The app's own `bun` package when it is the very version `alepha` pins, else
   * the shared folder's. Never the machine's: another version lints and formats
   * the same commit differently.
   */
  public async bun(root = process.cwd()): Promise<string> {
    const location = await this.locate("bun", root);
    if (!this.isShared(location.dir)) {
      // The app has this very Bun, so nothing was linked for it yet.
      this.link(root, await this.install(root, "bun"), "bun");
    }
    const executable = this.bunExecutable(location);
    let started = this.started.get(executable);
    if (!started) {
      started = this.startBun(executable);
      this.started.set(executable, started);
    }
    await started;
    return executable;
  }

  /**
   * The folder of this machine and this version's tools, installed or not.
   */
  public folder(toolchain: Toolchain = "node"): string {
    const { manifest, lock, types } = this.readAssets(toolchain);
    const hash = createHash("sha256").update(manifest).update(lock);
    if (Object.keys(types).length > 0) {
      hash.update(JSON.stringify(types));
    }
    return join(
      this.directory(),
      `${hash.digest("hex").slice(0, 12)}-${process.platform}-${process.arch}${this.isMusl() ? "-musl" : ""}`,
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
   * else, and the CLI is not written for it. So is a Bun of any other version.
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
   *
   * The folders are asked for a file of the package: `bun` alone is a module of
   * Bun itself, which looks for it nowhere.
   */
  protected lookup(name: string, from: string): string[] {
    return (createRequire(from).resolve.paths(`${name}/package.json`) ?? [])
      .map((it) => join(it, name))
      .filter((it) => existsSync(join(it, "package.json")));
  }

  protected isSupported(name: string, dir: string): boolean {
    const wanted = this.versions("node")[name] ?? this.versions("bun")[name];
    const { version } = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8"),
    );
    const supported =
      !wanted ||
      (name === "bun"
        ? version === wanted
        : String(version).split(".")[0] === wanted.split(".")[0]);
    if (!supported) {
      this.log.debug(`Ignoring ${name} ${version} in ${dir}: not ${wanted}`);
    }
    return supported;
  }

  /**
   * Whether a package sits in a shared folder, this version's or another's.
   */
  public isShared(dir: string): boolean {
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

  protected async install(root: string, toolchain: Toolchain): Promise<string> {
    const folder = this.folder(toolchain);
    if (this.isComplete(folder, toolchain)) {
      return folder;
    }
    let installing = this.installing.get(folder);
    if (!installing) {
      installing = this.installFolder(root, folder, toolchain).finally(() => {
        this.installing.delete(folder);
      });
      this.installing.set(folder, installing);
    }
    return await installing;
  }

  protected isComplete(folder: string, toolchain: Toolchain): boolean {
    return (
      existsSync(join(folder, SharedTools.MARKER)) &&
      this.packages(toolchain).every((name) =>
        existsSync(join(folder, "node_modules", name, "package.json")),
      )
    );
  }

  /**
   * Install into a directory of its own, then rename it into place: a folder
   * under its final name is always whole, and two commands that start on an
   * empty cache both end up with one.
   */
  protected async installFolder(
    root: string,
    folder: string,
    toolchain: Toolchain,
  ): Promise<string> {
    const { manifest, lock, types } = this.readAssets(toolchain);
    const label = SharedTools.LABELS[toolchain];
    const staging = `${folder}.${randomUUID().slice(0, 8)}.tmp`;
    this.log.info(
      `Installing ${label} in ${folder}, once for every app on this machine`,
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

      for (const [name, files] of Object.entries(types)) {
        const dir = join(staging, "node_modules", name);
        mkdirSync(dir, { recursive: true });
        for (const [file, content] of Object.entries(files)) {
          writeFileSync(join(dir, file), content);
        }
      }

      writeFileSync(join(staging, SharedTools.MARKER), manifest);
      this.publish(staging, folder, toolchain);
    } catch (error) {
      throw new AlephaError(
        `Could not install ${label} in ${folder}. They are downloaded once per machine, from the npm registry. ALEPHA_TOOLS_DIR names another directory. ${error instanceof Error ? error.message : String(error)}`,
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

  protected publish(
    staging: string,
    folder: string,
    toolchain: Toolchain,
  ): void {
    // One a person emptied in part: whole folders are never replaced.
    if (existsSync(folder) && !this.isComplete(folder, toolchain)) {
      rmSync(folder, { recursive: true, force: true });
    }
    try {
      renameSync(staging, folder);
    } catch (error) {
      if (!this.isComplete(folder, toolchain)) {
        throw error;
      }
    }
  }

  // ===========================================
  // Bun
  // ===========================================

  /**
   * Bun's executable is a package per platform. The `bun` package holds a
   * placeholder, which its install script replaces: the shared folder is
   * installed with scripts off, and an app's own copy usually with them on.
   */
  protected bunExecutable({ dir, from }: ToolLocation): string {
    const name = this.bunPlatform();
    const file = process.platform === "win32" ? "bun.exe" : "bun";
    const native = this.lookup(name, from)
      .map((it) => join(it, "bin", file))
      .find((it) => existsSync(it));
    return native ?? join(dir, "bin", "bun.exe");
  }

  /**
   * The package holding this machine's Bun, in Bun's names rather than Node's.
   */
  protected bunPlatform(): string {
    const os = process.platform === "win32" ? "windows" : process.platform;
    const cpu = process.arch === "arm64" ? "aarch64" : process.arch;
    return `@oven/bun-${os}-${cpu}${this.isMusl() ? "-musl" : ""}`;
  }

  protected async startBun(executable: string): Promise<void> {
    const wanted = this.versions("bun").bun;
    let problem: string;
    try {
      const { exitCode, stdout, stderr } = await this.shell.capture([
        executable,
        "--version",
      ]);
      if (exitCode === 0 && stdout.trim() === wanted) {
        return;
      }
      problem = stderr.trim() || stdout.trim() || `exit code ${exitCode}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    throw new AlephaError(
      `Bun ${wanted} does not start: ${executable}. On x64 it needs a processor with SSE4.2. toolchain: "node" does not use it. ${problem}`,
    );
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
  protected link(root: string, folder: string, toolchain: Toolchain): void {
    const packages = this.packages(toolchain);
    for (const name of SharedTools.LINKED.filter((it) =>
      packages.includes(it),
    )) {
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

  /**
   * The exact version of each tool of a toolchain, by package name.
   */
  protected versions(toolchain: Toolchain): Record<string, string> {
    return JSON.parse(this.readAssets(toolchain).manifest).dependencies;
  }

  /**
   * Every package a toolchain's folder has to hold: its tools, and the types it
   * adds.
   */
  protected packages(toolchain: Toolchain): string[] {
    return [
      ...Object.keys(this.versions(toolchain)),
      ...Object.keys(this.readAssets(toolchain).types),
    ];
  }

  protected readAssets(toolchain: Toolchain): ToolSet {
    let assets = this.assets.get(toolchain);
    if (!assets) {
      const dir = join(
        dirname(createRequire(this.origin).resolve("alepha/package.json")),
        "assets",
      );
      const { manifest, lock, types } = SharedTools.ASSETS[toolchain];
      assets = {
        manifest: readFileSync(join(dir, manifest), "utf8"),
        lock: readFileSync(join(dir, lock), "utf8"),
        types: Object.fromEntries(
          types.map((name) => [name, this.readTypes(dir, name)]),
        ),
      };
      this.assets.set(toolchain, assets);
    }
    return assets;
  }

  /**
   * A package of declarations, its `package.json` included: that one is built
   * here, as a file of that name under `packages/` is a workspace to Yarn.
   */
  protected readTypes(assets: string, name: string): Record<string, string> {
    const dir = join(assets, "types", name);
    const files = readdirSync(dir).sort();
    const exports: Record<string, { types: string }> = {};
    for (const file of files.filter((it) => it.endsWith(".d.ts"))) {
      const entry = file.slice(0, -".d.ts".length);
      exports[entry === "index" ? "." : `./${entry}`] = { types: `./${file}` };
    }
    return {
      "package.json": JSON.stringify({
        name,
        version: "0.0.0",
        description: `The types of ${name}, for toolchain "bun" of Alepha`,
        types: "./index.d.ts",
        exports,
      }),
      ...Object.fromEntries(
        files.map((file) => [file, readFileSync(join(dir, file), "utf8")]),
      ),
    };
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
