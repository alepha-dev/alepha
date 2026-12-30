import { basename } from "node:path";

import { $inject, Alepha } from "alepha";
import type { RunnerMethod } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { alephaPackageJson, version } from "../alephaPackageJson.ts";

/**
 * Context information about a workspace root.
 * Used when initializing a package inside a monorepo.
 */
export interface WorkspaceContext {
  /**
   * Whether we're inside a workspace package.
   */
  isPackage: boolean;
  /**
   * The workspace root directory (e.g., ../.. from packages/my-pkg).
   */
  workspaceRoot: string | null;
  /**
   * Package manager detected at workspace root.
   */
  packageManager: "yarn" | "pnpm" | "npm" | "bun" | null;
  /**
   * Config files present at workspace root.
   */
  config: {
    tsconfigJson: boolean;
  };
}

/**
 * Utility service for package manager operations.
 *
 * Handles detection, installation, and cleanup for:
 * - Yarn
 * - npm
 * - pnpm
 * - Bun
 */
export class PackageManagerUtils {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly alepha = $inject(Alepha);

  /**
   * Detect the package manager used in the project.
   *
   * Resolution order, strongest evidence first:
   *
   * 1. An explicit `--pm` flag
   * 2. A lockfile in the target directory
   * 3. The workspace root's package manager, in a monorepo
   * 4. How the CLI was invoked (`npm_config_user_agent`)
   * 5. The runtime, when running under Bun
   * 6. npm
   *
   * Step 4 is what makes `bunx alepha init` scaffold a Bun project and
   * `pnpm dlx alepha init` a pnpm one. It sits below the lockfile and
   * workspace checks on purpose: an existing project already decided, and
   * reaching for `npx` inside a Yarn repo should not switch it to npm.
   */
  public async getPackageManager(
    root: string,
    pm?: "yarn" | "pnpm" | "npm" | "bun",
  ): Promise<"yarn" | "pnpm" | "npm" | "bun"> {
    if (pm) return pm;

    // Check current directory first
    // `bun.lockb` is the binary lockfile older Bun versions wrote.
    if (
      (await this.fs.exists(this.fs.join(root, "bun.lock"))) ||
      (await this.fs.exists(this.fs.join(root, "bun.lockb")))
    ) {
      return "bun";
    }
    if (await this.fs.exists(this.fs.join(root, "yarn.lock"))) return "yarn";
    if (await this.fs.exists(this.fs.join(root, "pnpm-lock.yaml")))
      return "pnpm";
    if (await this.fs.exists(this.fs.join(root, "package-lock.json")))
      return "npm";

    // Check workspace root (for monorepo packages like apps/blog)
    const workspace = await this.getWorkspaceContext(root);
    if (workspace.packageManager) {
      return workspace.packageManager;
    }

    const invoker = this.detectFromUserAgent();
    if (invoker) {
      return invoker;
    }

    if (this.alepha.isBun()) return "bun";

    return "npm";
  }

  /**
   * Read the package manager that spawned this process.
   *
   * Every major package manager sets `npm_config_user_agent` when it runs a
   * binary, so this survives `npx` / `bunx` / `pnpm dlx` / `yarn dlx` alike.
   */
  protected detectFromUserAgent(): "yarn" | "pnpm" | "npm" | "bun" | null {
    return this.parseUserAgent(process.env.npm_config_user_agent);
  }

  /**
   * Parse a `npm_config_user_agent` string.
   *
   * The value looks like `pnpm/9.12.0 npm/? node/v22.11.0 darwin arm64`,
   * so the leading token before the first slash names the manager.
   */
  protected parseUserAgent(
    agent: string | undefined,
  ): "yarn" | "pnpm" | "npm" | "bun" | null {
    const name = agent?.trim().split("/")[0];
    switch (name) {
      case "yarn":
      case "pnpm":
      case "npm":
      case "bun":
        return name;
      default:
        return null;
    }
  }

