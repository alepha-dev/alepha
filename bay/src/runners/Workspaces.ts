import { lstatSync, readdirSync, realpathSync, rmdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { AlephaError, $inject } from "alepha";

import { BusyError } from "../errors/BayErrors.ts";
import {
  type AgentJobSpec,
  type CheckJobSpec,
  type CiJobSpec,
  COMMIT_PATTERN,
  type JobSpec,
  laneOf,
} from "../helpers/jobSpec.ts";
import {
  GitCli,
  type GitContext,
  type JobWorkspace,
  type PreparedSource,
  type WorkspaceGcOptions,
  type WorkspaceGcResult,
} from "./GitCli.ts";
import type { JobLog } from "./JobLog.ts";
import { type JobsUser, ProcessRunner } from "./ProcessRunner.ts";
import { type PushedBranch, PushedBranches } from "./PushedBranches.ts";
import { WorkspaceCleaner } from "./WorkspaceCleaner.ts";
import { WorkspaceLocks } from "./WorkspaceLocks.ts";

export type {
  GitContext,
  JobWorkspace,
  PreparedSource,
  WorkspaceGcOptions,
  WorkspaceGcResult,
};

/**
 * A job's code, prepared before its agent starts, from one mirror of the
 * project's repository; the agent never clones.
 *
 *   - `<base>/<project>/.mirror`: a bare clone, fetched at most every
 *     `runners:fetchTtlSeconds` unless a ref is unknown;
 *   - a read job: the commit's tree under `.trees/<sha>`, made once and
 *     read-only, shared by every reader, and `./src` in the workspace
 *     pointing at it (moved only while no run holds the workspace). A
 *     source with a `setup` reads `.trees/<sha>-<hash of the setup>`,
 *     shared by the readers with that same setup;
 *   - a write job: a `git worktree` at `<base>/<project>/<workspace>` on its
 *     branch, held alone, removed once every commit is pushed and the tree
 *     is clean, kept (and said so) otherwise. A workspace holding something
 *     else is refused, never run over.
 *
 * Every git call and every file change there runs as the jobs user.
 */
export class Workspaces {
  /**
   * How long `lore.json`'s setup may run before its group is killed.
   */
  public static readonly SETUP_TIMEOUT_MS = 30 * 60_000;

  protected readonly runner = $inject(ProcessRunner);
  protected readonly locks = $inject(WorkspaceLocks);
  protected readonly gitCli = $inject(GitCli);
  protected readonly cleaner = $inject(WorkspaceCleaner);
  protected readonly pushed = $inject(PushedBranches);

  public mirrorDir(user: JobsUser, project: string): string {
    return this.gitCli.mirrorDir(user, project);
  }

  public treesDir(user: JobsUser, project: string): string {
    return this.gitCli.treesDir(user, project);
  }

  public git(ctx: GitContext, dir: string, ...args: string[]): Promise<string> {
    return this.gitCli.git(ctx, dir, ...args);
  }

  public syncMirror(
    ctx: GitContext,
    project: string,
    repository: string,
    force: boolean,
    log: JobLog,
  ): Promise<void> {
    return this.gitCli.syncMirror(ctx, project, repository, force, log);
  }

  public resolveRef(
    ctx: GitContext,
    dir: string,
    ref?: string,
  ): Promise<string> {
    return this.gitCli.resolveRef(ctx, dir, ref);
  }

  public prepareMirror(
    ctx: GitContext,
    spec: JobSpec,
    log: JobLog,
  ): Promise<string> {
    return this.gitCli.prepareMirror(ctx, spec, log);
  }

  public resolveRefName(
    ctx: GitContext,
    dir: string,
    ref?: string,
  ): Promise<string | undefined> {
    return this.gitCli.resolveRefName(ctx, dir, ref);
  }

  public checkPullRequest(ctx: GitContext, spec: JobSpec): Promise<void> {
    return this.gitCli.checkPullRequest(ctx, spec);
  }

  public cleanTrees(
    ctx: GitContext,
    project: string,
    options: { now?: number } = {},
  ): Promise<string[]> {
    return this.cleaner.cleanTrees(ctx, project, options);
  }

  public list(user: JobsUser): JobWorkspace[] {
    return this.cleaner.list(user);
  }

  public remove(
    user: JobsUser,
    project: string,
    workspace?: string,
  ): Promise<number> {
    return this.cleaner.remove(user, project, workspace);
  }

  public gc(
    user: JobsUser,
    options: WorkspaceGcOptions = {},
  ): Promise<WorkspaceGcResult> {
    return this.cleaner.gc(user, options);
  }

  public gcProject(
    ctx: GitContext,
    project: string,
    options: WorkspaceGcOptions = {},
  ): Promise<WorkspaceGcResult> {
    return this.cleaner.gcProject(ctx, project, options);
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
    if (spec.kind === "ci") {
      throw new AlephaError('Use Workspaces.prepareCi for kind "ci" jobs');
    }
    await this.gitCli.checkPullRequest(ctx, spec);
    const project = spec.project!;
    const workspace = spec.workspace!;
    switch (spec.source?.mode) {
      case "read":
        return this.prepareRead(ctx, spec, log);
      case "write":
        return this.prepareWrite(ctx, spec, log);
    }
    const release = this.locks.tryExclusive(
      GitCli.workspaceKey(project, workspace),
    );
    if (!release) {
      throw new BusyError(
        `a job runs in the workspace ${project}/${workspace}`,
      );
    }
    try {
      const dir = await this.workspaceDir(ctx.user, project, workspace);
      const link = join(dir, GitCli.SRC_LINK);
      if (GitCli.readLink(link) !== undefined) {
        await this.runner.asJobsUser(ctx.user, "rm", "-f", "--", link);
        await this.cleaner.cleanTrees(ctx, project).catch(() => {});
      }
      log.step(`workspace ${project}/${workspace} ready`);
      return { dir, release: async () => void release() };
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * Prepare a writable ephemeral checkout for a CI job (#Q5505) at
   * `<base>/<project>/ci-<jobId>/<repository>`. `alepha build` names the app
   * after the last folder (#Q6059), and a name holding the job's id would
   * change at every run. `repoSlug` first: the repository's own name stays
   * when its Lore project, and so its URL, is renamed. The whole `ci-<jobId>`
   * is unconditionally removed in `release()`.
   *
   * The checkout has its own refs and the mirror is fetched for every job,
   * whatever its age: a pipeline reads the remote's tags as they are, never
   * one an earlier job made and did not push, nor a list missing the one it
   * just pushed (#Q6098).
   */
  public async prepareCi(
    ctx: GitContext,
    jobId: string,
    spec: CiJobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    const project = spec.project;
    const workspace = `ci-${jobId}`;
    const repository = spec.source.repository!;
    const { dir: mirror, key: mirrorKey } =
      await this.gitCli.resolveCiMirrorDir(
        ctx,
        project,
        repository,
        spec.repoSlug,
      );
    await this.gitCli.syncMirrorAt(
      ctx,
      mirror,
      mirrorKey,
      repository,
      true,
      log,
    );
    const sha = await this.gitCli.resolveRef(ctx, mirror, spec.source.ref);
    const ref = await this.gitCli.resolveRefName(ctx, mirror, spec.source.ref);
    log.step(`${spec.source.ref || "the default branch"} is ${sha}`);

    const releaseLock = this.locks.tryExclusive(
      GitCli.workspaceKey(project, workspace),
    );
    if (!releaseLock) {
      throw new BusyError(
        `a job runs in the workspace ${project}/${workspace}`,
      );
    }
    const projectDir = join(this.runner.base(ctx.user), project);
    const jobDir = join(projectDir, workspace);
    const dir = join(
      jobDir,
      GitCli.repositoryName(spec.repoSlug ?? "") ??
        GitCli.repositoryName(repository) ??
        project,
    );
    const removeJobDir = async () => {
      if (!GitCli.pathExists(jobDir)) return;
      await this.runner
        .asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", jobDir)
        .catch(() => {});
      await this.runner
        .asJobsUser(ctx.user, "rm", "-rf", "--", jobDir)
        .catch(() => {});
    };
    try {
      await removeJobDir();
      await this.runner.asJobsUser(
        ctx.user,
        "mkdir",
        "-p",
        "-m",
        "700",
        "--",
        projectDir,
        jobDir,
      );
      await this.gitCli.checkoutApart(ctx, mirror, dir, repository, sha);
      log.step(
        `ci checkout ${project}/${workspace} ready at ${GitCli.shortSha(sha)}`,
      );
      return {
        dir,
        commit: sha,
        ...(ref ? { ref } : {}),
        release: async () => {
          try {
            await removeJobDir();
          } finally {
            releaseLock();
          }
          return undefined;
        },
      };
    } catch (error) {
      await removeJobDir();
      releaseLock();
      throw error;
    }
  }

  /**
   * A read job: the commit's tree made once (a detached worktree of the
   * mirror, made read-only by the jobs user), held, and the workspace held
   * shared with `./src` on it.
   */
  protected async prepareRead(
    ctx: GitContext,
    spec: AgentJobSpec | CheckJobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    const project = spec.project!;
    const workspace = spec.workspace!;
    const dir = await this.workspaceDir(ctx.user, project, workspace);
    const sha = await this.gitCli.prepareMirror(ctx, spec, log);
    const ref = await this.gitCli.resolveRefName(
      ctx,
      this.gitCli.mirrorDir(ctx.user, project),
      spec.source?.ref,
    );
    const { tree, release: releaseTree } = await this.ensureTree(
      ctx,
      project,
      sha,
      spec.source?.setup ? { setup: spec.source.setup, log } : undefined,
    );
    const link = join(dir, GitCli.SRC_LINK);
    const points = () => GitCli.readLink(link) === tree;
    const releaseWorkspace = await this.locks.tryShared(
      GitCli.workspaceKey(project, workspace),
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
        `the workspace ${project}/${workspace} reads ${GitCli.shortSha(basename(GitCli.readLink(link) ?? ""))} for a running job: this read of ${GitCli.shortSha(sha)} waits for it to end`,
      );
    }
    log.step(
      `workspace ${project}/${workspace} ready, ./src read-only at ${GitCli.shortSha(sha)}`,
    );
    return {
      dir,
      commit: sha,
      ...(ref ? { ref } : {}),
      release: async () => {
        releaseWorkspace();
        releaseTree();
        if (GitCli.isOneShotWorkspace(workspace)) {
          const exclusive = this.locks.tryExclusive(
            GitCli.workspaceKey(project, workspace),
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
        await this.cleaner.cleanTrees(ctx, project).catch(() => {});
        return undefined;
      },
    };
  }

  protected async ensureTree(
    ctx: GitContext,
    project: string,
    sha: string,
    setup?: { setup: string; log: JobLog },
  ) {
    const unlock = await this.locks.mutex(
      GitCli.mirrorKey(project),
      ctx.signal,
    );
    try {
      const name = GitCli.treeName(sha, setup?.setup);
      const tree = join(this.gitCli.treesDir(ctx.user, project), name);
      const head = await this.gitCli
        .git(ctx, tree, "rev-parse", "HEAD")
        .catch(() => "");
      // Read-only comes last: a tree still writable is one whose setup a
      // stopped Bay never saw end.
      if (head !== sha || (setup && !GitCli.isReadOnly(tree))) {
        if (GitCli.pathExists(tree))
          await this.cleaner.removeTree(ctx, project, tree);
        await this.runner.asJobsUser(
          ctx.user,
          "mkdir",
          "-p",
          "-m",
          "700",
          "--",
          this.gitCli.treesDir(ctx.user, project),
        );
        await this.gitCli.git(
          ctx,
          this.gitCli.mirrorDir(ctx.user, project),
          "worktree",
          "add",
          "--quiet",
          "--detach",
          tree,
          sha,
        );
        // `lore.json`'s setup, once per tree, shared by every reader of the
        // commit with that setup (#Q6074): before the tree is made read-only (#Q5851). A
        // failing setup leaves no half-made tree behind.
        if (setup) {
          try {
            await this.runSetup(ctx, tree, setup.setup, setup.log);
          } catch (error) {
            await this.cleaner.removeTree(ctx, project, tree).catch(() => {});
            throw error;
          }
        }
        await this.runner.asJobsUser(
          ctx.user,
          "chmod",
          "-R",
          "--",
          "a-w",
          tree,
        );
      }
      const release = await this.locks.tryShared(GitCli.treeKey(project, name));
      if (!release) throw new BusyError(`the tree of ${sha} is being removed`);
      return { tree, release };
    } finally {
      unlock();
    }
  }

  /**
   * A write job's worktree, its workspace held alone: it continues the
   * remote branch when there is one, or starts the branch from the source's
   * ref. A local branch an earlier worktree left is deleted first: what
   * counts is what was pushed. A source that resumes runs in the worktree a
   * job kept on its branch, as that job left it. A disposable source's
   * workspace is emptied instead of refused (#Q5748): its content is always
   * rebuilt, so a kept worktree it cannot resume holds nothing to keep.
   *
   * A chat that writes (#Q6476) resumes its worktree wherever its `HEAD` is,
   * and starts a new one from the branch it last pushed while that work has
   * not landed.
   */
  protected async prepareWrite(
    ctx: GitContext,
    spec: AgentJobSpec | CheckJobSpec,
    log: JobLog,
  ): Promise<PreparedSource> {
    const project = spec.project!;
    const workspace = spec.workspace!;
    const source = spec.source!;
    const branch = source.branch!;
    const isChat = laneOf(spec) === "chat";
    const release = this.locks.tryExclusive(
      GitCli.workspaceKey(project, workspace),
    );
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
          isChat,
        );
      } finally {
        release();
      }
    };
    try {
      if (source.resume) {
        const kept = await this.keptWorktree(ctx, project, dir);
        if (kept && (isChat || kept.branch === branch)) {
          const start = kept.commit;
          await this.runner
            .asJobsUser(ctx.user, "touch", "--", dir)
            .catch(() => {});
          log.step(
            `worktree ${project}/${workspace} on ${kept.branch || `a detached HEAD at ${GitCli.shortSha(start)}`}, resumed as the last job kept it`,
          );
          const status = await this.gitCli
            .git(ctx, dir, "status", "--porcelain")
            .catch(() => "");
          if (status)
            log.step(
              `${status.split("\n").length} uncommitted change(s) found`,
            );
          if (source.setup) {
            try {
              await this.runSetup(ctx, dir, source.setup, log);
            } catch (error) {
              // What the chat left may be what breaks it, a lockfile out of
              // date or in conflict: failed here, no message of its member
              // would ever reach the worktree again (#Q6476).
              if (!isChat || ctx.signal?.aborted) throw error;
              log.step(
                `${(error as Error).message}; the chat goes on in its worktree`,
              );
            }
          }
          return { dir, commit: start, release: finish };
        }
      }
      if (source.disposable) {
        await this.discardOccupied(ctx, project, workspace, dir, log);
      }
      await this.refuseOccupied(project, workspace, dir);
      let base = await this.gitCli.prepareMirror(ctx, spec, log);
      const mirror = this.gitCli.mirrorDir(ctx.user, project);
      const delivered =
        isChat && (await this.pushed.has(ctx, project, workspace));
      if (delivered) {
        // Whether the chat's own work landed is read from the remote as it
        // is now, not as a fetch of a few minutes ago saw it.
        await this.gitCli.syncMirror(
          ctx,
          project,
          source.repository!,
          true,
          log,
        );
        base = await this.gitCli.resolveRef(ctx, mirror, source.ref);
      }
      await this.gitCli
        .git(ctx, mirror, "check-ref-format", "--branch", branch)
        .catch((error) => {
          throw new AlephaError(
            `"${branch}" is not a branch name git takes: ${error.message}`,
          );
        });
      const unlock = await this.locks.mutex(
        GitCli.mirrorKey(project),
        ctx.signal,
      );
      let start = base;
      let continued = false;
      let onBranch = branch;
      try {
        const remote = await this.gitCli
          .git(
            ctx,
            mirror,
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/remotes/origin/${branch}^{commit}`,
          )
          .catch(() => "");
        if (COMMIT_PATTERN.test(remote)) {
          start = remote;
          continued = true;
        }
        const pending = delivered
          ? await this.pushed.pending(ctx, project, workspace, base)
          : undefined;
        if (pending && !continued) start = pending.commit;
        await this.gitCli.git(ctx, mirror, "worktree", "prune").catch(() => "");
        const local = await this.gitCli
          .git(
            ctx,
            mirror,
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/heads/${branch}`,
          )
          .catch(() => "");
        if (local) {
          await this.detachIdleChat(ctx, project, mirror, branch, log);
          await this.gitCli
            .git(ctx, mirror, "branch", "-D", "--", branch)
            .catch((error) => {
              throw new AlephaError(
                `the branch ${branch} is checked out elsewhere on this host: ${error.message}`,
              );
            });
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
        if (
          pending &&
          !continued &&
          (await this.addPushedWorktree(ctx, mirror, dir, pending))
        ) {
          onBranch = pending.branch;
          continued = true;
        } else {
          await this.gitCli
            .git(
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
            )
            .catch((error) => {
              throw new AlephaError(
                `could not make the worktree of ${branch}: ${error.message}`,
              );
            });
        }
      } finally {
        unlock();
      }
      if (continued) {
        await this.gitCli
          .git(ctx, dir, "branch", `--set-upstream-to=origin/${onBranch}`)
          .catch(() => "");
        log.step(
          `worktree ${project}/${workspace} on ${onBranch}, continuing origin/${onBranch} at ${GitCli.shortSha(start)}`,
        );
      } else {
        await this.gitCli
          .git(ctx, dir, "config", "push.autoSetupRemote", "true")
          .catch(() => "");
        log.step(
          `worktree ${project}/${workspace} on new branch ${branch} from ${GitCli.shortSha(start)}`,
        );
      }
      if (source.setup) await this.runSetup(ctx, dir, source.setup, log);
      return { dir, commit: start, release: finish };
    } catch (error) {
      release();
      throw error;
    }
  }

  /**
   * Take `branch` back from the kept worktree of a chat nobody works in: it
   * holds one for days, and an epic's build would be refused all that time.
   * The chat stays at the same commit, its changes untouched, on a detached
   * `HEAD` it resumes from. One a job runs in, or in the middle of a rebase,
   * keeps its branch, and the job is refused as before.
   */
  protected async detachIdleChat(
    ctx: GitContext,
    project: string,
    mirror: string,
    branch: string,
    log: JobLog,
  ): Promise<void> {
    const holder = await this.gitCli
      .git(
        ctx,
        mirror,
        "for-each-ref",
        "--format=%(worktreepath)",
        `refs/heads/${branch}`,
      )
      .catch(() => "");
    const name = basename(holder);
    if (!name.startsWith("chat-")) return;
    const release = this.locks.tryExclusive(GitCli.workspaceKey(project, name));
    if (!release) return;
    try {
      await this.gitCli.git(ctx, holder, "checkout", "--quiet", "--detach");
      log.step(`${branch} taken back from the idle ${project}/${name}`);
    } catch {
      // Refused below, with git's own reason.
    } finally {
      release();
    }
  }

  /**
   * Run `lore.json`'s `setup` in `dir` as the jobs user (#Q5851), its output
   * in the job's log; a non-zero exit fails the job before its agent runs.
   * Both its streams go to the log's stderr, beside Bay's own lines: Lore
   * reads an agent job's stdout as the agent's events, one JSON each, and
   * reports any other line (#Q6442).
   */
  protected async runSetup(
    ctx: GitContext,
    dir: string,
    setup: string,
    log: JobLog,
  ): Promise<void> {
    log.step(`setup: ${ProcessRunner.cut(setup, 200)}`);
    const out = await this.runner.run(ctx.user, "/bin/sh", ["-c", setup], {
      cwd: dir,
      env: this.runner.env(ctx.user),
      temp: ctx.temp,
      timeoutMs: Workspaces.SETUP_TIMEOUT_MS,
    });
    for (const text of [out.stdout, out.stderr]) {
      // Ended, so that the next line of the log starts one of its own.
      if (text) log.write("stderr", text.endsWith("\n") ? text : `${text}\n`);
    }
    if (out.code !== 0) {
      throw new AlephaError(
        `setup exited with status ${out.code ?? "killed"}: ${ProcessRunner.cut((out.stderr || out.stdout).trim().split("\n").slice(-5).join("\n"), 500)}`,
      );
    }
    log.startTail();
    log.step("setup done");
  }

  /**
   * The new worktree of a chat, on the branch it pushed and that has not
   * landed. False when another worktree holds that branch, or when the
   * mirror's own copy of it has commits never pushed: the chat then starts
   * its `scratch/` branch from the same commit.
   */
  protected async addPushedWorktree(
    ctx: GitContext,
    mirror: string,
    dir: string,
    { branch, commit }: PushedBranch,
  ): Promise<boolean> {
    const local = await this.gitCli
      .git(
        ctx,
        mirror,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      )
      .catch(() => "");
    try {
      if (local) {
        await this.gitCli.git(
          ctx,
          mirror,
          "merge-base",
          "--is-ancestor",
          local,
          commit,
        );
      }
      await this.gitCli.git(
        ctx,
        mirror,
        "worktree",
        "add",
        "--quiet",
        "--no-track",
        "-B",
        branch,
        dir,
        commit,
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The commit and the branch a kept worktree of the project's mirror is at,
   * with no branch when its `HEAD` is detached.
   */
  protected async keptWorktree(ctx: GitContext, project: string, dir: string) {
    if (!GitCli.isFile(join(dir, ".git"))) return undefined;
    try {
      const common = await this.gitCli.git(
        ctx,
        dir,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      );
      if (
        realpathSync(common) !==
        realpathSync(this.gitCli.mirrorDir(ctx.user, project))
      )
        return undefined;
      const branch = await this.gitCli
        .git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
        .catch(() => "");
      const sha = await this.gitCli.git(
        ctx,
        dir,
        "rev-parse",
        "--verify",
        "HEAD^{commit}",
      );
      return COMMIT_PATTERN.test(sha) ? { commit: sha, branch } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Empty a disposable source's workspace (#Q5748): a worktree a job kept
   * there, in a detached HEAD mid-rebase or on another branch, is removed
   * from the mirror, and anything else in the directory goes with it.
   * Only for a source that says so: every other write workspace is refused
   * by {@link refuseOccupied} when something is in it.
   */
  protected async discardOccupied(
    ctx: GitContext,
    project: string,
    workspace: string,
    dir: string,
    log: JobLog,
  ): Promise<void> {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    if (entries.length === 0) return;
    const unlock = await this.locks.mutex(
      GitCli.mirrorKey(project),
      ctx.signal,
    );
    try {
      await this.cleaner.removeTree(ctx, project, dir);
    } finally {
      unlock();
    }
    log.step(
      `workspace ${project}/${workspace} emptied: its source is disposable, and what was kept there could not be resumed`,
    );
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
    if (GitCli.isFile(join(dir, ".git"))) {
      throw new AlephaError(
        `the worktree ${project}/${workspace} was kept with work not pushed: push it from there, or remove it (${rm})`,
      );
    }
    throw new AlephaError(
      `the workspace ${project}/${workspace} holds files a write job would run over: remove it once nothing in it is needed (${rm})`,
    );
  }

  protected async isRebasing(ctx: GitContext, dir: string): Promise<boolean> {
    for (const state of ["rebase-merge", "rebase-apply"]) {
      const path = await this.gitCli
        .git(
          ctx,
          dir,
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          state,
        )
        .catch(() => "");
      if (path && GitCli.pathExists(path)) return true;
    }
    return false;
  }

  /**
   * End a write job's worktree, whatever the job's status: removed when
   * every commit is pushed and the tree is clean, kept otherwise, with the
   * sentence that says so answered for the outcome's warning. Keeping it
   * starts its `runners:workspaceTtl` over: the folder's own time does not
   * move with an edit deeper in the tree (#Q6478).
   *
   * A chat's worktree answers for every branch it was on, and for a rebase it
   * is in the middle of; work that landed as copies of its commits counts as
   * pushed. Its pushed branch is remembered for its next message.
   */
  public async finishWrite(
    ctx: GitContext,
    project: string,
    workspace: string,
    dir: string,
    branch: string,
    log: JobLog,
    isChat = false,
  ): Promise<string | undefined> {
    const keep = async (why: string) => {
      const warning = `kept ${project}/${workspace}, ${why}`;
      log.step(warning);
      await this.runner
        .asJobsUser(ctx.user, "touch", "--", dir)
        .catch(() => {});
      return warning;
    };
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    const currentBranch = await this.gitCli
      .git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
      .catch(() => "");
    await this.gitCli
      .git(
        ctx,
        mirror,
        "fetch",
        "--quiet",
        "origin",
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      )
      .catch(() => "");
    if (currentBranch && currentBranch !== branch) {
      await this.gitCli
        .git(
          ctx,
          mirror,
          "fetch",
          "--quiet",
          "origin",
          `+refs/heads/${currentBranch}:refs/remotes/origin/${currentBranch}`,
        )
        .catch(() => "");
    }
    let status: string;
    let unpushed: string;
    const visited = isChat ? await this.pushed.visited(ctx, dir) : [];
    try {
      status = await this.gitCli.git(ctx, dir, "status", "--porcelain");
    } catch (error) {
      return keep(`its state could not be read: ${(error as Error).message}`);
    }
    try {
      const remote = await this.gitCli
        .git(
          ctx,
          mirror,
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/remotes/origin/${branch}`,
        )
        .catch(() => "");
      unpushed = remote
        ? await this.gitCli.git(
            ctx,
            dir,
            "rev-list",
            "--count",
            `refs/remotes/origin/${branch}..HEAD`,
          )
        : "";
      if (!remote || unpushed !== "0") {
        unpushed = await this.gitCli.git(
          ctx,
          dir,
          "rev-list",
          "--count",
          "HEAD",
          "--not",
          "--remotes=origin",
        );
      }
      if (isChat) {
        unpushed = await this.pushed.unpushed(ctx, project, dir, visited);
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
    if (isChat && !currentBranch && (await this.isRebasing(ctx, dir))) {
      return keep("a rebase under way");
    }
    const unlock = await this.locks.mutex(GitCli.mirrorKey(project));
    if (isChat) await this.pushed.remember(ctx, project, workspace, dir);
    try {
      await this.gitCli.git(ctx, mirror, "worktree", "remove", "--force", dir);
    } catch (error) {
      unlock();
      return keep(`it could not be removed: ${(error as Error).message}`);
    }
    await this.gitCli
      .git(ctx, mirror, "branch", "-D", "--", branch)
      .catch(() => "");
    if (currentBranch && currentBranch !== branch) {
      await this.gitCli
        .git(ctx, mirror, "branch", "-D", "--", currentBranch)
        .catch(() => "");
    }
    for (const left of visited) {
      if (left === branch || left === currentBranch) continue;
      await this.gitCli
        .git(ctx, mirror, "branch", "-D", "--", left)
        .catch(() => "");
    }
    await this.gitCli.git(ctx, mirror, "worktree", "prune").catch(() => "");
    unlock();
    log.step(`worktree ${project}/${workspace} removed, its work pushed`);
    return undefined;
  }
}
