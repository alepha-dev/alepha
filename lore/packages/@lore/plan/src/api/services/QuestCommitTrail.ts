import type { QuestCommit } from "../schemas/questCommitSchema.ts";

/**
 * A quest's commit trail, deduped on the commit rather than on the sha as
 * written (#Q4876): a short sha and a full one name the same commit when
 * one is a prefix of the other, case-insensitive. The entry keeps the
 * longer sha and the longer message, so a merge's full sha recorded by
 * GitHub and an agent's 10-character `quest_commit_add` make one row,
 * whichever came first.
 *
 * A short sha that several recorded commits start with is taken as already
 * recorded, and changes none of them; commits of two different repositories
 * are never one.
 *
 * Shared by `quest_commit_add` / `quest_complete` (`QuestController`) and
 * GitHub's push trail (`PlanGitHubTrail`). A trail written before the rule
 * collapses its own duplicates on its next write.
 */
export class QuestCommitTrail {
  /**
   * `existing` with `incoming` folded in, and whether anything changed.
   * A new commit is `create(commit)`, with its sha lowercased.
   */
  public merge<T extends { sha: string; message?: string; repo?: string }>(
    existing: QuestCommit[] | undefined,
    incoming: T[],
    create: (commit: T & { sha: string }) => QuestCommit,
  ): { trail: QuestCommit[]; changed: boolean } {
    const trail: QuestCommit[] = [];
    let changed = false;
    for (const commit of existing ?? []) {
      // A second entry of a commit already listed goes, whatever it adds.
      if (this.fold(trail, commit) !== undefined) changed = true;
      else trail.push({ ...commit });
    }
    for (const commit of incoming) {
      const sha = commit.sha.toLowerCase();
      const folded = this.fold(trail, {
        sha,
        message: commit.message,
        repo: commit.repo,
      });
      if (folded === undefined) {
        trail.push(create({ ...commit, sha }));
        changed = true;
      } else if (folded) {
        changed = true;
      }
    }
    return { trail, changed };
  }

  /**
   * Whether two shas name the same commit: one is a prefix of the other.
   */
  public same(a: string, b: string): boolean {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x.startsWith(y) || y.startsWith(x);
  }

  /**
   * Fold `commit` into the entry of `trail` naming the same commit: the
   * longer sha, the longer message, a repo where it had none. `undefined`
   * when no entry names it, else whether the entry changed.
   */
  protected fold(
    trail: QuestCommit[],
    commit: Pick<QuestCommit, "sha" | "message" | "repo">,
  ): boolean | undefined {
    const matches = trail.filter(
      (it) =>
        this.same(it.sha, commit.sha) &&
        // Two repositories may hold commits sharing a prefix.
        (!it.repo || !commit.repo?.trim() || it.repo === commit.repo.trim()),
    );
    if (matches.length === 0) return undefined;
    // A short sha several recorded commits start with names none of them
    // for sure: it adds nothing, and changes none of them.
    if (matches.length > 1) return false;
    const [entry] = matches;
    let changed = false;
    if (commit.sha.length > entry.sha.length) {
      entry.sha = commit.sha.toLowerCase();
      changed = true;
    }
    const message = commit.message?.trim();
    if (message && message.length > (entry.message?.length ?? 0)) {
      entry.message = message;
      changed = true;
    }
    if (!entry.repo && commit.repo?.trim()) {
      entry.repo = commit.repo.trim();
      changed = true;
    }
    return changed;
  }
}
