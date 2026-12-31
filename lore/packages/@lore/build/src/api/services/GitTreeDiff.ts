import { $inject } from "alepha";

import { GitBackend, type GitTreeChange } from "../backends/GitBackend.ts";

/**
 * The paths that differ between two trees (#Q4132), shared by the commit
 * index, the diff (#Q4135) and the CI path filters.
 *
 * - Read with one git process, whatever the number of changed folders
 *   (#Q6730): a walk of our own started two per folder.
 * - A deleted and an added blob with the same sha are a rename, paired in
 *   path order so the answer is the same on every run. An empty file is
 *   never paired, as in git: every empty file shares one sha.
 * - Bounded: past `maxChanges` changed paths the answer stops and says
 *   `partial`.
 */
export class GitTreeDiff {
  /**
   * The blob of an empty file, which git never treats as a rename.
   */
  public static readonly EMPTY_BLOB =
    "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

  public static readonly MAX_CHANGES = 10_000;

  protected readonly backend = $inject(GitBackend);

  /**
   * The changes from `from` to `to`, two tree shas (`undefined` is the
   * empty tree: a root commit's parent), sorted by path.
   */
  public async diff(
    ref: string,
    from: string | undefined,
    to: string | undefined,
    options: GitTreeDiffOptions = {},
  ): Promise<GitTreeDiffResult> {
    if (from === to) return { changes: [], partial: false };
    const max = options.maxChanges ?? GitTreeDiff.MAX_CHANGES;
    const changes = (await this.backend.treeChanges(ref, from, to))
      .map((change) => ({ change, names: change.path.split("/") }))
      .sort((a, b) => GitTreeDiff.compareNames(a.names, b.names))
      .slice(0, max + 1)
      .map((it) => it.change);
    return {
      changes: GitTreeDiff.pairRenames(changes.slice(0, max)),
      partial: changes.length > max,
    };
  }

  /**
   * Folder by folder, by name, and what is under a name before the file of
   * that name: the order the renames are paired in and the cap cuts at.
   */
  protected static compareNames(a: string[], b: string[]): number {
    const depth = Math.min(a.length, b.length);
    for (let i = 0; i < depth; i++) {
      if (a[i]! !== b[i]!) return a[i]! < b[i]! ? -1 : 1;
    }
    return b.length - a.length;
  }

  /**
   * Pair each deleted blob with the first added one of the same sha, both
   * in path order, into a `renamed` change at the new path.
   */
  public static pairRenames(changes: GitTreeChange[]): GitTreeChange[] {
    const added = new Map<string, GitTreeChange[]>();
    for (const change of changes) {
      if (
        change.kind === "added" &&
        !change.submodule &&
        change.newBlobSha !== GitTreeDiff.EMPTY_BLOB
      ) {
        const list = added.get(change.newBlobSha!) ?? [];
        list.push(change);
        added.set(change.newBlobSha!, list);
      }
    }
    const paired = new Set<GitTreeChange>();
    const out: GitTreeChange[] = [];
    for (const change of changes) {
      if (change.kind !== "deleted" || change.submodule) continue;
      const target = added
        .get(change.oldBlobSha!)
        ?.find((it) => !paired.has(it));
      if (!target) continue;
      paired.add(target);
      paired.add(change);
      out.push({
        ...target,
        kind: "renamed",
        oldPath: change.path,
        oldBlobSha: change.oldBlobSha,
        oldMode: change.oldMode,
      });
    }
    for (const change of changes) {
      if (!paired.has(change)) out.push(change);
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
}

export interface GitTreeDiffOptions {
  maxChanges?: number;
}

export interface GitTreeDiffResult {
  changes: GitTreeChange[];
  /**
   * The list was cut at the cap: `changes` is a prefix.
   */
  partial: boolean;
}
