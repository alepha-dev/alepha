import { basename, join } from "node:path";

import { AlephaError, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BusyError } from "../errors/BayErrors.ts";
import { parseDuration } from "../helpers/duration.ts";
import { COMMIT_PATTERN, NAME_PATTERN } from "../helpers/jobSpec.ts";
import {
  GitCli,
  type GitContext,
  type JobWorkspace,
  type WorkspaceGcOptions,
  type WorkspaceGcResult,
} from "./GitCli.ts";
import { type JobsUser, ProcessRunner } from "./ProcessRunner.ts";
import { PushedBranches } from "./PushedBranches.ts";
import { WorkspaceLocks } from "./WorkspaceLocks.ts";

/**
 * Listing, explicit removal, read-tree pruning, and TTL/merged-worktree
 * garbage collection for runner workspaces.
 */
export class WorkspaceCleaner {
  protected readonly runner = $inject(ProcessRunner);
  protected readonly locks = $inject(WorkspaceLocks);
  protected readonly config = $inject(ConfigStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly gitCli = $inject(GitCli);
  protected readonly pushed = $inject(PushedBranches);

  public async removeTree(
    ctx: GitContext,
    project: string,
    tree: string,
  ): Promise<void> {
    await this.runner.asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", tree);
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    await this.gitCli
      .git(ctx, mirror, "worktree", "remove", "--force", tree)
      .catch(() => this.runner.asJobsUser(ctx.user, "rm", "-rf", "--", tree));
    await this.gitCli.git(ctx, mirror, "worktree", "prune").catch(() => "");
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
    const trees = GitCli.listDir(this.gitCli.treesDir(ctx.user, project));
    const pointed = new Set<string>();
    const projectDir = join(this.runner.base(ctx.user), project);
    for (const entry of GitCli.listDir(projectDir)) {
      const entryDir = join(projectDir, entry);
      const target = GitCli.readLink(join(entryDir, GitCli.SRC_LINK));
      if (!target) continue;
      if (!this.locks.held(GitCli.workspaceKey(project, entry))) {
        if (GitCli.isOneShotWorkspace(entry)) continue;
        if (
          GitCli.isChatWorkspace(entry) &&
          now - GitCli.mtimeMillis(entryDir) >= chatTtl
        ) {
          continue;
        }
      }
      pointed.add(basename(target));
    }
    const removed: string[] = [];
    const unlock = this.locks.tryMutex(GitCli.mirrorKey(project));
    if (!unlock) return removed;
    try {
      for (const tree of trees) {
        if (!GitCli.isTreeName(tree) || pointed.has(tree)) continue;
        const release = this.locks.tryExclusive(GitCli.treeKey(project, tree));
        if (!release) continue;
        try {
          await this.removeTree(
            ctx,
            project,
            join(this.gitCli.treesDir(ctx.user, project), tree),
          );
          removed.push(`${project}/${GitCli.TREES}/${tree}`);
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
   * Whether a workspace is a git worktree. A CI job's checkout, a repository
   * of its own (#Q6098), is one folder down and named after the repository
   * (#Q6059); it is listed as one.
   */
  protected isWorktree(path: string, name: string): boolean {
    if (GitCli.isFile(join(path, ".git"))) return true;
    return (
      GitCli.isCiWorkspace(name) &&
      GitCli.listDir(path).some((entry) =>
        GitCli.pathExists(join(path, entry, ".git")),
      )
    );
  }

  /** Every workspace, mirror and read tree under the jobs base. */
  public list(user: JobsUser): JobWorkspace[] {
    const base = this.runner.base(user);
    const out: JobWorkspace[] = [];
    for (const project of GitCli.listDir(base)) {
      if (!NAME_PATTERN.test(project)) continue;
      for (const name of GitCli.listDir(join(base, project))) {
        const path = join(base, project, name);
        if (name === GitCli.TREES) {
          for (const tree of GitCli.listDir(path)) {
            if (GitCli.isTreeName(tree)) {
              out.push({
                project,
                name: `${GitCli.TREES}/${tree}`,
                kind: "tree",
                modified: GitCli.mtime(join(path, tree)),
              });
            }
          }
          continue;
        }
        if (name !== GitCli.MIRROR && !NAME_PATTERN.test(name)) continue;
        if (!GitCli.isDir(path)) continue;
        let kind: JobWorkspace["kind"] =
          name === GitCli.MIRROR ? "mirror" : "workspace";
        if (kind === "workspace" && this.isWorktree(path, name)) {
          kind = this.locks.held(GitCli.workspaceKey(project, name))
            ? "worktree"
            : "kept";
        }
        out.push({ project, name, kind, modified: GitCli.mtime(path) });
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
        const release = this.locks.tryExclusive(
          GitCli.workspaceKey(project, name),
        );
        if (!release)
          throw new BusyError(`a job runs in the workspace ${project}/${name}`);
        releases.push(release);
      }
      if (!workspace) {
        const unlock = this.locks.tryMutex(GitCli.mirrorKey(project));
        if (!unlock)
          throw new BusyError(
            `a job is updating the mirror of ${project}: try again in a moment`,
          );
        releases.push(unlock);
        const held = GitCli.listDir(this.gitCli.treesDir(user, project)).find(
          (tree) => this.locks.held(GitCli.treeKey(project, tree)),
        );
        if (held)
          throw new BusyError(
            `a job reads ${project} at ${GitCli.shortSha(held)}`,
          );
        this.gitCli.forgetFetch(project);
      }
      let removed = 0;
      const base = this.runner.base(user);
      for (const name of names) {
        const path = join(base, project, name);
        if (!GitCli.pathExists(path)) continue;
        await this.runner.asJobsUser(user, "rm", "-rf", "--", path);
        removed++;
      }
      if (!workspace && GitCli.pathExists(join(base, project))) {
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
        await this.gitCli
          .git(
            { user },
            this.gitCli.mirrorDir(user, project),
            "worktree",
            "prune",
          )
          .catch(() => "");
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
   * default branch or past `runners:workspaceTtl`, kept `chat-*` ones past it
   * and nothing sooner (#Q6478): the merged rule ignores new files, which are
   * all the work a chat may have. Then unreferenced `.trees/`.
   * Active (locked) workspaces and persistent named worktrees are untouched.
   */
  public async gc(
    user: JobsUser,
    options: WorkspaceGcOptions = {},
  ): Promise<WorkspaceGcResult> {
    const base = this.runner.base(user);
    const result: WorkspaceGcResult = { workspaces: [], trees: [] };
    for (const project of GitCli.listDir(base)) {
      if (!NAME_PATTERN.test(project)) continue;
      if (!GitCli.isDir(join(base, project))) continue;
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
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    const hasMirror = GitCli.pathExists(join(mirror, "HEAD"));
    const defaultCommit = hasMirror
      ? (await this.gitCli
          .git(
            ctx,
            mirror,
            "rev-parse",
            "--verify",
            "--quiet",
            "refs/remotes/origin/HEAD^{commit}",
          )
          .catch(() => "")) ||
        (await this.gitCli
          .git(
            ctx,
            mirror,
            "rev-parse",
            "--verify",
            "--quiet",
            "refs/remotes/origin/main^{commit}",
          )
          .catch(() => ""))
      : "";

    const removedWorkspaces: string[] = [];
    for (const name of GitCli.listDir(projectDir)) {
      if (
        name === GitCli.MIRROR ||
        name === GitCli.TREES ||
        !NAME_PATTERN.test(name)
      ) {
        continue;
      }
      const dir = join(projectDir, name);
      if (!GitCli.isDir(dir)) continue;
      if (this.locks.held(GitCli.workspaceKey(project, name))) continue;

      const isWorktree = GitCli.isFile(join(dir, ".git"));
      if (GitCli.isCiWorkspace(name)) {
        const release = this.locks.tryExclusive(
          GitCli.workspaceKey(project, name),
        );
        if (!release) continue;
        try {
          await this.runner
            .asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", dir)
            .catch(() => {});
          await this.runner
            .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
            .catch(() => {});
          if (!GitCli.pathExists(dir)) {
            removedWorkspaces.push(`${project}/${name}`);
          }
        } finally {
          release();
        }
        continue;
      }
      if (!isWorktree) {
        const hasSrc =
          GitCli.readLink(join(dir, GitCli.SRC_LINK)) !== undefined;
        if (!hasSrc) continue;
        const staleRead =
          GitCli.isOneShotWorkspace(name) ||
          (GitCli.isChatWorkspace(name) &&
            ttlMs > 0 &&
            now - GitCli.mtimeMillis(dir) >= ttlMs);
        if (!staleRead) continue;
        const release = this.locks.tryExclusive(
          GitCli.workspaceKey(project, name),
        );
        if (!release) continue;
        try {
          await this.runner
            .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
            .catch(() => {});
          if (!GitCli.pathExists(dir)) {
            removedWorkspaces.push(`${project}/${name}`);
          }
        } finally {
          release();
        }
        continue;
      }

      const isChat = GitCli.isChatWorkspace(name);
      if (!isChat && !GitCli.isOneShotWorkspace(name)) continue;
      const release = this.locks.tryExclusive(
        GitCli.workspaceKey(project, name),
      );
      if (!release) continue;
      try {
        const pastTtl = ttlMs > 0 && now - GitCli.mtimeMillis(dir) >= ttlMs;
        let prune = pastTtl;
        if (!prune && defaultCommit && !isChat) {
          const head = await this.gitCli
            .git(ctx, dir, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
            .catch(() => "");
          if (COMMIT_PATTERN.test(head)) {
            const merged = await this.gitCli
              .git(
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
              const status = await this.gitCli
                .git(ctx, dir, "status", "--porcelain")
                .catch(() => undefined);
              if (status !== undefined && !GitCli.hasTrackedChanges(status)) {
                prune = true;
              }
            }
          }
        }
        if (!prune) continue;
        const branch = await this.gitCli
          .git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
          .catch(() => "");
        const branches = new Set([
          ...(branch ? [branch] : []),
          ...(isChat ? await this.pushed.visited(ctx, dir) : []),
          `lore/${name}`,
          `scratch/${name}`,
        ]);
        const unlock = this.locks.tryMutex(GitCli.mirrorKey(project));
        if (!unlock) continue;
        try {
          await this.gitCli
            .git(ctx, mirror, "worktree", "remove", "--force", dir)
            .catch(async () => {
              await this.runner
                .asJobsUser(ctx.user, "chmod", "-R", "--", "u+w", dir)
                .catch(() => {});
              await this.runner
                .asJobsUser(ctx.user, "rm", "-rf", "--", dir)
                .catch(() => {});
            });
          // Before the branches: git deletes none a worktree is still on.
          await this.gitCli
            .git(ctx, mirror, "worktree", "prune")
            .catch(() => "");
          for (const left of branches) {
            await this.gitCli
              .git(ctx, mirror, "branch", "-D", "--", left)
              .catch(() => "");
          }
          if (!GitCli.pathExists(dir)) {
            removedWorkspaces.push(`${project}/${name}`);
          }
        } finally {
          unlock();
        }
      } finally {
        release();
      }
    }

    if (defaultCommit) {
      const unlock = this.locks.tryMutex(GitCli.mirrorKey(project));
      if (unlock) {
        try {
          await this.pushed.prune(ctx, project, defaultCommit);
        } finally {
          unlock();
        }
      }
    }

    const ciCacheRoot = join(projectDir, GitCli.CI_CACHE);
    if (ttlMs > 0 && GitCli.isDir(ciCacheRoot)) {
      for (const repoSlug of GitCli.listDir(ciCacheRoot)) {
        const repoDir = join(ciCacheRoot, repoSlug);
        if (!GitCli.isDir(repoDir)) continue;
        for (const hash of GitCli.listDir(repoDir)) {
          const entryDir = join(repoDir, hash);
          if (!GitCli.isDir(entryDir)) continue;
          // A CI job is taking or keeping it: it is in use.
          const unlock = this.locks.tryMutex(GitCli.ciCacheKey(entryDir));
          if (!unlock) continue;
          try {
            if (now - GitCli.mtimeMillis(entryDir) < ttlMs) continue;
            await this.runner
              .asJobsUser(ctx.user, "rm", "-rf", "--", entryDir)
              .catch(() => {});
          } finally {
            unlock();
          }
          if (!GitCli.pathExists(entryDir)) {
            removedWorkspaces.push(
              `${project}/${GitCli.CI_CACHE}/${repoSlug}/${hash}`,
            );
          }
        }
      }
    }

    const removedTrees = await this.cleanTrees(ctx, project, { now }).catch(
      () => [] as string[],
    );
    return { workspaces: removedWorkspaces, trees: removedTrees };
  }
}
