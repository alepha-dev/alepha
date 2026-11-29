/**
 * `origin` is what the provider says about each node: `registered` (a
 * `$parameter` declares it, nothing saved), `orphan` (saved, nothing
 * declares it) or `both`. A folder carries what its leaves agree on.
 */
export interface ParamNode {
  name: string;
  path: string;
  isLeaf: boolean;
  origin: "registered" | "orphan" | "both";
  children: ParamNode[];
  /**
   * The path the row is labelled by, when it is not `path`: set by
   * {@link mergeSingleLeafFolders} on a leaf that took its folder's place,
   * so the row reads as the folder while selecting the leaf.
   */
  labelPath?: string;
}

/**
 * The tree with every folder that holds a single leaf, and nothing else,
 * merged with that leaf: `lore.artifact.limits` reads `Lore > Artifacts`
 * rather than `Lore > Artifacts > Limits`, a level that says nothing. The
 * merged row selects the leaf and is labelled by the folder.
 *
 * Top-level folders stay folders (`System`, `Lore`): they are the namespaces
 * the tree is read by. A label only, never a rename: the stored name is the
 * leaf's path, untouched.
 */
export const mergeSingleLeafFolders = (
  nodes: ParamNode[],
  depth = 0,
): ParamNode[] =>
  nodes.map((node) => {
    const children = mergeSingleLeafFolders(node.children, depth + 1);
    const only = children.length === 1 ? children[0] : undefined;
    if (
      depth > 0 &&
      !node.isLeaf &&
      only?.isLeaf &&
      only.children.length === 0
    ) {
      return { ...only, labelPath: node.path };
    }
    return { ...node, children };
  });

/**
 * The tree without its orphans: an orphan leaf goes, and a folder whose
 * leaves were all orphans goes with them. A folder that is also a live leaf
 * keeps its row.
 */
export const pruneOrphans = (nodes: ParamNode[]): ParamNode[] =>
  nodes.flatMap((node) => {
    if (node.origin === "orphan") return [];
    const children = pruneOrphans(node.children);
    return [{ ...node, children }];
  });

export const countOrphanLeaves = (nodes: ParamNode[]): number => {
  let count = 0;
  const walk = (n: ParamNode) => {
    if (n.isLeaf && n.origin === "orphan") count += 1;
    for (const c of n.children) walk(c);
  };
  for (const n of nodes) walk(n);
  return count;
};

/**
 * The node whose `path` is `path`, anywhere in the tree.
 */
export const findNode = (
  nodes: ParamNode[],
  path: string,
): ParamNode | undefined => {
  for (const node of nodes) {
    if (node.path === path) return node;
    const found = findNode(node.children, path);
    if (found) return found;
  }
  return undefined;
};

export const collectLeafNames = (nodes: ParamNode[]): string[] => {
  const out: string[] = [];
  const walk = (n: ParamNode) => {
    if (n.isLeaf) out.push(n.path);
    for (const c of n.children) walk(c);
  };
  for (const n of nodes) walk(n);
  return out;
};

/**
 * The label of one node of the tree, keyed by its full dotted path
 * (`parameters.courts.pricing`, `parameters.courts`), falling back to the
 * English title case of the last segment when the app has no dictionary
 * entry, so a parameters tree always renders, localized or not.
 *
 * ⚠️ A label, never a rename. `$parameter` stores overrides under the exact
 * name, so renaming `lore.campaign.limits` to read better would orphan the row
 * an admin saved and fall back to the code default without a word.
 *
 * `api` is the framework's own namespace (`api.notifications`, `api.files`,
 * `api.realms.<realm>`): every app has it, so its labels ship here rather
 * than in each app's dictionary. It is written as a literal call so the
 * French catalogue's coverage test can see it; an app's own entry still wins.
 */
export const parameterLabel = (
  tr: (key: string, options: { default: string }) => string,
  path: string,
): string => {
  if (path === "api") {
    return tr("parameters.api", { default: "System" });
  }
  if (path === "api.files") {
    return tr("parameters.api.files", { default: "Files" });
  }
  const last = path.split(".").pop() ?? path;
  return tr(`parameters.${path}`, {
    default: last
      .replace(/[-_]/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase()),
  });
};
