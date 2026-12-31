import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { $inject, Alepha, AlephaError } from "alepha";
import { EnvUtils } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import {
  type AppEntry,
  AppEntryProvider,
} from "../providers/AppEntryProvider.ts";
import { SharedTools } from "./SharedTools.ts";
import { ToolchainResolver } from "./ToolchainResolver.ts";
import { ViteUtils } from "./ViteUtils.ts";

/**
 * Core utility service for CLI commands.
 *
 * Provides:
 * - Command execution
 * - Resolution of the bins of the build tools and of the packages embedded in `alepha`
 * - Generated config files under `node_modules/.alepha`
 * - Environment loading and git metadata
 */
export class AlephaCliUtils {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly envUtils = $inject(EnvUtils);
  protected readonly boot = $inject(AppEntryProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly viteUtils = $inject(ViteUtils);
  protected readonly tools = $inject(SharedTools);
  protected readonly toolchain = $inject(ToolchainResolver);
  protected readonly platform: string = process.platform;

  // ===========================================
  // Command Execution
  // ===========================================

  /**
   * Execute a command with inherited stdio.
   */
  public async exec(
    command: string,
    options: {
      root?: string;
      env?: Record<string, string>;
      global?: boolean;
      capture?: boolean;
    } = {},
  ): Promise<void> {
    await this.shell.run(command, {
      root: options.root,
      env: options.env,
      resolve: !options.global,
      capture: options.capture,
    });
  }

  /**
   * Resolve the absolute path to the bin of one of the build tools: vitest,
   * oxlint, oxfmt, tsrs. {@link SharedTools} says which copy, and installs
   * the shared one the first time.
   *
   * Like {@link resolveBin}, the CLI runs the result via `node <path>`.
   */
  public async resolveToolBin(
    tool: string,
    binName?: string,
    root?: string,
  ): Promise<string> {
    const { dir } = await this.tools.locate(tool, root);
    return this.binOf(tool, dir, binName);
  }

  /**
   * The start of a command that lints with the app's toolchain, up to its
   * flags, which are the same for both: oxlint, or `bun lint`, which reads
   * oxlint's config.
   *
   * `--no-script`: without it, Bun runs the app's own `lint` script instead,
   * which every scaffolded app has and which calls `alepha lint`.
   */
  public async linter(root: string): Promise<string> {
    if ((await this.toolchain.resolve(root)) === "bun") {
      return `"${await this.tools.bun(root)}" lint --no-script`;
    }
    const oxlint = await this.resolveToolBin("oxlint", "oxlint", root);
    // The type-aware rules, and `--type-check`.
    await this.useEmbeddedTsrs(root);
    return `node "${oxlint}"`;
  }

  /**
   * The same for the formatter: oxfmt, or `bun fmt`, which reads oxfmt's
   * config as long as its file name says `oxfmt`.
   */
  public async formatter(root: string): Promise<string> {
    if ((await this.toolchain.resolve(root)) === "bun") {
      return `"${await this.tools.bun(root)}" fmt --no-script`;
    }
    return `node "${await this.resolveToolBin("oxfmt", "oxfmt", root)}"`;
  }

  /**
   * Resolve the absolute path to a binary that ships embedded in `alepha`
   * itself (drizzle-kit). The build tools have {@link resolveToolBin}.
   *
   * The CLI runs the result via `node <path>` so the toolchain works under
   * every package manager, including pnpm with a strict node-linker, where
   * a transitive dependency's bin is NOT hoisted into the project's
   * `node_modules/.bin`. Resolution starts from `alepha`'s own location, so
   * the version is whatever `alepha` shipped: the project never pins it.
   *
   * @param pkg - npm package name (e.g. `"typescript"`)
   * @param binName - which `bin` entry to use (e.g. `"tsc"`); defaults to the
   *   package's only/first bin
   */
  public resolveBin(pkg: string, binName?: string): string {
    return this.binOf(pkg, this.resolvePackageDir(pkg), binName);
  }

  protected binOf(pkg: string, pkgDir: string, binName?: string): string {
    // A vendored copy carries `vendor.json`, not `package.json`: see
    // resolveVendoredPackageDir.
    const manifest = existsSync(join(pkgDir, "package.json"))
      ? join(pkgDir, "package.json")
      : join(pkgDir, "vendor.json");
    const meta = JSON.parse(readFileSync(manifest, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const bin = meta.bin;
    if (!bin) {
      throw new AlephaError(`Package '${pkg}' declares no 'bin' entry`);
    }
    const rel =
      typeof bin === "string"
        ? bin
        : (bin[binName ?? pkg] ?? Object.values(bin)[0]);
    if (!rel) {
      throw new AlephaError(`Package '${pkg}' has no bin named '${binName}'`);
    }
    return join(pkgDir, rel);
  }

  /**
   * Resolve the absolute directory of a package that ships embedded in
   * `alepha`'s own `dependencies`, starting the lookup from `alepha`'s own
   * location rather than the project's.
   *
   * Needed on top of {@link resolveBin} because an embedded bin may import a
   * sibling embedded package at runtime: `drizzle-kit` reaches for
   * `drizzle-orm`. When the installer hoists the two to different depths, the
   * bin cannot see its sibling, and the caller has to say where it is.
   *
   * @param pkg - npm package name (e.g. `"drizzle-orm"`)
   */
  public resolvePackageDir(pkg: string): string {
    const vendored = this.resolveVendoredPackageDir(pkg);
    if (vendored) {
      return vendored;
    }

    const require = createRequire(import.meta.url);

    // Locate the package root by scanning the `node_modules` directories
    // Node would search, then reading `package.json` from disk directly.
    // We deliberately avoid `require.resolve("<pkg>/package.json")`: a
    // strict `exports` map (e.g. drizzle-kit) blocks that subpath.
    for (const nm of require.resolve.paths(pkg) ?? []) {
      const candidate = join(nm, pkg);
      if (existsSync(join(candidate, "package.json"))) {
        return candidate;
      }
    }

    throw new AlephaError(
      `Cannot locate package '${pkg}'. Is it installed alongside alepha?`,
    );
  }

  /**
   * The copy of an embedded package that the build vendors into alepha's own
   * `dist/vendor/<pkg>`, when there is one (drizzle-kit, #Q3088). Found by
   * walking up to alepha's `package.json`, which holds from both `src` and
   * the bundled `dist`.
   *
   * Its manifest is `vendor.json`: a `package.json` under `packages/` is a
   * workspace to Yarn, and one named `drizzle-kit` would take over every
   * resolution of the real package.
   */
  protected resolveVendoredPackageDir(pkg: string): string | undefined {
    let dir = dirname(fileURLToPath(import.meta.url));
    while (dirname(dir) !== dir) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest)) {
        if (JSON.parse(readFileSync(manifest, "utf8")).name !== "alepha") {
          return undefined;
        }
        const vendored = join(dir, "dist", "vendor", pkg);
        return existsSync(join(vendored, "vendor.json")) ? vendored : undefined;
      }
      dir = dirname(dir);
    }
    return undefined;
  }

