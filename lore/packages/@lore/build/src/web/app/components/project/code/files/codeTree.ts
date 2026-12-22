import type { TreeNode } from "@alepha/ui/tree";

export interface CodeTree {
  nodes: TreeNode[];
  /**
   * Every folder row's id.
   */
  folders: string[];
  /**
   * The row a path is shown on: its own, or the one its folder was merged
   * into.
   */
  rowOf: (path: string) => string | undefined;
}

const collator = new Intl.Collator("en", { numeric: true });

/**
 * A repository's paths as rows: folders first, and a chain of folders that
 * hold nothing else as one row (`src/web/app`), so opening it takes one
 * click. A row's id is its path, the last one of a merged chain.
 */
export const codeTree = (paths: readonly string[]): CodeTree => {
  const root: TreeNode = { id: "", name: "", branch: true, children: [] };
  const folders = new Map<string, TreeNode>([["", root]]);
  const files = new Set<string>();
  const folder = (path: string): TreeNode => {
    const known = folders.get(path);
    if (known) return known;
    const at = path.lastIndexOf("/");
    const node: TreeNode = {
      id: path,
      name: path.slice(at + 1),
      branch: true,
      children: [],
    };
    folder(at < 0 ? "" : path.slice(0, at)).children!.push(node);
    folders.set(path, node);
    return node;
  };
  for (const path of paths) {
    if (files.has(path)) continue;
    files.add(path);
    const at = path.lastIndexOf("/");
    folder(at < 0 ? "" : path.slice(0, at)).children!.push({
      id: path,
      name: path.slice(at + 1),
      branch: false,
    });
  }

  const merged = new Map<string, string>();
  const ids: string[] = [];
  const settle = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .map((node) => {
        if (!node.branch) return node;
        const chain = [node.id];
        let last = node;
        let name = node.name;
        while (last.children!.length === 1 && last.children![0]!.branch) {
          last = last.children![0]!;
          name += `/${last.name}`;
          chain.push(last.id);
        }
        for (const id of chain) merged.set(id, last.id);
        ids.push(last.id);
        return { ...last, name, children: settle(last.children!) };
      })
      .sort(
        (a, b) =>
          Number(b.branch) - Number(a.branch) ||
          collator.compare(a.name, b.name),
      );
  const nodes = settle(root.children!);
  return {
    nodes,
    folders: ids,
    rowOf: (path) => merged.get(path) ?? (files.has(path) ? path : undefined),
  };
};

/**
 * The folders above a path, the nearest first.
 */
export const foldersAbove = (path: string): string[] => {
  const out: string[] = [];
  let at = path.lastIndexOf("/");
  while (at > 0) {
    out.push(path.slice(0, at));
    at = path.lastIndexOf("/", at - 1);
  }
  return out;
};
