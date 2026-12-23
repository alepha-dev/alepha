import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import {
  COMMIT_PATTERN,
  type JobSpec,
  PULL_REF,
  validRefName,
} from "../helpers/jobSpec.ts";
import type { GitCredentials } from "./GitCredentials.ts";
import type { JobLog } from "./JobLog.ts";
import { type JobsUser, type JobTemp, ProcessRunner } from "./ProcessRunner.ts";
import { WorkspaceLocks } from "./WorkspaceLocks.ts";

/** What was prepared for a job: the commit and ref resolved, and its release. */
export interface PreparedSource {
  dir: string;
  commit?: string;
  ref?: string;
  /** Ends the job's hold; a write job answers the warning of a kept worktree. */
  release: () => Promise<string | undefined>;
}

export interface JobWorkspace {
  project: string;
  name: string;
  kind: "workspace" | "mirror" | "tree" | "kept" | "worktree";
  modified: string;
}

export interface WorkspaceGcResult {
  workspaces: string[];
  trees: string[];
}

export interface WorkspaceGcOptions {
  /** Override wall time (ms) for age checks in tests. */
  now?: number;
  /** Override `runners:workspaceTtl` (ms) for tests. */
  ttlMs?: number;
}

/** What a git call runs with, beyond the jobs user's own. */
export interface GitContext {
  user: JobsUser;
  credentials?: GitCredentials;
  signal?: AbortSignal;
  /** The job's temp folder, for the repository's own commands. */
  temp?: JobTemp;
}

/**
 * Low-level git execution, bare-mirror synchronisation, ref resolution, and
 * GitHub PR head resolution for runner workspaces.
 */
export class GitCli {
  public static readonly MIRROR = ".mirror";
  public static readonly CI_MIRRORS = ".ci-mirrors";
  public static readonly CI_CACHE = ".ci-cache";
  public static readonly TREES = ".trees";
  public static readonly SRC_LINK = "src";
  public static readonly STEP_BUSY = "busy";
  protected static readonly GITHUB_SLUG =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/;
  protected static readonly MIRROR_REFSPECS = [
    "+refs/heads/*:refs/remotes/origin/*",
    "+refs/tags/*:refs/tags/*",
    "+refs/pull/*/head:refs/pull/*/head",
  ];