  /**
   * Detect workspace context when inside a monorepo package.
   *
   * Checks if we're inside a workspace package by walking up to 3 levels
   * for workspace indicators like lockfiles and config files.
   * This covers both standard layouts (packages/my-pkg) and deeper nesting
   * (packages/scope/my-pkg).
   *
   * @param root - The current package directory
   * @returns Workspace context with root path, PM, and config presence
   */
  public async getWorkspaceContext(root: string): Promise<WorkspaceContext> {
    const noContext: WorkspaceContext = {
      isPackage: false,
      workspaceRoot: null,
      packageManager: null,
      config: { tsconfigJson: false },
    };

    // Walk up 1 to 3 levels: `monorepo/pkg` (depth 1) was never checked, so a
    // package directly under the workspace root reported no context at all.
    for (let depth = 1; depth <= 3; depth++) {
      const segments = Array.from({ length: depth }, () => "..");
      const candidate = this.fs.join(root, ...segments);

      // Don't check above filesystem root
      if (candidate === root) break;

      const result = await this.checkWorkspaceRoot(candidate);
      // A lockfile + package.json above us is not enough: an unrelated parent
      // repo would claim `alepha init` and skip git init / AGENTS.md / PM
      // setup, then install into the wrong root. Only trust the candidate if
      // it actually declares this directory as one of its workspaces.
      if (result && (await this.declaresWorkspace(candidate, root))) {
        return result;
      }
    }

    return noContext;
  }

  /**
   * Does `candidate`'s package.json declare `target` among its workspaces?
   *
   * Compares resolved paths against the (possibly globbed) `workspaces`
   * patterns. Unreadable or workspace-less package.json answers false: the
   * safe direction, since the consequence of a false positive is scaffolding
   * into someone else's repository.
   */
  protected async declaresWorkspace(
    candidate: string,
    target: string,
  ): Promise<boolean> {
    const patterns = await this.workspacePatterns(candidate);
    if (patterns.length === 0) {
      return false;
    }

    // The candidate is always an ancestor of the target (we walked up to it),
    // so a prefix strip is enough and avoids needing path.relative here.
    const normalise = (value: string) => value.replace(/\\/g, "/");
    const from = normalise(candidate).replace(/\/+$/, "");
    const to = normalise(target);
    if (!to.startsWith(`${from}/`)) {
      return false;
    }

    return this.isWorkspace(to.slice(from.length + 1), patterns);
  }

  /**
   * The folders `root` declares as its workspaces and that hold a
   * `package.json`, relative to it and sorted. Empty with no `workspaces`.
   */
  public async listWorkspaces(root: string): Promise<string[]> {
    const patterns = await this.workspacePatterns(root);
    const found: string[] = [];

    const walk = async (relative: string): Promise<void> => {
      const entries = await this.fs
        .ls(this.fs.join(root, relative))
        .catch(() => [] as string[]);
      for (const entry of entries.sort()) {
        const child = relative ? `${relative}/${entry}` : entry;
        if (
          entry === "node_modules" ||
          !patterns.some((it) => this.leadsToWorkspace(child, it))
        ) {
          continue;
        }
        const path = this.fs.join(root, child);
        // A dangling link has no stat.
        const stat = await this.fs.stat(path).catch(() => undefined);
        if (!stat?.isDirectory) {
          continue;
        }
        if (
          this.isWorkspace(child, patterns) &&
          (await this.fs.exists(this.fs.join(path, "package.json")))
        ) {
          found.push(child);
        }
        await walk(child);
      }
    };

    if (patterns.length > 0) {
      await walk("");
    }
    return found;
  }