  /**
   * Point oxlint at the `tsrs-lint` it is installed with, the type-aware half
   * that `alepha lint` (with `options.typeAware`) and `alepha typecheck` both
   * run.
   *
   * oxlint looks for it in the project's `node_modules/.bin`, where a shared
   * tool never is. It is a script rather than the native binary, which needs a
   * `--lint` that oxlint does not pass. Windows cannot start a script, so
   * there oxlint gets a `.cmd` that runs it.
   *
   * A value the user already set wins, and without `tsrs` oxlint is left to
   * its own lookup and its own error.
   */
  public async useEmbeddedTsrs(root = process.cwd()): Promise<void> {
    if (process.env.OXLINT_TSGOLINT_PATH) {
      return;
    }
    let path: string;
    try {
      path = await this.resolveToolBin("tsrs", "tsrs-lint", root);
    } catch {
      return;
    }
    if (this.platform === "win32") {
      path = await this.writeConfigFile(
        "tsrs-lint.cmd",
        `@node "${path}" %*\r\n`,
        root,
      );
    }
    process.env.OXLINT_TSGOLINT_PATH = path;
  }

  /**
   * Write a configuration file to node_modules/.alepha directory.
   */
  public async writeConfigFile(
    name: string,
    content: string,
    root = process.cwd(),
  ): Promise<string> {
    const dir = this.fs.join(root, "node_modules", ".alepha");

    await this.fs.mkdir(dir, { recursive: true }).catch(() => null);

    const path = this.fs.join(dir, name);
    await this.fs.writeFile(path, content);

    this.log.debug(`Config file written: ${path}`);

    return path;
  }

  public async loadAlephaFromServerEntryFile(
    opts: {
      mode: "production" | "development";
    } & ({ entry: AppEntry } | { root: string }),
  ): Promise<Alepha> {
    let entry: AppEntry;
    if ("root" in opts) {
      entry = await this.boot.getAppEntry(opts.root);
    } else {
      entry = opts.entry;
    }

    return await this.viteUtils.runAlepha({
      entry,
      mode: opts.mode,
    });
  }

  /**
   * Import a module through the app's graph rather than the CLI's.
   *
   * See {@link ViteUtils.importFromAppGraph}. Only valid after
   * {@link loadAlephaFromServerEntryFile}.
   */
  public importFromAppGraph<T = any>(specifier: string): Promise<T> {
    return this.viteUtils.importFromAppGraph<T>(specifier);
  }

  // ===========================================
  // Environment
  // ===========================================

  /**
   * Load environment variables from a .env file.
   */
  public async loadEnv(
    root: string,
    files: string[] = [".env"],
  ): Promise<void> {
    await this.envUtils.loadEnv(root, files);
  }

  // ===========================================
  // Helpers
  // ===========================================

  public async exists(root: string, path: string): Promise<boolean> {
    return this.fs.exists(this.fs.join(root, path));
  }

  /**
   * Check if a command is installed and available in the system PATH.
   */
  public isInstalledAsync(cmd: string): Promise<boolean> {
    return this.shell.isInstalled(cmd);
  }

  /**
   * Get the current git revision (commit SHA).
   *
   * @returns The short commit SHA or "unknown" if not in a git repo
   */
  public async getGitRevision(): Promise<string> {
    try {
      const result = await this.shell.run("git rev-parse --short HEAD", {
        capture: true,
      });
      return result.trim();
    } catch {
      return "unknown";
    }
  }

  /**
   * Get the user's email from git config.
   *
   * @returns The git user email or undefined if not configured
   */
  public async getGitEmail(): Promise<string | undefined> {
    try {
      const result = await this.shell.run("git config user.email", {
        capture: true,
      });
      const email = result.trim();
      return email || undefined;
    } catch {
      return undefined;
    }
  }
}