  protected readonly runner = $inject(ProcessRunner);
  protected readonly locks = $inject(WorkspaceLocks);
  protected readonly config = $inject(ConfigStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  /** When each mirror's last good fetch started. */
  protected readonly fetchedAt = new Map<string, number>();

  public static workspaceKey(project: string, workspace: string): string {
    return `workspace:${project}/${workspace}`;
  }

  public static mirrorKey(project: string): string {
    return `mirror:${project}`;
  }

  /** A CI job moves a `node_modules` out of this cache or into it (#Q5938). */
  public static ciCacheKey(cacheDir: string): string {
    return `ci-cache:${cacheDir}`;
  }

  public static treeKey(project: string, tree: string): string {
    return `tree:${project}/${tree}`;
  }

  /**
   * A read tree's folder under `.trees`: its commit, then a hash of the
   * `setup` that ran in it. A tree nobody set up (a chat's) and one per
   * setup never stand for each other, and none is changed under a reader.
   */
  public static treeName(sha: string, setup?: string): string {
    if (!setup) return sha;
    const hash = createHash("sha256").update(setup).digest("hex");
    return `${sha}-${hash.slice(0, 12)}`;
  }

  public static isTreeName(name: string): boolean {
    return /^[0-9a-f]{40}(-[0-9a-f]{12})?$/.test(name);
  }

  public static shortSha(sha: string): string {
    return sha
      ? sha.length > 12
        ? sha.slice(0, 12)
        : sha
      : "(no default branch)";
  }

  public static listDir(dir: string): string[] {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  }

  public static pathExists(path: string): boolean {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  }

  public static isFile(path: string): boolean {
    try {
      return lstatSync(path).isFile();
    } catch {
      return false;
    }
  }

  public static isDir(path: string): boolean {
    try {
      return lstatSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * Whether nobody may write `path` itself, which is how a finished read
   * tree is left.
   */
  public static isReadOnly(path: string): boolean {
    try {
      return (lstatSync(path).mode & 0o222) === 0;
    } catch {
      return false;
    }
  }

  public static mtime(path: string): string {
    try {
      return lstatSync(path).mtime.toISOString();
    } catch {
      return "";
    }
  }

  public static mtimeMillis(
    path: string,
    fallback = Number.POSITIVE_INFINITY,
  ): number {
    try {
      return lstatSync(path).mtimeMs;
    } catch {
      return fallback;
    }
  }

  public static isOneShotWorkspace(name: string): boolean {
    return name.startsWith("job-");
  }

  public static isCiWorkspace(name: string): boolean {
    return name.startsWith("ci-");
  }

  /**
   * The folder a clone of `repository` makes: the last segment of its URL,
   * without `.git`. `undefined` when it leaves no name a folder can have.
   */
  public static repositoryName(repository: string): string | undefined {
    const last = repository
      .replace(/[?#].*$/, "")
      .split(/[/:]/)
      .findLast(Boolean);
    return (
      last
        ?.replace(/\.git$/, "")
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/^[.-]+/, "") || undefined
    );
  }

  public static isChatWorkspace(name: string): boolean {
    return name.startsWith("chat-");
  }

  public static hasTrackedChanges(porcelain: string): boolean {
    return porcelain
      .split("\n")
      .some((line) => line.length > 0 && !line.startsWith("?? "));
  }

  public static readLink(path: string): string | undefined {
    try {
      return readlinkSync(path);
    } catch {
      return undefined;
    }
  }

  public forgetFetch(project: string): void {
    this.fetchedAt.delete(project);
  }

  public mirrorDir(user: JobsUser, project: string): string {
    return join(this.runner.base(user), project, GitCli.MIRROR);
  }

  public ciMirrorDir(
    user: JobsUser,
    project: string,
    repoSlug: string,
  ): string {
    return join(this.runner.base(user), project, GitCli.CI_MIRRORS, repoSlug);
  }

  public ciCacheDir(user: JobsUser, project: string, repoSlug: string): string {
    return join(this.runner.base(user), project, GitCli.CI_CACHE, repoSlug);
  }

  public treesDir(user: JobsUser, project: string): string {
    return join(this.runner.base(user), project, GitCli.TREES);
  }

  /**
   * One git command as the jobs user, answering its stdout trimmed, or
   * failing with git's own message.
   */
  public async git(
    ctx: GitContext,
    dir: string,
    ...args: string[]
  ): Promise<string> {
    const bin = this.runner.lookPath(ctx.user.home, "git");
    const out = await this.runner.run(ctx.user, bin, args, {
      cwd: dir,
      env: this.runner.env(ctx.user, ctx.credentials?.gitEnv() ?? {}),
      timeoutMs: 15 * 60_000,
    });
    if (out.code !== 0) {
      const message = out.stderr.trim() || `exited with status ${out.code}`;
      throw new AlephaError(
        `git ${args[0]}: ${ProcessRunner.cut(message, 600)}`,
      );
    }
    return out.stdout.trim();
  }

  /**
   * Resolves which bare mirror directory a CI job should use (#Q5505): reuses
   * `<base>/<project>/.mirror` when its remote URL matches `repository` (or no
   * `repoSlug` is given), otherwise `<base>/<project>/.ci-mirrors/<repoSlug>`
   * so multi-repo projects never thrash a single mirror.
   */
  public async resolveCiMirrorDir(
    ctx: GitContext,
    project: string,
    repository: string,
    repoSlug?: string,
  ): Promise<{ dir: string; key: string }> {
    const primary = this.mirrorDir(ctx.user, project);
    if (!repoSlug) {
      return { dir: primary, key: project };
    }
    if (GitCli.pathExists(join(primary, "HEAD"))) {
      const url = await this.git(
        ctx,
        primary,
        "config",
        "--local",
        "--get",
        "remote.origin.url",
      ).catch(() => "");
      if (url === repository) {
        return { dir: primary, key: project };
      }
    }
    return {
      dir: this.ciMirrorDir(ctx.user, project, repoSlug),
      key: `${project}/${GitCli.CI_MIRRORS}/${repoSlug}`,
    };
  }

  /**
   * Syncs a bare mirror at an explicit directory and fetch-TTL cache key.
   * `force` fetches whatever the last fetch's age, unless one started since
   * this call: a burst of callers waiting on the mirror shares one fetch.
   */
  public async syncMirrorAt(
    ctx: GitContext,
    dir: string,
    cacheKey: string,
    repository: string,
    force: boolean,
    log: JobLog,
  ): Promise<void> {
    const asked = this.dateTime.nowMillis();
    let changed = false;
    const unlock = await this.locks.mutex(
      GitCli.mirrorKey(cacheKey),
      ctx.signal,
    );
    try {
      if (!GitCli.pathExists(join(dir, "HEAD"))) {
        await this.runner.asJobsUser(
          ctx.user,
          "mkdir",
          "-p",
          "-m",
          "700",
          "--",
          dirname(dir),
        );
        await this.git(ctx, ctx.user.home, "init", "--bare", "--quiet", dir);
        await this.configureRemote(ctx, dir, repository);
        changed = true;
      } else {
        const url = await this.git(
          ctx,
          dir,
          "config",
          "--local",
          "--get",
          "remote.origin.url",
        ).catch(() => "");
        if (url !== repository) {
          await this.configureRemote(ctx, dir, repository);
          changed = true;
        }
      }
      const ttl = this.config.current.runners.fetchTtlSeconds * 1000;
      const last = this.fetchedAt.get(cacheKey);
      if (
        !changed &&
        last !== undefined &&
        (force ? last > asked : this.dateTime.nowMillis() - last < ttl)
      ) {
        log.step(
          `mirror fresh, fetched ${Math.round((this.dateTime.nowMillis() - last) / 1000)}s ago`,
        );
        return;
      }
      const started = this.dateTime.nowMillis();
      await this.git(ctx, dir, "fetch", "--prune", "--quiet", "origin").catch(
        (error) => {
          throw new AlephaError(
            `could not fetch ${repository}: ${error.message}`,
          );
        },
      );
      await this.git(ctx, dir, "remote", "set-head", "origin", "--auto").catch(
        (error) =>
          log.note(
            `could not read the repository's default branch: ${error.message}`,
          ),
      );
      this.fetchedAt.set(cacheKey, started);
      const head = await this.git(
        ctx,
        dir,
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/remotes/origin/HEAD^{commit}",
      ).catch(() => "");
      log.step(
        `mirror fetched ${GitCli.shortSha(head)} in ${this.dateTime.nowMillis() - started} ms`,
      );
    } finally {
      unlock();
    }
  }

  /**
   * Make the mirror exist and current: a bare clone on first use, a fetch
   * after, skipped while the last is younger than the fetch TTL unless
   * `force`.
   */
  public async syncMirror(
    ctx: GitContext,
    project: string,
    repository: string,
    force: boolean,
    log: JobLog,
  ): Promise<void> {
    await this.syncMirrorAt(
      ctx,
      this.mirrorDir(ctx.user, project),
      project,
      repository,
      force,
      log,
    );
  }

  /**
   * A checkout of `sha` at `dir` with refs and a config of its own, its
   * objects borrowed from `mirror`. A worktree would share the mirror's: a
   * tag one job makes would be every other job's (#Q6098), and one job's
   * fetch would prune the tag another just made.
   *
   * `clone` takes the mirror's own branches, an agent's unpushed work, for the
   * remote's: the fetch prunes them, before it writes the real ones.
   */
  public async checkoutApart(
    ctx: GitContext,
    mirror: string,
    dir: string,
    repository: string,
    sha: string,
  ): Promise<void> {
    await this.git(
      ctx,
      ctx.user.home,
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      "--no-tags",
      "--",
      mirror,
      dir,
    );
    await this.configureRemote(ctx, dir, repository);
    await this.git(
      ctx,
      dir,
      "fetch",
      "--quiet",
      "--prune",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-auto-maintenance",
      mirror,
      "+refs/remotes/origin/*:refs/remotes/origin/*",
      "+refs/tags/*:refs/tags/*",
      "+refs/pull/*/head:refs/pull/*/head",
    );
    const head = await this.git(
      ctx,
      mirror,
      "symbolic-ref",
      "--quiet",
      "refs/remotes/origin/HEAD",
    ).catch(() => "");
    if (head) {
      await this.git(
        ctx,
        dir,
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        head,
      );
    }
    await this.git(ctx, dir, "checkout", "--quiet", "--detach", sha);
  }

  /** The repository a mirror, or a checkout of its own, fetches and pushes to. */
  protected async configureRemote(
    ctx: GitContext,
    dir: string,
    repository: string,
  ): Promise<void> {
    await this.git(ctx, dir, "config", "remote.origin.url", repository);
    await this.git(
      ctx,
      dir,
      "config",
      "--unset-all",
      "remote.origin.fetch",
    ).catch(() => "");
    for (const spec of GitCli.MIRROR_REFSPECS) {
      await this.git(ctx, dir, "config", "--add", "remote.origin.fetch", spec);
    }
  }

  /**
   * The commit a ref names in the mirror: the default branch for none, then
   * a commit, a pull request's head, a remote branch, a tag.
   */
  public async resolveRef(
    ctx: GitContext,
    dir: string,
    ref?: string,
  ): Promise<string> {
    const candidates = !ref
      ? ["refs/remotes/origin/HEAD"]
      : COMMIT_PATTERN.test(ref)
        ? [ref]
        : PULL_REF.test(ref)
          ? [`refs/${ref}`]
          : [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`];
    for (const candidate of candidates) {
      const sha = await this.git(
        ctx,
        dir,
        "rev-parse",
        "--verify",
        "--quiet",
        `${candidate}^{commit}`,
      ).catch(() => "");
      if (COMMIT_PATTERN.test(sha)) return sha;
    }
    if (!ref) {
      throw new AlephaError(
        "the repository's default branch is unknown: its mirror has no origin/HEAD",
      );
    }
    throw new AlephaError(
      `"${ref}" is no branch, tag, commit or pull request head of the repository`,
    );
  }

  /** The mirror current for a source, its ref resolved; an unknown ref fetches once more. */
  public async prepareMirror(
    ctx: GitContext,
    spec: JobSpec,
    log: JobLog,
  ): Promise<string> {
    const project = spec.project!;
    const source = spec.source!;
    await this.syncMirror(ctx, project, source.repository!, false, log);
    const dir = this.mirrorDir(ctx.user, project);
    let sha: string;
    try {
      sha = await this.resolveRef(ctx, dir, source.ref);
    } catch {
      await this.syncMirror(ctx, project, source.repository!, true, log);
      sha = await this.resolveRef(ctx, dir, source.ref);
    }
    log.step(`${source.ref || "the default branch"} is ${sha}`);
    return sha;
  }

  /**
   * The branch or ref name for a read source: explicit `source.ref`, or the
   * mirror's default branch resolved from `refs/remotes/origin/HEAD` with
   * `origin/` stripped (#Q5416).
   */
  public async resolveRefName(
    ctx: GitContext,
    dir: string,
    ref?: string,
  ): Promise<string | undefined> {
    if (ref) return ref;
    const raw = await this.git(
      ctx,
      dir,
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ).catch(() => "");
    if (!raw) return undefined;
    const cleaned = raw.startsWith("origin/")
      ? raw.slice("origin/".length)
      : raw;
    return cleaned || undefined;
  }

  /**
   * What a write job at `pull/<n>/head` naming no branch needs from GitHub,
   * asked with the jobs user's `gh` (or the job's wrapper): the pull
   * request's own branch, refused for a fork.
   */
  public async checkPullRequest(ctx: GitContext, spec: JobSpec): Promise<void> {
    const source = spec.source;
    const pull = source?.ref ? PULL_REF.exec(source.ref) : null;
    if (!source || !pull) return;
    const needBranch = source.mode === "write" && !source.branch;
    if (!needBranch) return;
    const slug = GitCli.GITHUB_SLUG.exec(source.repository ?? "");
    if (!slug) {
      throw new AlephaError(
        `${source.repository} is not a GitHub repository gh can ask about`,
      );
    }
    const repo = `${slug[1]}/${slug[2]}`;
    const number = pull[1]!;
    const gh = (args: string[]) =>
      this.runner.tool(ctx.user, "gh", args, {}, ctx.credentials?.gh);
    const view = await gh([
      "pr",
      "view",
      number,
      "--repo",
      repo,
      "--json",
      "isCrossRepository,headRefName",
    ]);
    if (view.code !== 0) {
      throw new AlephaError(
        `could not read pull request #${number} of ${repo}: ${ProcessRunner.cut(view.stderr.trim(), 300)}`,
      );
    }
    let pr: {
      isCrossRepository?: boolean;
      headRefName?: string;
    };
    try {
      pr = JSON.parse(view.stdout);
    } catch {
      pr = {};
    }
    if (pr.isCrossRepository) {
      throw new AlephaError(
        `pull request #${number} comes from a fork: its branch is not in ${repo}, so a job cannot push to it`,
      );
    }
    const head = pr.headRefName ?? "";
    if (!validRefName(head) || head.startsWith("pull/")) {
      throw new AlephaError(
        `pull request #${number}'s branch "${head}" is not one this bay checks out`,
      );
    }
    spec.source = { ...source, branch: head };
  }
}