  /**
   * The `workspaces` patterns of a `package.json`, `./` stripped: npm and
   * yarn accept `./apps/*` for `apps/*`. None when it is unreadable.
   */
  protected async workspacePatterns(dir: string): Promise<string[]> {
    try {
      const raw = await this.fs.readTextFile(this.fs.join(dir, "package.json"));
      const { workspaces } = JSON.parse(raw) as {
        workspaces?: string[] | { packages?: string[] };
      };
      const patterns = Array.isArray(workspaces)
        ? workspaces
        : (workspaces?.packages ?? []);
      return patterns.map((it) => it.replace(/^(!?)\.\//, "$1"));
    } catch {
      return [];
    }
  }

  /**
   * Whether a folder is one of the workspaces: a pattern takes it and no
   * `!pattern` leaves it out.
   */
  protected isWorkspace(relative: string, patterns: string[]): boolean {
    const matches = (pattern: string) => this.globRegex(pattern).test(relative);
    return (
      patterns.some((it) => !it.startsWith("!") && matches(it)) &&
      !patterns.some((it) => it.startsWith("!") && matches(it.slice(1)))
    );
  }

  /**
   * Whether a folder is a workspace of this pattern, or may hold one, so a
   * walk never lists the rest of the repository.
   */
  protected leadsToWorkspace(relative: string, pattern: string): boolean {
    const wanted = pattern.replace(/\/+$/, "").split("/");
    for (const [index, segment] of relative.split("/").entries()) {
      if (wanted[index] === "**") {
        return true;
      }
      if (
        wanted[index] === undefined ||
        !this.globRegex(wanted[index]).test(segment)
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * `packages/*` -> `^packages/[^/]*$`, `packages/**` -> `^packages/.*$`, and
   * the `**` of `packages/**\/*` may stand for no folder at all.
   */
  protected globRegex(pattern: string): RegExp {
    const tokens: Record<string, string> = {
      "**/": "(?:.*/)?",
      "**": ".*",
      "*": "[^/]*",
    };
    // One pass, so `**` is matched before `*` without needing a sentinel.
    const source = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\/|\*\*|\*/g, (token) => tokens[token]);
    return new RegExp(`^${source}/?$`);
  }

  protected async checkWorkspaceRoot(
    candidate: string,
  ): Promise<WorkspaceContext | null> {
    const [hasYarnLock, hasPnpmLock, hasNpmLock, hasBunTextLock, hasBunLockb] =
      await Promise.all([
        this.fs.exists(this.fs.join(candidate, "yarn.lock")),
        this.fs.exists(this.fs.join(candidate, "pnpm-lock.yaml")),
        this.fs.exists(this.fs.join(candidate, "package-lock.json")),
        this.fs.exists(this.fs.join(candidate, "bun.lock")),
        // The binary lockfile older Bun versions wrote.
        this.fs.exists(this.fs.join(candidate, "bun.lockb")),
      ]);
    const hasBunLock = hasBunTextLock || hasBunLockb;

    const hasLockfile = hasYarnLock || hasPnpmLock || hasNpmLock || hasBunLock;
    if (!hasLockfile) return null;

    const [hasTsConfig, hasPackageJson] = await Promise.all([
      this.fs.exists(this.fs.join(candidate, "tsconfig.json")),
      this.fs.exists(this.fs.join(candidate, "package.json")),
    ]);

    if (!hasPackageJson) return null;

    let packageManager: "yarn" | "pnpm" | "npm" | "bun" | null = null;
    if (hasYarnLock) packageManager = "yarn";
    else if (hasPnpmLock) packageManager = "pnpm";
    else if (hasBunLock) packageManager = "bun";
    else if (hasNpmLock) packageManager = "npm";

    return {
      isPackage: true,
      workspaceRoot: candidate,
      packageManager,
      config: {
        tsconfigJson: hasTsConfig,
      },
    };
  }

  /**
   * Get the install command for a package.
   */
  public async getInstallCommand(
    root: string,
    packageName: string,
    dev = true,
  ): Promise<string> {
    const pm = await this.getPackageManager(root);
    let cmd: string;

    switch (pm) {
      case "yarn":
        cmd = `yarn add ${dev ? "-D" : ""} ${packageName}`;
        break;
      case "pnpm":
        cmd = `pnpm add ${dev ? "-D" : ""} ${packageName}`;
        break;
      case "bun":
        cmd = `bun add ${dev ? "-d" : ""} ${packageName}`;
        break;
      default:
        cmd = `npm install ${dev ? "--save-dev" : ""} ${packageName}`;
    }

    return cmd.replace(/\s+/g, " ").trim();
  }

  /**
   * Check if a dependency is installed in the project.
   */
  public async hasDependency(
    root: string,
    packageName: string,
  ): Promise<boolean> {
    try {
      const pkg = await this.readPackageJson(root);
      return !!(
        pkg.dependencies?.[packageName] || pkg.devDependencies?.[packageName]
      );
    } catch {
      return false;
    }
  }

  /**
   * Check if Expo is present in the project.
   */
  public async hasExpo(root: string): Promise<boolean> {
    return this.hasDependency(root, "expo");
  }

  /**
   * Check if React is present in the project.
   */
  public async hasReact(root: string): Promise<boolean> {
    return this.hasDependency(root, "react");
  }

  /**
   * Install a dependency if it's missing from the project.
   * Optionally checks workspace root for the dependency in monorepo setups.
   */
  public async ensureDependency(
    root: string,
    packageName: string,
    options: {
      dev?: boolean;
      /**
       * Also check workspace root for the dependency (for monorepo setups).
       */
      checkWorkspace?: boolean;
      run?: RunnerMethod;
      exec?: (
        cmd: string,
        opts?: {
          global?: boolean;
          root?: string;
          env?: Record<string, string>;
        },
      ) => Promise<void>;
    } = {},
  ): Promise<void> {
    const { dev = true, checkWorkspace = false } = options;

    // Check current package
    if (await this.hasDependency(root, packageName)) {
      this.log.debug(`Dependency '${packageName}' is already installed`);
      return;
    }

    // Check workspace root (for monorepo setups)
    if (checkWorkspace) {
      const workspace = await this.getWorkspaceContext(root);
      if (workspace.workspaceRoot) {
        if (await this.hasDependency(workspace.workspaceRoot, packageName)) {
          this.log.debug(
            `Dependency '${packageName}' is already installed in workspace root`,
          );
          return;
        }
      }
    }

    const cmd = await this.getInstallCommand(root, packageName, dev);

    if (options.run) {
      await options.run(cmd, { alias: `add ${packageName}`, root });
    } else if (options.exec) {
      this.log.debug(`Installing ${packageName}`);
      // `alepha deploy` sets `NODE_ENV=production` before it installs
      // wrangler, and the child inherits it. Under it npm and pnpm omit dev
      // dependencies: the package lands in package.json but not in
      // node_modules, and every installed devDependency is removed (#Q2610).
      await options.exec(cmd, {
        global: true,
        root,
        env: { NODE_ENV: "development" },
      });
    }
  }

  // ===========================================
  // Package Manager Setup & Cleanup
  // ===========================================

  public async ensureYarn(root: string): Promise<void> {
    const yarnrcPath = this.fs.join(root, ".yarnrc.yml");
    if (!(await this.fs.exists(yarnrcPath))) {
      await this.fs.writeFile(yarnrcPath, "nodeLinker: node-modules");
    }
    await this.removeAllPmFilesExcept(root, "yarn");
  }

  public async ensureBun(root: string): Promise<void> {
    await this.removeAllPmFilesExcept(root, "bun");
  }

  public async ensurePnpm(root: string): Promise<void> {
    await this.ensurePnpmHoisting(root);
    await this.removeAllPmFilesExcept(root, "pnpm");
  }

  /**
   * Opt a pnpm project into a hoisted `node_modules`.
   *
   * `alepha` carries the toolchain (vite, vitest, typescript, oxlint/oxfmt,
   * drizzle-kit) in its own `dependencies`, and the scaffold's generated
   * files import part of it directly: `vite.config.ts` imports
   * `vitest/config`, and the dummy spec imports `vitest`. npm, bun and yarn
   * all hoist those transitives into the project's top-level `node_modules`,
   * so the imports resolve. pnpm's isolated linker does not, and the result
   * is a project that installs cleanly, prints "Project ready!", and then
   * fails `dev`, `build`, `test` and `typecheck` alike on
   * `Cannot find module 'vitest'`.
   *
   * {@link AlephaCliUtils.resolveBin} already covers the other half of the
   * same problem (a transitive's *bin* is not linked into `.bin` either)
   * which is why `lint` was the one script that survived. Nothing can fix
   * module resolution from the project's own source except the layout.
   *
   * Mirrors {@link ensureYarn} writing `nodeLinker: node-modules`: one
   * layout across all four managers, so there is one bug surface instead of
   * four. An `.npmrc` that already sets `node-linker` is left alone: that
   * is a deliberate choice by whoever wrote it.
   */
  protected async ensurePnpmHoisting(root: string): Promise<void> {
    const npmrcPath = this.fs.join(root, ".npmrc");
    const current = (await this.fs.exists(npmrcPath))
      ? await this.fs.readTextFile(npmrcPath)
      : "";

    if (/^\s*node-linker\s*=/m.test(current)) {
      return;
    }

    const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
    await this.fs.writeFile(
      npmrcPath,
      `${current}${prefix}node-linker=hoisted\n`,
    );
  }

  public async ensureNpm(root: string): Promise<void> {
    await this.removeAllPmFilesExcept(root, "npm");
  }

  public async removeAllPmFilesExcept(
    root: string,
    except: string,
  ): Promise<void> {
    if (except !== "yarn") await this.removeYarn(root);
    if (except !== "pnpm") await this.removePnpm(root);
    if (except !== "npm") await this.removeNpm(root);
    if (except !== "bun") await this.removeBun(root);
  }

  public async removeYarn(root: string): Promise<void> {
    await this.removeFiles(root, [".yarn", ".yarnrc.yml", "yarn.lock"]);
    await this.removePackageManagerField(root, "yarn");
  }

  public async removePnpm(root: string): Promise<void> {
    await this.removeFiles(root, ["pnpm-lock.yaml", "pnpm-workspace.yaml"]);
    await this.removePackageManagerField(root, "pnpm");
  }

  public async removeNpm(root: string): Promise<void> {
    await this.removeFiles(root, ["package-lock.json"]);
    await this.removePackageManagerField(root, "npm");
  }

  public async removeBun(root: string): Promise<void> {
    await this.removeFiles(root, ["bun.lockb", "bun.lock"]);
    await this.removePackageManagerField(root, "bun");
  }

  /**
   * Drop `packageManager` from package.json when it pins `pm`, the manager
   * being removed. A field naming the manager that stays is left alone.
   */
  protected async removePackageManagerField(
    root: string,
    pm: "yarn" | "pnpm" | "npm" | "bun",
  ): Promise<void> {
    await this.editPackageJson(root, (pkg) => {
      if (String(pkg.packageManager).startsWith(`${pm}@`)) {
        pkg.packageManager = undefined;
      }
      return pkg;
    });
  }

  // ===========================================
  // Package.json utilities
  // ===========================================

  public async readPackageJson(root: string): Promise<Record<string, any>> {
    const content = await this.fs
      .createFile({ path: this.fs.join(root, "package.json") })
      .text();
    return JSON.parse(content);
  }

  /**
   * Write `package.json`, newline-terminated.
   *
   * `JSON.stringify` does not end with one, and every other tool that touches
   * this file does: npm, yarn and oxfmt all rewrite it with a trailing
   * newline. Without it, the scaffolder emitted the one file in a new project
   * that its own `alepha lint` immediately had to fix.
   */
  public async writePackageJson(
    root: string,
    content: Record<string, any>,
  ): Promise<void> {
    await this.fs.writeFile(
      this.fs.join(root, "package.json"),
      `${JSON.stringify(content, null, 2)}\n`,
    );
  }

  public async editPackageJson(
    root: string,
    editFn: (pkg: Record<string, any>) => Record<string, any>,
  ): Promise<void> {
    try {
      const pkg = await this.readPackageJson(root);
      const updated = editFn(pkg);
      await this.writePackageJson(root, updated);
    } catch {
      // package.json doesn't exist, skip
    }
  }

  public async ensurePackageJson(
    root: string,
    modes: DependencyModes,
  ): Promise<Record<string, any>> {
    const packageJsonPath = this.fs.join(root, "package.json");

    if (!(await this.fs.exists(packageJsonPath))) {
      const dirName = basename(root) || "app";
      const content = {
        name: dirName,
        private: true,
        ...this.generatePackageJsonContent(modes),
      };
      await this.writePackageJson(root, content);
      return content;
    }

    const packageJson = await this.readPackageJson(root);
    const newContent = this.generatePackageJsonContent(modes);

    packageJson.type = "module";
    packageJson.dependencies ??= {};
    packageJson.devDependencies ??= {};
    packageJson.scripts ??= {};

    Object.assign(packageJson.dependencies, newContent.dependencies);
    Object.assign(packageJson.devDependencies, newContent.devDependencies);
    Object.assign(packageJson.scripts, newContent.scripts);

    await this.writePackageJson(root, packageJson);
    return packageJson;
  }

  public generatePackageJsonContent(modes: DependencyModes): {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    scripts: Record<string, string>;
    type: "module";
  } {
    const alephaDeps = alephaPackageJson.devDependencies;

    const dependencies: Record<string, string> = {
      alepha: `^${version}`,
    };

    // The build tools (vite, vitest, oxlint, oxfmt, tsrs) are NOT pinned here:
    // `alepha` names their versions and installs them once per machine, so
    // upgrading `alepha` moves them all at once. See `SharedTools`.
    //
    // ⚠️ Nor is a package with one of them as a peer dependency, such as
    // `@tailwindcss/vite`: npm installs the peer, so the app would have its
    // own Vite again.
    const devDependencies: Record<string, string> = {};

    const scripts: Record<string, string> = {
      dev: "alepha dev",
      build: "alepha build",
      test: "alepha test",
      lint: "alepha lint",
      typecheck: "alepha typecheck",
      verify: "alepha verify",
    };

    if (modes.tailwind) {
      devDependencies.tailwindcss = alephaDeps.tailwindcss;
    }

    if (modes.react) {
      dependencies.react = alephaDeps.react;
      dependencies["react-dom"] = alephaDeps["react-dom"];
      devDependencies["@types/react"] = alephaDeps["@types/react"];
    }

    // One line, because `@alepha/ui` carries its own runtime deps
    // (`lucide-react`, `@base-ui/react`, `recharts`, …) rather than listing
    // them as peers. Versioned in lockstep with `alepha` itself, hence the
    // same `version` rather than a devDeps lookup: its `alepha` peer range is
    // exact, so the two only ever resolve together.
    if (modes.ui) {
      dependencies["@alepha/ui"] = `^${version}`;
    }

    // Released with `alepha` under the same version (one release for the
    // framework, Lore and Bay), so the same range.
    if (modes.lore) {
      dependencies["@alepha/lore"] = `^${version}`;
    }

    return {
      type: "module",
      dependencies,
      devDependencies,
      scripts,
    };
  }

  // ===========================================
  // Helper methods
  // ===========================================

  protected async removeFiles(root: string, files: string[]): Promise<void> {
    await Promise.all(
      files.map((file) =>
        this.fs.rm(this.fs.join(root, file), { force: true, recursive: true }),
      ),
    );
  }
}

export interface DependencyModes {
  react?: boolean;
  expo?: boolean;
  tailwind?: boolean;
  /**
   * Whether the project is a workspace package inside a monorepo.
   */
  isPackage?: boolean;
  /**
   * Whether to depend on `@alepha/ui`. Set by the `saas` preset, which mounts
   * its auth, account and admin routers.
   */
  ui?: boolean;
  /**
   * Whether to depend on `@alepha/lore`. Set by `--infra lore`, whose config
   * imports its `lore()` adapter and whose entry mounts its sigil.
   */
  lore?: boolean;
}
