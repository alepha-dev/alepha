import { join } from "node:path";

import { $inject } from "alepha";

import { COMMIT_PATTERN } from "../helpers/jobSpec.ts";
import { GitCli, type GitContext } from "./GitCli.ts";

/** The pushed branch a workspace goes on from, and the commit it is at. */
export interface PushedBranch {
  branch: string;
  commit: string;
}

/**
 * The branch each writing chat last pushed, remembered when its worktree is
 * removed (#Q6476): everything was pushed, so the worktree goes, and the
 * next message would otherwise start without the chat's own change until it
 * lands. Lore names only the chat's `scratch/` branch, which is never
 * pushed.
 *
 * Kept in the mirror, in a file of git's own config format, so it survives a
 * Bay restart and goes with the project. Every call is made with the
 * mirror's lock held.
 */
export class PushedBranches {
  public static readonly FILE = "bay-pushed-branches";

  protected readonly gitCli = $inject(GitCli);

  /**
   * Remember the branch the worktree's `HEAD` was pushed on, or forget the
   * workspace's when that work is already in the default branch.
   */
  public async remember(
    ctx: GitContext,
    project: string,
    workspace: string,
    dir: string,
  ): Promise<void> {
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    const branch = await this.pushedBranch(ctx, mirror, dir);
    if (!branch) {
      await this.forget(ctx, project, workspace);
      return;
    }
    await this.config(ctx, mirror, PushedBranches.key(workspace), branch).catch(
      () => "",
    );
  }

  public async forget(
    ctx: GitContext,
    project: string,
    workspace: string,
  ): Promise<void> {
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    await this.config(
      ctx,
      mirror,
      "--unset-all",
      PushedBranches.key(workspace),
    ).catch(() => "");
  }

  /** Whether the workspace has a branch remembered, landed or not. */
  public async has(
    ctx: GitContext,
    project: string,
    workspace: string,
  ): Promise<boolean> {
    return Boolean(await this.read(ctx, project, workspace));
  }

