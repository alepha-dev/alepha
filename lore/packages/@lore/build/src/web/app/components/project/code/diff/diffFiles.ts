import type { Infer } from "alepha";

import type { codeDiffFileSchema } from "../../../../../../api/schemas/codeDiffFileSchema.ts";
import type { codeDiffSchema } from "../../../../../../api/schemas/codeDiffSchema.ts";
import type { CodeDiffStat } from "../../../../../../api/schemas/codeDiffStatSchema.ts";
import { type CodeTree, codeTree } from "../files/codeTree.ts";

export type DiffFile = Infer<typeof codeDiffFileSchema>;

export interface DiffFiles {
  /**
   * The changed files, in the order of the tree beside them.
   */
  files: DiffFile[];
  tree: CodeTree;
  additions: number;
  deletions: number;
  /**
   * More changed than is listed.
   */
  partial: boolean;
}

/**
 * Every file of a diff: the ones its first page read, and the rest from the
 * totals, whose hunks are read when they are reached.
 */
export const diffFiles = (
  diff: Infer<typeof codeDiffSchema>,
  stat: CodeDiffStat | undefined,
): DiffFiles => {
  const by = new Map(diff.files.map((it) => [it.path, it]));
  for (const { path, oldPath, kind, generated, ...lines } of stat?.files ??
    []) {
    by.set(path, {
      path,
      oldPath,
      kind,
      generated,
      submodule: false,
      status: generated ? "collapsed" : "pending",
      ...by.get(path),
      ...lines,
    });
  }
  const tree = codeTree([...by.keys()]);
  const files: DiffFile[] = [];
  const walk = (nodes: CodeTree["nodes"]) => {
    for (const node of nodes) {
      if (node.branch) walk(node.children ?? []);
      else files.push(by.get(node.id)!);
    }
  };
  walk(tree.nodes);
  const sum = (side: "additions" | "deletions") =>
    stat?.[side] ?? files.reduce((total, it) => total + (it[side] ?? 0), 0);
  return {
    files,
    tree,
    additions: sum("additions"),
    deletions: sum("deletions"),
    partial: diff.partial || (!stat && diff.total > files.length),
  };
};
