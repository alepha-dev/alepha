import { tmpdir } from "node:os";

import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

/**
 * Options for syncing vendored packages from a remote repository.
 */
export interface VendorSyncOptions {
  root: string;
  remote: string;
  branch: string;
  /**
   * What the project follows: `"latest"` (the last commit of `branch`),
   * `"release"` (the highest `x.y.z` git tag, never going backwards) or one
   * version such as `"1.9.0"`.
   *
   * @default "latest"
   */
  tag?: string;
  dir: string;
  packages: string[];
  force?: boolean;
  /**
   * Whether synced packages get built and their manifests pointed at `dist`
   * (see {@link VendorService.build}). When `false` the local manifests stay
   * as the remote committed them, so the baseline is compared untransformed.
   *
   * @default true
   */
  build?: boolean;
}

/**
 * Result of a vendor sync operation.
 */
export interface VendorSyncResult {
  synced: string[];
  errors: string[];
  aborted?: VendorDiffResult;
  /**
   * The release synced, when `tag` asked for one and the sync reached it.
   */
  release?: string;
  /**
   * Set when `tag` is `"release"` and the newest release does not contain
   * the current commit: the packages were synced from `commit`, where the
   * project already was.
   */
  stayed?: VendorStayed;
}

/**
 * A sync that did not move, because moving would have gone backwards.
 */
export interface VendorStayed {
  /**
   * The commit the project stays at.
   */
  commit: string;
  /**
   * The newest release, which does not contain it.
   */
  release: string;
}

/**
 * A stable release of the remote: an `x.y.z` git tag and its commit.
 */
export interface VendorRelease {
  version: string;
  commit: string;
}

/**
 * The commit a `tag` of `"release"` or `"x.y.z"` syncs to.
 */
export interface VendorTarget {
  commit: string;
  /**
   * The release aimed at. Absent when the sync stays at the current commit.
   */
  release?: string;
  stayed?: VendorStayed;
}

/**
 * Options for building vendored packages in place, after the consumer has
 * installed them.
 */
export interface VendorBuildOptions {
  root: string;
  dir: string;
  packages: string[];
  /**
   * The consumer's package manager, e.g. `yarn`. The build runs as
   * `<pm> run build` with the package directory as the working directory,
   * which every package manager spells the same way - unlike the
   * `--workspace` / `--filter` flags, which none of them agree on.
   */
  packageManager: string;
}

/**
 * Result of building vendored packages.
 */
export interface VendorBuildResult {
  built: string[];
  /**
   * Packages with no `build` script. Not an error: a vendored package that
   * ships no build is already loadable as whatever it is.
   */
  skipped: string[];
  errors: string[];
}

/**
 * Options for diffing vendored packages against a remote repository.
 */
export interface VendorDiffOptions {
  root: string;
  remote: string;
  branch: string;
  dir: string;
  packages: string[];
  /**
   * Whether synced packages get built and their manifests pointed at `dist`
   * (see {@link VendorService.build}). When `false` the local manifests stay
   * as the remote committed them, so the baseline is compared untransformed.
   *
   * @default true
   */
  build?: boolean;
}

/**
 * A single line change within a modified file.
 */
export interface VendorLineDiff {
  line: number;
  type: "added" | "removed";
  text: string;
}

/**
 * A modified file with its line-level changes.
 */
export interface VendorFileDiff {
  file: string;
  changes: VendorLineDiff[];
}

/**
 * Diff result for a single vendored package.
 */
export interface VendorPackageDiff {
  name: string;
  added: string[];
  modified: VendorFileDiff[];
  removed: string[];
}

/**
 * Result of a vendor diff operation.
 */
export interface VendorDiffResult {
  packages: VendorPackageDiff[];
  totalChanges: number;
  /**
   * Listed packages absent from the vendor directory: nothing local to
   * compare, so they count for no change and are not in `packages`. The next
   * sync adds them.
   */
  notVendored?: string[];
}

/**
 * Shape of the `<dir>/vendor.json` lock file (where `<dir>` is the
 * configured vendor directory, defaulting to `.vendor`).
 */
export interface VendorLock {
  /**
   * Git remote URL the vendored sources were synced from. Recorded so any
   * downstream tool (AI agent, CI script) can re-fetch without needing the
   * project's `alepha.config.ts`.
   */
  remote: string;
  /**
   * The branch of the configuration, which `"latest"` follows. Absent from a
   * file written before `tag` existed, which reads as `"main"`.
   */
  branch?: string;
  /**
   * What the project follows: `"latest"`, `"release"` or a version. Absent
   * from a file written before `tag` existed, which reads as `"latest"`.
   */
  tag?: string;
  /**
   * The release the commit is, when it is one, whatever `tag` says. It is the
   * git tag: the `version` of a vendored `package.json` is not the released
   * one.
   */
  version?: string;
  /**
   * Commit hash of the synced sources.
   */
  commit: string;
}

