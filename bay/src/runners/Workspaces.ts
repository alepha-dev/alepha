import {
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import { parseDuration } from "../config/duration.ts";
import type { GitCredentials } from "./GitCredentials.ts";
import type { JobLog } from "./JobLog.ts";
import {
  COMMIT_PATTERN,
  type JobSpec,
  NAME_PATTERN,
  PULL_REF,
  validRefName,
} from "./jobSpec.ts";
import { cut, type JobsUser, ProcessRunner } from "./ProcessRunner.ts";
import { WorkspaceLocks } from "./WorkspaceLocks.ts";

export const MIRROR = ".mirror";
export const TREES = ".trees";
export const SRC_LINK = "src";

/**
 * A job this machine cannot start yet, as opposed to one it refuses: a lane
 * is full, the workspace is held. Its ack says `failed` with step `busy`,
 * and Lore queues it again when a job of this machine ends.
 */
import { BusyError } from "../errors/BayErrors.ts";

export { BusyError };
export const STEP_BUSY = "busy";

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
}

const GITHUB_SLUG = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/;
const MIRROR_REFSPECS = [
  "+refs/heads/*:refs/remotes/origin/*",
  "+refs/tags/*:refs/tags/*",
  "+refs/pull/*/head:refs/pull/*/head",
];

/**
 * A job's code, prepared before its agent starts, from one mirror of the
 * project's repository; the agent never clones.
 *
 *   - `<base>/<project>/.mirror`: a bare clone, fetched at most every
 *     `runners:fetchTtlSeconds` unless a ref is unknown;
 *   - a read job: the commit's tree under `.trees/<sha>`, made once and
 *     read-only, shared by every reader, and `./src` in the workspace
 *     pointing at it (moved only while no run holds the workspace);
 *   - a write job: a `git worktree` at `<base>/<project>/<workspace>` on its
 *     branch, held alone, removed once every commit is pushed and the tree
 *     is clean, kept (and said so) otherwise. A workspace holding something
 *     else is refused, never run over.
 *
 * Every git call and every file change there runs as the jobs user.
 */
export class Workspaces {
  protected readonly runner = $inject(ProcessRunner);
  protected readonly locks = $inject(WorkspaceLocks);
  protected readonly config = $inject(ConfigStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly fetchedAt = new Map<string, number>();

  public mirrorDir(user: JobsUser, project: string): string {
    return join(this.runner.base(user), project, MIRROR);
  }

  public treesDir(user: JobsUser, project: string): string {
    return join(this.runner.base(user), project, TREES);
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
      throw new AlephaError(`git ${args[0]}: ${cut(message, 600)}`);
    }
    return out.stdout.trim();
  }

  /** A workspace made by the jobs user, `mkdir -p -m 700`. */
  public async workspaceDir(
    user: JobsUser,
    project: string,
    workspace: string,
  ): Promise<string> {
    const dir = join(this.runner.base(user), project, workspace);
    await this.runner
      .asJobsUser(user, "mkdir", "-p", "-m", "700", "--", dir)
      .catch((error) => {
        throw new AlephaError(
          `could not create the workspace ${project}/${workspace}: ${error.message}`,
        );
      });
    return dir;
  }