  /**
   * The remembered branch as the mirror knows it, while its work is not in
   * `base` yet; forgotten once it is, or once the branch is gone.
   */
  public async pending(
    ctx: GitContext,
    project: string,
    workspace: string,
    base: string,
  ): Promise<PushedBranch | undefined> {
    const branch = await this.read(ctx, project, workspace);
    if (!branch) return undefined;
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    const commit = await this.gitCli
      .git(
        ctx,
        mirror,
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/origin/${branch}^{commit}`,
      )
      .catch(() => "");
    if (
      !COMMIT_PATTERN.test(commit) ||
      (await this.landed(ctx, mirror, commit, base))
    ) {
      await this.forget(ctx, project, workspace);
      return undefined;
    }
    return { branch, commit };
  }

  /**
   * The mirror's local branches a worktree has been on, by its own `HEAD`
   * log, where it is now included: a chat works on several quests, and
   * switches branch without its worktree going (#Q6478).
   */
  public async visited(ctx: GitContext, dir: string): Promise<string[]> {
    const [log, heads] = await Promise.all([
      this.gitCli
        .git(ctx, dir, "reflog", "show", "--format=%gs", "HEAD")
        .catch(() => ""),
      this.gitCli
        .git(
          ctx,
          dir,
          "for-each-ref",
          "--format=%(refname:lstrip=2)%09%(worktreepath)",
          "refs/heads",
        )
        .catch(() => ""),
    ]);
    const names = new Set<string>();
    for (const line of log.split("\n")) {
      const moved = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
      if (moved) names.add(moved[1]!).add(moved[2]!);
      const rebased = /returning to refs\/heads\/(\S+)$/.exec(line);
      if (rebased) names.add(rebased[1]!);
    }
    const current = await this.gitCli
      .git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
      .catch(() => "");
    if (current) names.add(current);
    // One another worktree is on now is that worktree's.
    const here = await this.gitCli
      .git(ctx, dir, "rev-parse", "--show-toplevel")
      .catch(() => "");
    return heads
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([name, at]) => names.has(name!) && (!at || at === here))
      .map(([name]) => name!);
  }

  /**
   * How many commits of `HEAD` and of `branches` are on no remote branch and
   * not in the default one: a branch deleted once it landed leaves commits
   * no remote holds, whose copies the default branch has.
   */
  public async unpushed(
    ctx: GitContext,
    project: string,
    dir: string,
    branches: string[],
  ): Promise<string> {
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    const base = await this.gitCli.resolveRef(ctx, mirror).catch(() => "");
    const count = (tips: string[]) =>
      this.gitCli.git(
        ctx,
        dir,
        "rev-list",
        "--count",
        ...tips,
        "--not",
        "--remotes=origin",
      );
    const ahead: string[] = [];
    for (const tip of [
      "HEAD",
      ...branches.map((name) => `refs/heads/${name}`),
    ]) {
      if ((await count([tip])) === "0") continue;
      const commit = await this.gitCli.git(ctx, dir, "rev-parse", tip);
      if (base && (await this.landed(ctx, mirror, commit, base))) continue;
      ahead.push(commit);
    }
    return ahead.length ? count(ahead) : "0";
  }

  /** Forget every remembered branch that landed or is gone. */
  public async prune(
    ctx: GitContext,
    project: string,
    base: string,
  ): Promise<void> {
    const mirror = this.gitCli.mirrorDir(ctx.user, project);
    if (!GitCli.pathExists(join(mirror, PushedBranches.FILE))) return;
    const keys = await this.config(
      ctx,
      mirror,
      "--name-only",
      "--get-regexp",
      "^chat\\.",
    ).catch(() => "");
    for (const key of keys.split("\n").filter(Boolean)) {
      const workspace = key.replace(/^chat\./, "").replace(/\.branch$/, "");
      await this.pending(ctx, project, workspace, base);
    }
  }

  /**
   * Whether `commit`'s work is in `base`: as it is, as copies of its commits
   * (a landing that rebases replaces them), or squashed, when merging it
   * would change nothing.
   */
  public async landed(
    ctx: GitContext,
    mirror: string,
    commit: string,
    base: string,
  ): Promise<boolean> {
    try {
      const cherry = await this.gitCli.git(ctx, mirror, "cherry", base, commit);
      if (!cherry.split("\n").some((line) => line.startsWith("+"))) return true;
      const [merged, tree] = await Promise.all([
        this.gitCli.git(
          ctx,
          mirror,
          "merge-tree",
          "--write-tree",
          base,
          commit,
        ),
        this.gitCli.git(ctx, mirror, "rev-parse", `${base}^{tree}`),
      ]);
      return merged === tree;
    } catch {
      // A conflict, or a git too old to tell: the work is not known to be in.
      return false;
    }
  }

  /**
   * The remote branch holding the worktree's `HEAD`, its own first. None
   * when the default branch already holds it.
   */
  protected async pushedBranch(
    ctx: GitContext,
    mirror: string,
    dir: string,
  ): Promise<string | undefined> {
    const refs = await this.gitCli
      .git(
        ctx,
        dir,
        "for-each-ref",
        "--contains",
        "HEAD",
        "--format=%(objectname) %(refname)",
        "refs/remotes/origin",
      )
      .catch(() => "");
    const head = await this.gitCli
      .git(ctx, dir, "rev-parse", "HEAD")
      .catch(() => "");
    const prefix = "refs/remotes/origin/";
    const found = refs
      .split("\n")
      .map((line) => line.split(" "))
      .filter(([, ref]) => ref?.startsWith(prefix))
      .map(([sha, ref]) => ({ sha, branch: ref!.slice(prefix.length) }));
    const holding = found.map(({ branch }) => branch);
    const main = await this.gitCli
      .resolveRefName(ctx, mirror)
      .catch(() => undefined);
    if (holding.includes("HEAD") || (main && holding.includes(main))) {
      return undefined;
    }
    const current = await this.gitCli
      .git(ctx, dir, "symbolic-ref", "--quiet", "--short", "HEAD")
      .catch(() => "");
    if (holding.includes(current)) return current;
    // Pushed under another name (`git push origin HEAD:q/12`): the branch at
    // that very commit, before one that has moved past it.
    return found.find(({ sha }) => sha === head)?.branch ?? holding[0];
  }

  protected read(
    ctx: GitContext,
    project: string,
    workspace: string,
  ): Promise<string> {
    return this.config(
      ctx,
      this.gitCli.mirrorDir(ctx.user, project),
      "--get",
      PushedBranches.key(workspace),
    ).catch(() => "");
  }

  protected static key(workspace: string): string {
    return `chat.${workspace}.branch`;
  }

  protected config(
    ctx: GitContext,
    mirror: string,
    ...args: string[]
  ): Promise<string> {
    return this.gitCli.git(
      ctx,
      mirror,
      "config",
      "--file",
      join(mirror, PushedBranches.FILE),
      ...args,
    );
  }
}