/**
 * Handles syncing and diffing vendored packages from a remote git repository.
 */
export class VendorService {
  /**
   * Parent directories of vendored packages on the remote, tried in order,
   * per package. The Alepha monorepo moved its packages from `packages/` to
   * `framework/packages/`, and holds Lore's under `lore/packages/`
   * (`@alepha/lore`); a consumer's last-synced commit may predate either, so
   * each package is read from the first of these that has it.
   */
  protected readonly remoteDirs = [
    "framework/packages",
    "lore/packages",
    "packages",
  ];

  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();
  protected readonly shell = $inject(ShellProvider);
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Sync vendored packages from a remote repository.
   *
   * Without `force`: checks for local modifications by comparing the local
   * copy against the last-synced commit (stored in `<dir>/vendor.json`).
   * If modifications are found, aborts without touching local files. A
   * package absent from `<dir>` (newly listed, say) has nothing local to
   * overwrite: it is not checked, only added.
   *
   * With `force` (or first sync): replaces local copies unconditionally.
   *
   * `tag` chooses the commit (see {@link resolveTarget}). Every refusal comes
   * before anything is written.
   */
  public async sync(options: VendorSyncOptions): Promise<VendorSyncResult> {
    const synced: string[] = [];
    const errors: string[] = [];
    const tag = options.tag ?? "latest";
    this.assertTag(tag);

    const lock = await this.readLock(options.root, options.dir);
    const releases = await this.listReleases(options.remote);
    const target =
      tag === "latest"
        ? undefined
        : await this.resolveTarget(options.remote, tag, releases, lock?.commit);

    if (!options.force) {
      const vendored: string[] = [];
      for (const pkg of options.packages) {
        const localPkgDir = this.fs.join(options.root, options.dir, pkg);
        if (await this.fs.exists(localPkgDir)) vendored.push(pkg);
      }

      if (lock && vendored.length > 0) {
        let baselineDir: string | undefined;
        try {
          baselineDir = await this.cloneAtCommit(options.remote, lock.commit);
          const diffResult = await this.diffFromClone(
            options.root,
            baselineDir,
            options.dir,
            vendored,
            options.build ?? true,
          );

          if (diffResult.totalChanges > 0) {
            return { synced: [], errors: [], aborted: diffResult };
          }
        } finally {
          if (baselineDir) {
            await this.fs.rm(baselineDir, { recursive: true, force: true });
          }
        }
      }
    }

    let tmpDir: string | undefined;

    try {
      tmpDir = target
        ? await this.cloneAtCommit(options.remote, target.commit)
        : await this.cloneRemote(options.remote, options.branch);
      const commit = target?.commit ?? (await this.getCommitHash(tmpDir));

      if (target?.release && options.packages.includes("alepha")) {
        await this.assertKnowsTag(tmpDir, target.release);
      }

      for (const pkg of options.packages) {
        const remotePkgDir = await this.resolveRemotePackage(tmpDir, pkg);
        const localPkgDir = this.fs.join(options.root, options.dir, pkg);

        const remoteExists = await this.fs.exists(remotePkgDir);
        if (!remoteExists) {
          errors.push(`Package "${pkg}" not found in remote`);
          continue;
        }

        this.log.debug(`Syncing package: ${pkg}`);

        await this.fs.rm(localPkgDir, { recursive: true, force: true });
        await this.fs.cp(remotePkgDir, localPkgDir, { recursive: true });
        await this.removeIgnoredFiles(localPkgDir);

        synced.push(pkg);
      }

      await this.writeLock(options.root, options.dir, {
        remote: options.remote,
        branch: options.branch,
        tag,
        version:
          target?.release ??
          releases.find((it) => it.commit === commit)?.version,
        commit,
      });
    } finally {
      if (tmpDir) {
        await this.fs.rm(tmpDir, { recursive: true, force: true });
      }
    }

    return {
      synced,
      errors,
      release: target?.release,
      stayed: target?.stayed,
    };
  }

  /**
   * A stable version, `x.y.z`: no range, no prefix, no prerelease.
   */
  protected readonly stableVersion =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