  /**
   * Prepare an agent job's directory and answer it with what releases it.
   */
  public async prepare(
    ctx: GitContext,
    spec: JobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    await this.checkPullRequest(ctx, spec);
    const project = spec.project!;
    const workspace = spec.workspace!;
    switch (spec.source?.mode) {
      case "read":
        return this.prepareRead(ctx, spec, log);
      case "write":
        return this.prepareWrite(ctx, spec, log);
    }
    const release = this.locks.tryExclusive(workspaceKey(project, workspace));
    if (!release) {
      throw new BusyError(
        `a job runs in the workspace ${project}/${workspace}`,
      );
    }
    try {
      const dir = await this.workspaceDir(ctx.user, project, workspace);
      const link = join(dir, SRC_LINK);
      if (readLink(link) !== undefined) {
        await this.runner.asJobsUser(ctx.user, "rm", "-f", "--", link);
        await this.cleanTrees(ctx, project).catch(() => {});
      }
      log.step(`workspace ${project}/${workspace} ready`);
      return { dir, release: async () => void release() };
    } catch (error) {
      release();
      throw error;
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
    const unlock = await this.locks.mutex(mirrorKey(project), ctx.signal);
    try {
      const dir = this.mirrorDir(ctx.user, project);
      if (!exists(join(dir, "HEAD"))) {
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
        await this.configureMirror(ctx, dir, repository);
        force = true;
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
          await this.configureMirror(ctx, dir, repository);
          force = true;
        }
      }
      const ttl = this.config.current.runners.fetchTtlSeconds * 1000;
      const last = this.fetchedAt.get(project);
      if (
        !force &&
        last !== undefined &&
        this.dateTime.nowMillis() - last < ttl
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
      this.fetchedAt.set(project, this.dateTime.nowMillis());
      const head = await this.git(
        ctx,
        dir,
        "rev-parse",
        "--verify",
        "--quiet",
        "refs/remotes/origin/HEAD^{commit}",
      ).catch(() => "");
      log.step(
        `mirror fetched ${shortSha(head)} in ${this.dateTime.nowMillis() - started} ms`,
      );
    } finally {
      unlock();
    }
  }

  protected async configureMirror(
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
    for (const spec of MIRROR_REFSPECS) {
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
   * A read job: the commit's tree made once (a detached worktree of the
   * mirror, made read-only by the jobs user), held, and the workspace held
   * shared with `./src` on it.
   */
  protected async prepareRead(
    ctx: GitContext,
    spec: JobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    const project = spec.project!;
    const workspace = spec.workspace!;
    const dir = await this.workspaceDir(ctx.user, project, workspace);
    const sha = await this.prepareMirror(ctx, spec, log);
    const ref = await this.resolveRefName(
      ctx,
      this.mirrorDir(ctx.user, project),
      spec.source?.ref,
    );
    const { tree, release: releaseTree } = await this.ensureTree(
      ctx,
      project,
      sha,
    );
    const link = join(dir, SRC_LINK);
    const points = () => readLink(link) === tree;
    const releaseWorkspace = await this.locks.tryShared(
      workspaceKey(project, workspace),
      async () => {
        if (!points())
          await this.runner.asJobsUser(
            ctx.user,
            "ln",
            "-sfn",
            "--",
            tree,
            link,
          );
        await this.runner
          .asJobsUser(ctx.user, "touch", "--", dir)
          .catch(() => {});
      },
    );
    if (!releaseWorkspace) {
      releaseTree();
      throw new BusyError(
        `a job changing code runs in the workspace ${project}/${workspace}: this read waits for it`,
      );
    }
    if (!points()) {
      releaseWorkspace();
      releaseTree();
      throw new BusyError(
        `the workspace ${project}/${workspace} reads ${shortSha(basename(readLink(link) ?? ""))} for a running job: this read of ${shortSha(sha)} waits for it to end`,
      );
    }
    log.step(
      `workspace ${project}/${workspace} ready, ./src read-only at ${shortSha(sha)}`,
    );
    return {
      dir,
      commit: sha,
      ...(ref ? { ref } : {}),
      release: async () => {
        releaseWorkspace();
        releaseTree();
        if (isOneShotWorkspace(workspace)) {
          const exclusive = this.locks.tryExclusive(
            workspaceKey(project, workspace),
          );
          if (exclusive) {
            try {
              await this.runner
                .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
                .catch(() => {});
            } finally {
              exclusive();
            }
          }
        } else {
          await this.runner
            .asJobsUser(ctx.user, "touch", "--", dir)
            .catch(() => {});
        }
        await this.cleanTrees(ctx, project).catch(() => {});
        return undefined;
      },
    };
  }

  protected async ensureTree(ctx: GitContext, project: string, sha: string) {
    const unlock = await this.locks.mutex(mirrorKey(project), ctx.signal);
    try {
      const tree = join(this.treesDir(ctx.user, project), sha);
      const head = await this.git(ctx, tree, "rev-parse", "HEAD").catch(
        () => "",
      );
      if (head !== sha) {
        if (exists(tree)) await this.removeTree(ctx, project, tree);
        await this.runner.asJobsUser(
          ctx.user,
          "mkdir",
          "-p",
          "-m",
          "700",
          "--",
          this.treesDir(ctx.user, project),
        );
        await this.git(
          ctx,
          this.mirrorDir(ctx.user, project),
          "worktree",
          "add",
          "--quiet",
          "--detach",
          tree,
          sha,
        );
        await this.runner.asJobsUser(
          ctx.user,
          "chmod",
          "-R",
          "--",
          "a-w",
          tree,
        );
      }
      const release = await this.locks.tryShared(treeKey(project, sha));
      if (!release) throw new BusyError(`the tree of ${sha} is being removed`);
      return { tree, release };
    } finally {
      unlock();
    }
  }

  protected async removeTree(
    ctx: GitContext,
    project: string,
    tree: string,
  ): Promise<void> {
    await this.runner.asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", tree);
    const mirror = this.mirrorDir(ctx.user, project);
    await this.git(ctx, mirror, "worktree", "remove", "--force", tree).catch(
      () => this.runner.asJobsUser(ctx.user, "rm", "-rf", "--", tree),
    );
    await this.git(ctx, mirror, "worktree", "prune").catch(() => "");
  }

  /**
   * Remove the project's read trees no run holds and no active or persistent
   * workspace's `./src` points at. Unheld one-shot `job-*` directories and
   * idle `chat-*` directories past `runners:idleTimeout` do not pin trees.
   */
  public async cleanTrees(
    ctx: GitContext,
    project: string,
    options: { now?: number } = {},
  ): Promise<string[]> {
    const now = options.now ?? this.dateTime.nowMillis();
    const chatTtl =
      parseDuration(this.config.current.runners.idleTimeout) ?? 30 * 60_000;
    const trees = list(this.treesDir(ctx.user, project));
    const pointed = new Set<string>();
    const projectDir = join(this.runner.base(ctx.user), project);
    for (const entry of list(projectDir)) {
      const entryDir = join(projectDir, entry);
      const target = readLink(join(entryDir, SRC_LINK));
      if (!target) continue;
      if (!this.locks.held(workspaceKey(project, entry))) {
        if (isOneShotWorkspace(entry)) continue;
        if (isChatWorkspace(entry) && now - mtimeMillis(entryDir) >= chatTtl) {
          continue;
        }
      }
      pointed.add(basename(target));
    }
    const removed: string[] = [];
    const unlock = this.locks.tryMutex(mirrorKey(project));
    if (!unlock) return removed;
    try {
      for (const sha of trees) {
        if (!COMMIT_PATTERN.test(sha) || pointed.has(sha)) continue;
        const release = this.locks.tryExclusive(treeKey(project, sha));
        if (!release) continue;
        try {
          await this.removeTree(
            ctx,
            project,
            join(this.treesDir(ctx.user, project), sha),
          );
          removed.push(`${project}/${TREES}/${sha}`);
        } finally {
          release();
        }
      }
    } finally {
      unlock();
    }
    return removed;
  }

  /**
   * A write job's worktree, its workspace held alone: it continues the
   * remote branch when there is one, or starts the branch from the source's
   * ref. A local branch an earlier worktree left is deleted first: what
   * counts is what was pushed. A source that resumes runs in the worktree a
   * job kept on its branch, as that job left it.
   */
  protected async prepareWrite(
    ctx: GitContext,
    spec: JobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    const project = spec.project!;
    const workspace = spec.workspace!;
    const source = spec.source!;
    const branch = source.branch!;
    const release = this.locks.tryExclusive(workspaceKey(project, workspace));
    if (!release) {
      throw new BusyError(
        `a job runs in the workspace ${project}/${workspace}`,
      );
    }
    const dir = join(this.runner.base(ctx.user), project, workspace);
    const finish = async () => {
      try {
        return await this.finishWrite(
          ctx,
          project,
          workspace,
          dir,
          branch,
          log,
        );
      } finally {
        release();
      }
    };
    try {
      if (source.resume) {
        const start = await this.keptWorktree(ctx, project, dir, branch);
        if (start) {
          await this.runner
            .asJobsUser(ctx.user, "touch", "--", dir)
            .catch(() => {});
          log.step(
            `worktree ${project}/${workspace} on ${branch}, resumed as the last job kept it`,
          );
          const status = await this.git(
            ctx,
            dir,
            "status",
            "--porcelain",
          ).catch(() => "");
          if (status)
            log.step(
              `${status.split("\n").length} uncommitted change(s) found`,
            );
          return { dir, commit: start, release: finish };
        }
      }
      await this.refuseOccupied(project, workspace, dir);
      const base = await this.prepareMirror(ctx, spec, log);
      const mirror = this.mirrorDir(ctx.user, project);
      await this.git(ctx, mirror, "check-ref-format", "--branch", branch).catch(
        (error) => {
          throw new AlephaError(
            `"${branch}" is not a branch name git takes: ${error.message}`,
          );
        },
      );
      const unlock = await this.locks.mutex(mirrorKey(project), ctx.signal);
      let start = base;
      let continued = false;
      try {
        const remote = await this.git(
          ctx,
          mirror,
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/remotes/origin/${branch}^{commit}`,
        ).catch(() => "");
        if (COMMIT_PATTERN.test(remote)) {
          start = remote;
          continued = true;
        }
        await this.git(ctx, mirror, "worktree", "prune").catch(() => "");
        const local = await this.git(
          ctx,
          mirror,
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/heads/${branch}`,
        ).catch(() => "");
        if (local) {
          await this.git(ctx, mirror, "branch", "-D", "--", branch).catch(
            (error) => {
              throw new AlephaError(
                `the branch ${branch} is checked out elsewhere on this host: ${error.message}`,
              );
            },
          );
        }
        await this.runner.asJobsUser(
          ctx.user,
          "mkdir",
          "-p",
          "-m",
          "700",
          "--",
          dirname(dir),
        );
        await this.git(
          ctx,
          mirror,
          "worktree",
          "add",
          "--quiet",
          "--no-track",
          "-b",
          branch,
          dir,
          start,
        ).catch((error) => {
          throw new AlephaError(
            `could not make the worktree of ${branch}: ${error.message}`,
          );
        });
      } finally {
        unlock();
      }
      if (continued) {
        await this.git(
          ctx,
          dir,
          "branch",
          `--set-upstream-to=origin/${branch}`,
        ).catch(() => "");
        log.step(
          `worktree ${project}/${workspace} on ${branch}, continuing origin/${branch} at ${shortSha(start)}`,
        );
      } else {
        await this.git(
          ctx,
          dir,
          "config",
          "push.autoSetupRemote",
          "true",
        ).catch(() => "");
        log.step(
          `worktree ${project}/${workspace} on new branch ${branch} from ${shortSha(start)}`,
        );
      }
      return { dir, commit: start, release: finish };
    } catch (error) {
      release();
      throw error;
    }
  }

  /** The commit a kept worktree of the project's mirror on `branch` is at. */
  protected async keptWorktree(
    ctx: GitContext,
    project: string,
    dir: string,
    branch: string,
  ) {
    if (!isFile(join(dir, ".git"))) return undefined;
    try {
      const common = await this.git(
        ctx,
        dir,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      );
      if (
        realpathSync(common) !== realpathSync(this.mirrorDir(ctx.user, project))
      )
        return undefined;
      const head = await this.git(
        ctx,
        dir,
        "symbolic-ref",
        "--quiet",
        "--short",
        "HEAD",
      );
      if (head !== branch) return undefined;
      const sha = await this.git(
        ctx,
        dir,
        "rev-parse",
        "--verify",
        "HEAD^{commit}",
      );
      return COMMIT_PATTERN.test(sha) ? sha : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Refuse a write job's workspace when something is in it: a worktree kept
   * with work not pushed, or anything else. Bay never deletes work it
   * cannot tell was delivered. An empty directory is removed.
   */
  protected async refuseOccupied(
    project: string,
    workspace: string,
    dir: string,
  ): Promise<void> {
    let entries: string[];
    try {
      if (!lstatSync(dir).isDirectory())
        throw new AlephaError(`${dir} is not a directory`);
      entries = readdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (entries.length === 0) {
      rmdirSync(dir);
      return;
    }
    const rm = `bay runners workspace rm ${project}/${workspace}`;
    if (isFile(join(dir, ".git"))) {
      throw new AlephaError(
        `the worktree ${project}/${workspace} was kept with work not pushed: push it from there, or remove it (${rm})`,
      );
    }
    throw new AlephaError(
      `the workspace ${project}/${workspace} holds files a write job would run over: remove it once nothing in it is needed (${rm})`,
    );
  }

  /**
   * End a write job's worktree, whatever the job's status: removed when
   * every commit is pushed and the tree is clean, kept otherwise, with the
   * sentence that says so answered for the outcome's warning.
   */
  public async finishWrite(
    ctx: GitContext,
    project: string,
    workspace: string,
    dir: string,
    branch: string,
    log: JobLog,
  ): Promise<string | undefined> {
    const keep = (why: string) => {
      const warning = `kept ${project}/${workspace}, ${why}`;
      log.step(warning);
      return warning;
    };
    const mirror = this.mirrorDir(ctx.user, project);
    const currentBranch = await this.git(
      ctx,
      dir,
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ).catch(() => "");
    await this.git(
      ctx,
      mirror,
      "fetch",
      "--quiet",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ).catch(() => "");
    if (currentBranch && currentBranch !== branch) {
      await this.git(
        ctx,
        mirror,
        "fetch",
        "--quiet",
        "origin",
        `+refs/heads/${currentBranch}:refs/remotes/origin/${currentBranch}`,
      ).catch(() => "");
    }
    let status: string;
    let unpushed: string;
    try {
      status = await this.git(ctx, dir, "status", "--porcelain");
    } catch (error) {
      return keep(`its state could not be read: ${(error as Error).message}`);
    }
    try {
      const remote = await this.git(
        ctx,
        mirror,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}`,
      ).catch(() => "");
      unpushed = remote
        ? await this.git(
            ctx,
            dir,
            "rev-list",
            "--count",
            `refs/remotes/origin/${branch}..HEAD`,
          )
        : "";
      if (!remote || unpushed !== "0") {
        unpushed = await this.git(
          ctx,
          dir,
          "rev-list",
          "--count",
          "HEAD",
          "--not",
          "--remotes=origin",
        );
      }
    } catch (error) {
      return keep(`its commits could not be read: ${(error as Error).message}`);
    }
    if (unpushed !== "0" || status) {
      const why: string[] = [];
      if (unpushed !== "0") why.push(`${unpushed} unpushed commit(s)`);
      if (status)
        why.push(`${status.split("\n").length} uncommitted change(s)`);
      return keep(why.join(" and "));
    }
    const unlock = await this.locks.mutex(mirrorKey(project));
    try {
      await this.git(ctx, mirror, "worktree", "remove", "--force", dir);
    } catch (error) {
      unlock();
      return keep(`it could not be removed: ${(error as Error).message}`);
    }
    await this.git(ctx, mirror, "branch", "-D", "--", branch).catch(() => "");
    if (currentBranch && currentBranch !== branch) {
      await this.git(ctx, mirror, "branch", "-D", "--", currentBranch).catch(
        () => "",
      );
    }
    await this.git(ctx, mirror, "worktree", "prune").catch(() => "");
    unlock();
    log.step(`worktree ${project}/${workspace} removed, its work pushed`);
    return undefined;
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
    const slug = GITHUB_SLUG.exec(source.repository ?? "");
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
        `could not read pull request #${number} of ${repo}: ${cut(view.stderr.trim(), 300)}`,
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

  /** Every workspace, mirror and read tree under the jobs base. */
  public list(user: JobsUser): JobWorkspace[] {
    const base = this.runner.base(user);
    const out: JobWorkspace[] = [];
    for (const project of list(base)) {
      if (!NAME_PATTERN.test(project)) continue;
      for (const name of list(join(base, project))) {
        const path = join(base, project, name);
        if (name === TREES) {
          for (const sha of list(path)) {
            if (COMMIT_PATTERN.test(sha)) {
              out.push({
                project,
                name: `${TREES}/${sha}`,
                kind: "tree",
                modified: mtime(join(path, sha)),
              });
            }
          }
          continue;
        }
        if (name !== MIRROR && !NAME_PATTERN.test(name)) continue;
        if (!isDir(path)) continue;
        let kind: JobWorkspace["kind"] =
          name === MIRROR ? "mirror" : "workspace";
        if (kind === "workspace" && isFile(join(path, ".git"))) {
          kind = this.locks.held(workspaceKey(project, name))
            ? "worktree"
            : "kept";
        }
        out.push({ project, name, kind, modified: mtime(path) });
      }
    }
    return out.sort(
      (a, b) =>
        a.project.localeCompare(b.project) || a.name.localeCompare(b.name),
    );
  }

  /**
   * Delete one workspace, or every one of a project (its mirror and trees
   * included) when `workspace` is not given. Refused while a job holds one;
   * deleted as the jobs user. A workspace already gone is not an error.
   */
  public async remove(
    user: JobsUser,
    project: string,
    workspace?: string,
  ): Promise<number> {
    if (
      !NAME_PATTERN.test(project) ||
      (workspace !== undefined && !NAME_PATTERN.test(workspace))
    ) {
      throw new AlephaError(
        `"${[project, workspace].filter(Boolean).join("/")}" is not a workspace this bay names`,
      );
    }
    const names = workspace
      ? [workspace]
      : this.list(user)
          .filter(
            (w) =>
              w.project === project && w.kind !== "mirror" && w.kind !== "tree",
          )
          .map((w) => w.name);
    const releases: Array<() => void> = [];
    try {
      for (const name of names) {
        const release = this.locks.tryExclusive(workspaceKey(project, name));
        if (!release)
          throw new BusyError(`a job runs in the workspace ${project}/${name}`);
        releases.push(release);
      }
      if (!workspace) {
        const unlock = this.locks.tryMutex(mirrorKey(project));
        if (!unlock)
          throw new BusyError(
            `a job is updating the mirror of ${project}: try again in a moment`,
          );
        releases.push(unlock);
        const held = list(this.treesDir(user, project)).find((sha) =>
          this.locks.held(treeKey(project, sha)),
        );
        if (held)
          throw new BusyError(`a job reads ${project} at ${shortSha(held)}`);
        this.fetchedAt.delete(project);
      }
      let removed = 0;
      const base = this.runner.base(user);
      for (const name of names) {
        const path = join(base, project, name);
        if (!exists(path)) continue;
        await this.runner.asJobsUser(user, "rm", "-rf", "--", path);
        removed++;
      }
      if (!workspace && exists(join(base, project))) {
        await this.runner
          .asJobsUser(user, "chmod", "-R", "--", "u+w", join(base, project))
          .catch(() => {});
        await this.runner.asJobsUser(
          user,
          "rm",
          "-rf",
          "--",
          join(base, project),
        );
      } else if (workspace && removed > 0) {
        await this.git(
          { user },
          this.mirrorDir(user, project),
          "worktree",
          "prune",
        ).catch(() => "");
      }
      return removed;
    } finally {
      for (const release of releases.toReversed()) release();
    }
  }

  /**
   * Garbage-collect stale workspaces across every project under the jobs base:
   * finished one-shot `job-*` read dirs left on disk, idle `chat-*` read dirs
   * past `runners:workspaceTtl`, kept `job-*` write worktrees merged into the
   * default branch or past `runners:workspaceTtl`, and unreferenced `.trees/`.
   * Active (locked) workspaces and persistent named worktrees are untouched.
   */
  public async gc(
    user: JobsUser,
    options: WorkspaceGcOptions = {},
  ): Promise<WorkspaceGcResult> {
    const base = this.runner.base(user);
    const result: WorkspaceGcResult = { workspaces: [], trees: [] };
    for (const project of list(base)) {
      if (!NAME_PATTERN.test(project)) continue;
      if (!isDir(join(base, project))) continue;
      const part = await this.gcProject({ user }, project, options);
      result.workspaces.push(...part.workspaces);
      result.trees.push(...part.trees);
    }
    return result;
  }

  /** Garbage-collect stale workspaces and read trees for one project. */
  public async gcProject(
    ctx: GitContext,
    project: string,
    options: WorkspaceGcOptions = {},
  ): Promise<WorkspaceGcResult> {
    const now = options.now ?? this.dateTime.nowMillis();
    const ttlMs =
      options.ttlMs ??
      parseDuration(this.config.current.runners.workspaceTtl) ??
      7 * 86_400_000;
    const projectDir = join(this.runner.base(ctx.user), project);
    const mirror = this.mirrorDir(ctx.user, project);
    const hasMirror = exists(join(mirror, "HEAD"));
    const defaultCommit = hasMirror
      ? (await this.git(
          ctx,
          mirror,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/remotes/origin/HEAD^{commit}",
        ).catch(() => "")) ||
        (await this.git(
          ctx,
          mirror,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/remotes/origin/main^{commit}",
        ).catch(() => ""))
      : "";

    const removedWorkspaces: string[] = [];
    for (const name of list(projectDir)) {
      if (name === MIRROR || name === TREES || !NAME_PATTERN.test(name)) {
        continue;
      }
      const dir = join(projectDir, name);
      if (!isDir(dir)) continue;
      if (this.locks.held(workspaceKey(project, name))) continue;

      const isWorktree = isFile(join(dir, ".git"));
      if (!isWorktree) {
        const hasSrc = readLink(join(dir, SRC_LINK)) !== undefined;
        if (!hasSrc) continue;
        const staleRead =
          isOneShotWorkspace(name) ||
          (isChatWorkspace(name) &&
            ttlMs > 0 &&
            now - mtimeMillis(dir) >= ttlMs);
        if (!staleRead) continue;
        const release = this.locks.tryExclusive(workspaceKey(project, name));
        if (!release) continue;
        try {
          await this.runner
            .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
            .catch(() => {});
          if (!exists(dir)) {
            removedWorkspaces.push(`${project}/${name}`);
          }
        } finally {
          release();
        }
        continue;
      }

      if (!isOneShotWorkspace(name)) continue;
      const release = this.locks.tryExclusive(workspaceKey(project, name));
      if (!release) continue;
      try {
        const pastTtl = ttlMs > 0 && now - mtimeMillis(dir) >= ttlMs;
        let prune = pastTtl;
        if (!prune && defaultCommit) {
          const head = await this.git(
            ctx,
            dir,
            "rev-parse",
            "--verify",
            "--quiet",
            "HEAD^{commit}",
          ).catch(() => "");
          if (COMMIT_PATTERN.test(head)) {
            const merged = await this.git(
              ctx,
              mirror,
              "merge-base",
              "--is-ancestor",
              head,
              defaultCommit,
            )
              .then(() => true)
              .catch(() => false);
            if (merged) {
              const status = await this.git(
                ctx,
                dir,
                "status",
                "--porcelain",
              ).catch(() => undefined);
              if (status !== undefined && !hasTrackedChanges(status)) {
                prune = true;
              }
            }
          }
        }
        if (!prune) continue;
        const branch = await this.git(
          ctx,
          dir,
          "symbolic-ref",
          "--quiet",
          "--short",
          "HEAD",
        ).catch(() => "");
        const unlock = this.locks.tryMutex(mirrorKey(project));
        if (!unlock) continue;
        try {
          await this.git(
            ctx,
            mirror,
            "worktree",
            "remove",
            "--force",
            dir,
          ).catch(async () => {
            await this.runner
              .asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", dir)
              .catch(() => {});
            await this.runner
              .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
              .catch(() => {});
          });
          if (branch) {
            await this.git(ctx, mirror, "branch", "-D", "--", branch).catch(
              () => "",
            );
          }
          const jobBranch = `lore/${name}`;
          if (jobBranch !== branch) {
            await this.git(ctx, mirror, "branch", "-D", "--", jobBranch).catch(
              () => "",
            );
          }
          await this.git(ctx, mirror, "worktree", "prune").catch(() => "");
          if (!exists(dir)) {
            removedWorkspaces.push(`${project}/${name}`);
          }
        } finally {
          unlock();
        }
      } finally {
        release();
      }
    }

    const removedTrees = await this.cleanTrees(ctx, project, { now }).catch(
      () => [] as string[],
    );
    return { workspaces: removedWorkspaces, trees: removedTrees };
  }
}

export const workspaceKey = (project: string, workspace: string) =>
  `workspace:${project}/${workspace}`;
const mirrorKey = (project: string) => `mirror:${project}`;
const treeKey = (project: string, sha: string) => `tree:${project}/${sha}`;

export const shortSha = (sha: string): string =>
  sha ? (sha.length > 12 ? sha.slice(0, 12) : sha) : "(no default branch)";

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

const isDir = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

const mtime = (path: string): string => {
  try {
    return lstatSync(path).mtime.toISOString();
  } catch {
    return "";
  }
};

const mtimeMillis = (
  path: string,
  fallback = Number.POSITIVE_INFINITY,
): number => {
  try {
    return lstatSync(path).mtimeMs;
  } catch {
    return fallback;
  }
};

const isOneShotWorkspace = (name: string): boolean => name.startsWith("job-");
const isChatWorkspace = (name: string): boolean => name.startsWith("chat-");

const hasTrackedChanges = (porcelain: string): boolean =>
  porcelain
    .split("\n")
    .some((line) => line.length > 0 && !line.startsWith("?? "));

const readLink = (path: string): string | undefined => {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
};