  /**
   * Refuse a `tag` that is none of the three forms.
   */
  protected assertTag(tag: string): void {
    if (tag === "latest" || tag === "release" || this.stableVersion.test(tag)) {
      return;
    }
    throw new AlephaError(
      `Invalid vendor tag "${tag}". Use "latest" (the last commit of the branch), "release" (the newest release) or an exact version such as "1.9.0".`,
    );
  }

  /**
   * The commit `"release"` or an exact version syncs to.
   *
   * An exact version is obeyed even when it is older: the project named it.
   * `"release"` never goes backwards: it moves to the newest release when
   * nothing was synced yet, when that release contains the current commit, or
   * when the current commit is itself a lower release (a fix release cut
   * outside the main branch can then move on). Otherwise it stays.
   */
  protected async resolveTarget(
    remote: string,
    tag: string,
    releases: VendorRelease[],
    current?: string,
  ): Promise<VendorTarget> {
    if (tag !== "release") {
      const exact = releases.find((it) => it.version === tag);
      if (!exact) {
        throw new AlephaError(
          `Release "${tag}" not found on ${remote}, nothing was synced.`,
        );
      }
      return { commit: exact.commit, release: exact.version };
    }

    const newest = releases[0];
    if (!newest) {
      throw new AlephaError(
        `No release (an x.y.z git tag) found on ${remote}, nothing was synced.`,
      );
    }

    if (
      !current ||
      releases.some((it) => it.commit === current) ||
      (await this.containsCommit(remote, newest, current))
    ) {
      return { commit: newest.commit, release: newest.version };
    }

    return {
      commit: current,
      stayed: { commit: current, release: newest.version },
    };
  }

  /**
   * The stable releases of a remote, highest first: every `x.y.z` git tag it
   * has, on any branch.
   */
  protected async listReleases(remote: string): Promise<VendorRelease[]> {
    const output = await this.shell.run(
      ["git", "ls-remote", "--tags", remote],
      { capture: true, env: this.gitEnv },
    );

    const commits = new Map<string, string>();
    for (const line of output.split("\n")) {
      const [commit, ref] = line.trim().split("\t");
      // An annotated tag has two lines, and the commit is on the second one,
      // whose name ends in `^{}`.
      const version = ref?.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "");
      if (version && this.stableVersion.test(version)) {
        commits.set(version, commit);
      }
    }

    return [...commits]
      .map(([version, commit]) => ({ version, commit }))
      .sort((a, b) => this.compareVersions(b.version, a.version));
  }

  /**
   * Compare two `x.y.z` versions by their numbers.
   */
  protected compareVersions(a: string, b: string): number {
    const left = a.split(".").map(Number);
    const right = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      if (left[i] !== right[i]) return left[i] - right[i];
    }
    return 0;
  }

  /**
   * Whether a release contains a commit, read in a clone that holds the
   * history and no file.
   */
  protected async containsCommit(
    remote: string,
    release: VendorRelease,
    commit: string,
  ): Promise<boolean> {
    const historyDir = this.fs.join(
      tmpdir(),
      `.alepha-vendor-${this.dateTime.nowMillis()}`,
    );
    // ⚠️ In a partial clone, asking for a commit that is not there makes git
    // fetch it: the variable keeps the answer to what the clone brought.
    const env = { ...this.gitEnv, GIT_NO_LAZY_FETCH: "1" };
    const git = ["git", "-C", historyDir];

    try {
      await this.shell.run(
        ["git", "clone", "--bare", "--filter=tree:0", remote, historyDir],
        { capture: true, env: this.gitEnv },
      );

      const known = await this.shell.capture(
        [...git, "cat-file", "-e", `${commit}^{commit}`],
        { env },
      );
      if (known.exitCode !== 0) {
        throw new AlephaError(
          `The current commit ${commit} is not in the history of ${remote}, so "release" cannot tell whether ${release.version} is newer. Nothing was synced. Name an exact version instead, such as tag: "${release.version}".`,
        );
      }

      const ancestor = await this.shell.capture(
        [...git, "merge-base", "--is-ancestor", commit, release.commit],
        { env },
      );
      if (ancestor.exitCode > 1) {
        throw new AlephaError(
          `Could not compare ${commit} with release ${release.version}: ${ancestor.stderr.trim()}`,
        );
      }
      return ancestor.exitCode === 0;
    } finally {
      await this.fs.rm(historyDir, { recursive: true, force: true });
    }
  }

  /**
   * The last release of Alepha whose `vendor()` has no `tag`.
   */
  protected readonly lastReleaseWithoutTag = "1.8.0";

  /**
   * Refuse a release of `alepha` whose own CLI has no `tag` option.
   *
   * ⚠️ The CLI that runs the next sync is the vendored one. Without the
   * option it ignores `tag` and syncs the branch, without a word. Read from
   * the source, and from the version only when the file is not where it is
   * today.
   */
  protected async assertKnowsTag(
    cloneDir: string,
    release: string,
  ): Promise<void> {
    const file = this.fs.join(
      await this.resolveRemotePackage(cloneDir, "alepha"),
      "src/cli/vendor/atoms/vendorOptions.ts",
    );
    const known = (await this.fs.exists(file))
      ? /^\s*tag:/m.test(await this.fs.readTextFile(file))
      : this.compareVersions(release, this.lastReleaseWithoutTag) > 0;
    if (known) return;

    throw new AlephaError(
      `Release ${release} of alepha has no "tag" option: once vendored, its own "alepha vendor sync" would ignore the tag and sync the branch. Nothing was synced. Use branch: "${release}" without tag until a later release.`,
    );
  }

  /**
   * Give a Bun project the hoisted linker, which vendoring needs.
   *
   * The vendored packages are workspaces, and Bun's default linker installs
   * each workspace's dependencies apart (`node_modules/.bun`): the app and the
   * vendored source can then load two copies of one package (two
   * `@playwright/test`, two `alepha`). `linker = "hoisted"` puts them in one
   * `node_modules`.
   *
   * Writes `bunfig.toml` when the project has none (`"written"`), leaves one
   * that already says it (`"kept"`), and never edits another: the caller then
   * says what to add (`"advise"`).
   */
  public async hoistBunLinker(
    root: string,
  ): Promise<"written" | "kept" | "advise"> {
    const file = this.fs.join(root, "bunfig.toml");
    if (!(await this.fs.exists(file))) {
      await this.fs.writeFile(file, VendorService.HOISTED_BUNFIG);
      return "written";
    }
    const content = await this.fs.readTextFile(file);
    return /^\s*linker\s*=\s*["']hoisted["']/m.test(content)
      ? "kept"
      : "advise";
  }

  /** The `bunfig.toml` a Bun project that vendors Alepha needs. */
  public static readonly HOISTED_BUNFIG = '[install]\nlinker = "hoisted"\n';

  /**
   * Diff vendored packages against the last-synced commit.
   *
   * Reads the commit hash from `<dir>/vendor.json`, clones at that commit,
   * and compares local files to detect modifications since last sync. A
   * package absent from `<dir>` is named in `notVendored` instead, before the
   * first sync too.
   */
  public async diff(options: VendorDiffOptions): Promise<VendorDiffResult> {
    const lock = await this.readLock(options.root, options.dir);
    if (!lock) {
      const notVendored: string[] = [];
      for (const pkg of options.packages) {
        const localPkgDir = this.fs.join(options.root, options.dir, pkg);
        if (!(await this.isVendored(localPkgDir))) notVendored.push(pkg);
      }
      return { packages: [], totalChanges: 0, notVendored };
    }

    let tmpDir: string | undefined;

    try {
      tmpDir = await this.cloneAtCommit(options.remote, lock.commit);
      return await this.diffFromClone(
        options.root,
        tmpDir,
        options.dir,
        options.packages,
        options.build ?? true,
      );
    } finally {
      if (tmpDir) {
        await this.fs.rm(tmpDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * A package's directory in a cloned remote: under the first of
   * `remoteDirs` that has it, or under the first one when none does (the
   * package then reads as missing from the remote).
   */
  protected async resolveRemotePackage(
    cloneDir: string,
    pkg: string,
  ): Promise<string> {
    for (const dir of this.remoteDirs) {
      const candidate = this.fs.join(cloneDir, dir, pkg);
      if (await this.fs.exists(candidate)) {
        return candidate;
      }
    }
    return this.fs.join(cloneDir, this.remoteDirs[0], pkg);
  }

  /**
   * Whether a package's local directory holds source to compare. One left with
   * only `node_modules`, `dist` or a native build's output, as a branch switch
   * does since git ignores them, was not vendored here.
   */
  protected async isVendored(localPkgDir: string): Promise<boolean> {
    if (!(await this.fs.exists(localPkgDir))) return false;
    // A folder is judged by what it holds: `ios` alone is no source when all
    // it has left is `ios/.build`. Hidden files count for that, and no more:
    // the diff does not compare them.
    const files = await this.fs.ls(localPkgDir, {
      recursive: true,
      hidden: true,
    });
    const folders = new Set(
      files.map((file) => file.slice(0, Math.max(0, file.lastIndexOf("/")))),
    );
    return files.some(
      (file) =>
        !folders.has(file) && !/(^|\/)\./.test(file) && !this.isIgnored(file),
    );
  }

  /**
   * Diff local packages against an already-cloned remote.
   */
  protected async diffFromClone(
    root: string,
    tmpDir: string,
    dir: string,
    packages: string[],
    build = true,
  ): Promise<VendorDiffResult> {
    const results: VendorPackageDiff[] = [];
    const notVendored: string[] = [];
    let totalChanges = 0;
    for (const pkg of packages) {
      const localPkgDir = this.fs.join(root, dir, pkg);
      if (!(await this.isVendored(localPkgDir))) {
        // Nothing local to compare: listed and never synced, or the whole
        // directory was removed. A sync adds it either way.
        notVendored.push(pkg);
        continue;
      }

      const remotePkgDir = await this.resolveRemotePackage(tmpDir, pkg);
      if (!(await this.fs.exists(remotePkgDir))) {
        // No baseline = everything local was added by user
        const localFiles = await this.fs.ls(localPkgDir, { recursive: true });
        results.push({
          name: pkg,
          added: localFiles,
          modified: [],
          removed: [],
        });
        totalChanges += localFiles.length;
        continue;
      }

      // ⚠️ The baseline gets the same `publishConfig` transform the local
      // copy was given after its build, or every synced package would report
      // its own `package.json` as a local modification and abort the next
      // sync. Comparing like with like: a REAL edit to `package.json` - a
      // changed dependency, a patched script - still shows, because the
      // transform touches only the keys `publishConfig` names. The clone is
      // a throwaway temp directory, so mutating it costs nothing. A project
      // that syncs with `build: false` never transformed its copy, so its
      // baseline is compared as committed, and so is a package with no
      // `build` script, which `build()` skips before the transform.
      if (build && (await this.readManifest(remotePkgDir))?.scripts?.build) {
        await this.applyPublishConfig(remotePkgDir);
      }

      const result = await this.diffDirectories(localPkgDir, remotePkgDir);
      const pkgChanges =
        result.added.length + result.modified.length + result.removed.length;
      totalChanges += pkgChanges;

      results.push({
        name: pkg,
        added: result.added,
        modified: result.modified,
        removed: result.removed,
      });
    }

    return { packages: results, totalChanges, notVendored };
  }

  /**
   * Build each vendored package in place, then make it resolve to what it
   * built.
   *
   * ## Why a vendored package has to be built at all
   *
   * `alepha vendor sync` copies the framework's **source**. Anything loading
   * `alepha/*` through Vite is fine, because Vite transforms it; anything
   * loading it OUTSIDE Vite gets raw TypeScript, and Node's loader cannot
   * cope. Two failures, and the second has no flag behind it:
   *
   * - `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` on a parameter property, which
   *   strip-only mode refuses because it is a declaration plus an assignment
   *   rather than an annotation to erase. (A lint rule bans those in `src/`
   *   now, which is the other half of #Q2150.)
   * - `ERR_UNKNOWN_FILE_EXTENSION` on `.tsx`, which Node refuses outright:
   *   JSX needs a transform, not an erasure. `alepha/react`'s barrel
   *   re-exports fifteen `.tsx` files across seven sub-barrels, `AlephaProvider`
   *   among them, so **any published package importing `alepha/react` is
   *   unloadable in a project that vendors the framework.** `@alepha/lore` is
   *   the first to do it and will not be the last.
   *
   * A published `alepha` never sees either, and the reason is `publishConfig`
   * rather than `files`: the repository's own `exports` map points at
   * `./src/**\/*.ts`, and `publishConfig.exports` overrides all 78 entries to
   * `./dist/**\/*.js` at publish time. A vendored checkout is a git clone, so
   * it gets the committed map and no `dist`. **It is the only shape of this
   * package that resolves to TypeScript.**
   *
   * ## Why in the consumer rather than in the clone
   *
   * The clone has no `node_modules`, so building there means
   * `install && build` on a whole monorepo per sync - minutes of network and
   * CPU. The consumer, by contrast, declares `.vendor/alepha` and
   * `.vendor/@alepha/*` as **workspaces**, so its own install has already
   * placed every devDependency the build needs, `tsdown` included. This runs
   * after that install and costs one build.
   *
   * ⚠️ **Order matters.** `packages/alepha`'s build GENERATES its own
   * `exports` map, pointing at `src`, so the transform has to come after the
   * build or the build undoes it.
   *
   * ## Why no package tsconfig extends the monorepo root
   *
   * In the consumer, `.vendor/alepha/../../tsconfig.json` is the CONSUMER's
   * root config: no `allowImportingTsExtensions`, and possibly
   * `exactOptionalPropertyTypes` or `noUncheckedIndexedAccess`. So every
   * package tsconfig extends `alepha/tsconfig.base` (or, in `alepha` itself,
   * `./tsconfig.base.json`), which travels with the package (#Q2490).
   *
   * A package that fails to build is returned in `errors`, and
   * `alepha vendor sync` exits non-zero on it: its manifest still points at
   * `src`, which is the state this build exists to prevent.
   */
  public async build(options: VendorBuildOptions): Promise<VendorBuildResult> {
    const built: string[] = [];
    const skipped: string[] = [];
    const errors: string[] = [];

    for (const pkg of options.packages) {
      const pkgDir = this.fs.join(options.root, options.dir, pkg);
      const manifest = await this.readManifest(pkgDir);

      if (!manifest?.scripts?.build) {
        skipped.push(pkg);
        continue;
      }

      try {
        this.log.debug(`Building vendored package: ${pkg}`);
        await this.shell.run([options.packageManager, "run", "build"], {
          root: pkgDir,
        });
        await this.applyPublishConfig(pkgDir);
        built.push(pkg);
      } catch (error) {
        errors.push(
          `Failed to build "${pkg}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return { built, skipped, errors };
  }

  /**
   * Fold a package's `publishConfig` into its manifest, so a vendored copy
   * resolves the way a published one does.
   *
   * ⚠️ **`publishConfig` is kept, not consumed.** That makes the transform
   * idempotent, which is what lets `diffFromClone` apply it to the baseline
   * and get a byte-identical answer.
   *
   * Returns whether anything changed, so a caller can stay quiet about a
   * package that declares no `publishConfig`.
   */
  protected async applyPublishConfig(pkgDir: string): Promise<boolean> {
    const manifest = await this.readManifest(pkgDir);
    const publishConfig = manifest?.publishConfig;

    if (!manifest || !publishConfig || typeof publishConfig !== "object") {
      return false;
    }

    const merged = { ...manifest, ...publishConfig };
    const next = `${JSON.stringify(merged, null, 2)}\n`;
    const current = `${JSON.stringify(manifest, null, 2)}\n`;

    if (next === current) {
      return false;
    }

    await this.fs.writeFile(this.fs.join(pkgDir, "package.json"), next);
    return true;
  }

  /**
   * A package's manifest, or `undefined` when there is none to read.
   *
   * Unreadable and unparseable are the same answer on purpose: both mean
   * "there is nothing here to build or rewrite", and a vendor sync must not
   * die on one malformed package it was asked to copy.
   */
  protected async readManifest(
    pkgDir: string,
  ): Promise<Record<string, any> | undefined> {
    try {
      const content = await this.fs.readTextFile(
        this.fs.join(pkgDir, "package.json"),
      );
      return JSON.parse(content);
    } catch {
      return undefined;
    }
  }

  /**
   * Remove test files and ignored directories from a synced package.
   */
  protected async removeIgnoredFiles(pkgDir: string): Promise<void> {
    const allFiles = await this.fs.ls(pkgDir, { recursive: true });

    // Remove ignored files.
    //
    // ⚠️ `tsdown.config.ts` is NOT among them, and used to be. A vendored
    // package now builds itself in place (see `build()`), and
    // `@alepha/ui`'s build script is a bare `tsdown` that reads exactly that
    // file - stripping it left a package whose own `build` could not run.
    // It stays in `isIgnored`, so it is still invisible to the diff.
    for (const file of allFiles) {
      if (
        file.endsWith(".spec.ts") ||
        file.endsWith(".spec.tsx") ||
        file === "LICENSE"
      ) {
        await this.fs.rm(this.fs.join(pkgDir, file), { force: true });
      }
    }

    // Remove ignored directories (find all occurrences at any depth)
    for (const file of allFiles) {
      for (const ignored of this.ignoredPaths) {
        if (
          file === ignored ||
          file.startsWith(`${ignored}/`) ||
          file.includes(`/${ignored}/`) ||
          file.endsWith(`/${ignored}`)
        ) {
          // Extract the path to the ignored directory itself. By segment,
          // not by substring: `redist/dist/x.js` must resolve to `redist/dist`,
          // not to the `redist` that merely contains the word.
          const segments = file.split("/");
          const depth = segments.indexOf(ignored);
          const dirPath = this.fs.join(
            pkgDir,
            segments.slice(0, depth + 1).join("/"),
          );
          await this.fs.rm(dirPath, { recursive: true, force: true });
        }
      }
    }
  }

  /**
   * The repository-locating `GIT_*` variables, removed from this service's
   * git calls. A run started from a git hook carries them, and git then acts
   * on the hook's repository: `git -C <tmp> init` and `remote add` landed
   * there, and `<tmp>` stayed empty.
   */
  protected readonly gitEnv: Record<string, undefined> = {
    GIT_DIR: undefined,
    GIT_WORK_TREE: undefined,
    GIT_INDEX_FILE: undefined,
    GIT_OBJECT_DIRECTORY: undefined,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
    GIT_COMMON_DIR: undefined,
    GIT_NAMESPACE: undefined,
    GIT_PREFIX: undefined,
  };

  /**
   * Clone a remote repository into a temporary directory.
   */
  protected async cloneRemote(remote: string, branch: string): Promise<string> {
    const tmpDir = this.fs.join(
      tmpdir(),
      `.alepha-vendor-${this.dateTime.nowMillis()}`,
    );

    this.log.debug(`Cloning ${remote}#${branch} into ${tmpDir}`);

    const output = await this.shell.run(
      [
        "git",
        "clone",
        "--depth",
        "1",
        "--branch",
        branch,
        "--filter=blob:none",
        remote,
        tmpDir,
      ],
      { capture: true, env: this.gitEnv },
    );

    if (output) {
      this.log.debug(output);
    }

    return tmpDir;
  }

  /**
   * Clone a remote repository at a specific commit hash.
   */
  protected async cloneAtCommit(
    remote: string,
    commit: string,
  ): Promise<string> {
    const tmpDir = this.fs.join(
      tmpdir(),
      `.alepha-vendor-${this.dateTime.nowMillis()}`,
    );

    this.log.debug(`Cloning ${remote}@${commit} into ${tmpDir}`);

    const options = { capture: true, env: this.gitEnv };
    await this.shell.run(["git", "init", tmpDir], options);
    await this.shell.run(
      ["git", "-C", tmpDir, "remote", "add", "origin", remote],
      options,
    );
    await this.shell.run(
      ["git", "-C", tmpDir, "fetch", "--depth", "1", "origin", commit],
      options,
    );
    await this.shell.run(
      ["git", "-C", tmpDir, "checkout", "FETCH_HEAD"],
      options,
    );

    return tmpDir;
  }

  /**
   * Get the HEAD commit hash from a cloned repository.
   */
  protected async getCommitHash(repoDir: string): Promise<string> {
    const hash = await this.shell.run(
      ["git", "-C", repoDir, "rev-parse", "HEAD"],
      { capture: true, env: this.gitEnv },
    );
    return hash.trim();
  }

  /**
   * Read the vendor lock file at `<root>/<dir>/vendor.json`.
   */
  protected async readLock(
    root: string,
    dir: string,
  ): Promise<VendorLock | undefined> {
    const lockPath = this.fs.join(root, dir, "vendor.json");
    const exists = await this.fs.exists(lockPath);
    if (!exists) {
      return undefined;
    }
    const content = await this.fs.readTextFile(lockPath);
    return JSON.parse(content);
  }

  /**
   * Write the vendor lock file to `<root>/<dir>/vendor.json`.
   */
  protected async writeLock(
    root: string,
    dir: string,
    lock: VendorLock,
  ): Promise<void> {
    const vendorDir = this.fs.join(root, dir);
    await this.fs.mkdir(vendorDir, { recursive: true });
    await this.fs.writeFile(
      this.fs.join(vendorDir, "vendor.json"),
      JSON.stringify(lock, null, 2),
    );
  }

  /**
   * Directories to ignore during diff comparisons.
   */
  protected readonly ignoredPaths = ["__tests__", "node_modules", "dist"];

  /**
   * What a native build writes inside a vendored package: Gradle's output and
   * cache beside `android/build.gradle`, Swift's beside `Package.swift` or
   * under `ios/`. Git ignores them all. Whole paths from the package's root,
   * unlike {@link ignoredPaths}: a source folder named `build` elsewhere is
   * still compared.
   */
  protected readonly nativeBuildPaths = [
    "android/build",
    "android/.gradle",
    "ios/.build",
    ".build",
  ];

  /**
   * Check if a file path should be ignored during diff.
   */
  protected isIgnored(filePath: string): boolean {
    if (
      filePath.endsWith(".spec.ts") ||
      filePath.endsWith(".spec.tsx") ||
      filePath === "LICENSE" ||
      filePath === "tsdown.config.ts"
    ) {
      return true;
    }
    if (
      this.nativeBuildPaths.some(
        (p) => filePath === p || filePath.startsWith(`${p}/`),
      )
    ) {
      return true;
    }
    return this.ignoredPaths.some(
      (p) =>
        filePath === p ||
        filePath.startsWith(`${p}/`) ||
        filePath.includes(`/${p}/`) ||
        filePath.endsWith(`/${p}`),
    );
  }

  /**
   * Recursively compare two directories and return the differences.
   */
  protected async diffDirectories(
    localDir: string,
    remoteDir: string,
  ): Promise<{
    added: string[];
    modified: VendorFileDiff[];
    removed: string[];
  }> {
    const added: string[] = [];
    const modified: VendorFileDiff[] = [];
    const removed: string[] = [];

    const [localFiles, remoteFiles] = await Promise.all([
      this.fs.ls(localDir, { recursive: true }),
      this.fs.ls(remoteDir, { recursive: true }),
    ]);

    const filteredLocal = localFiles.filter((f) => !this.isIgnored(f));
    const filteredRemote = remoteFiles.filter((f) => !this.isIgnored(f));

    const localSet = new Set(filteredLocal);
    const remoteSet = new Set(filteredRemote);

    // Files in baseline but not local = user deleted them
    for (const file of filteredRemote) {
      if (!localSet.has(file)) {
        removed.push(file);
        continue;
      }

      try {
        const [localContent, remoteContent] = await Promise.all([
          this.fs.readFile(this.fs.join(localDir, file)),
          this.fs.readFile(this.fs.join(remoteDir, file)),
        ]);

        if (
          localContent.length !== remoteContent.length ||
          !localContent.every((byte, index) => byte === remoteContent[index])
        ) {
          const changes = this.computeLineDiff(
            new TextDecoder().decode(remoteContent),
            new TextDecoder().decode(localContent),
          );
          modified.push({ file, changes });
        }
      } catch {
        // Skip directories and unreadable entries
      }
    }

    // Files in local but not baseline = user added them
    for (const file of filteredLocal) {
      if (!remoteSet.has(file)) {
        added.push(file);
      }
    }

    return { added, modified, removed };
  }

  /**
   * Compute line-level differences between two file contents.
   *
   * Uses a longest-common-subsequence algorithm to produce minimal
   * added/removed line changes with accurate line numbers.
   */
  protected computeLineDiff(baseline: string, local: string): VendorLineDiff[] {
    const baseLines = baseline.split("\n");
    const localLines = local.split("\n");
    const lcs = this.longestCommonSubsequence(baseLines, localLines);
    const changes: VendorLineDiff[] = [];

    let bi = 0;
    let li = 0;
    let ci = 0;

    while (bi < baseLines.length || li < localLines.length) {
      if (ci < lcs.length && bi < baseLines.length && li < localLines.length) {
        if (baseLines[bi] === lcs[ci] && localLines[li] === lcs[ci]) {
          // Line is unchanged
          bi++;
          li++;
          ci++;
        } else if (baseLines[bi] !== lcs[ci]) {
          changes.push({ line: bi + 1, type: "removed", text: baseLines[bi] });
          bi++;
        } else {
          changes.push({ line: li + 1, type: "added", text: localLines[li] });
          li++;
        }
      } else if (bi < baseLines.length) {
        changes.push({ line: bi + 1, type: "removed", text: baseLines[bi] });
        bi++;
      } else {
        changes.push({ line: li + 1, type: "added", text: localLines[li] });
        li++;
      }
    }

    return changes;
  }

  /**
   * Compute the longest common subsequence of two string arrays.
   */
  protected longestCommonSubsequence(a: string[], b: string[]): string[] {
    const m = a.length;
    const n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
      Array(n + 1).fill(0),
    );

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] =
          a[i - 1] === b[j - 1]
            ? dp[i - 1][j - 1] + 1
            : Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }

    const result: string[] = [];
    let i = m;
    let j = n;
    while (i > 0 && j > 0) {
      if (a[i - 1] === b[j - 1]) {
        result.unshift(a[i - 1]);
        i--;
        j--;
      } else if (dp[i - 1][j] > dp[i][j - 1]) {
        i--;
      } else {
        j--;
      }
    }

    return result;
  }
}
