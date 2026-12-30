import type { CodeDependencyResource } from "../../../../../../api/schemas/codeDependencySchema.ts";

export type CodeDependencyGroupKey =
  | "major"
  | "minor"
  | "patch"
  | "unknown"
  | "same";

/**
 * Packages released together from one repository, read as one line until it
 * is opened.
 */
export interface CodeDependencyFamily {
  repository: string;
  packages: CodeDependencyResource[];
}

export interface CodeDependencyGroup {
  key: CodeDependencyGroupKey;
  count: number;
  entries: Array<CodeDependencyResource | CodeDependencyFamily>;
}

export interface CodeDependencyWorkspace {
  /**
   * The folder of its `package.json`, empty for the root.
   */
  path: string;
  /**
   * How many of its packages are behind.
   */
  behind: number;
}

const ORDER: CodeDependencyGroupKey[] = [
  "major",
  "minor",
  "patch",
  "unknown",
  "same",
];

/**
 * From how many packages of one repository a group folds them.
 */
const FAMILY = 3;

export const codeDependencyKey = (it: CodeDependencyResource): string =>
  `${it.name}@${it.installed}`;

export const isDependencyBehind = (it: CodeDependencyResource): boolean =>
  it.update !== "same" && it.update !== "unknown";

export const isDependencyFamily = (
  it: CodeDependencyResource | CodeDependencyFamily,
): it is CodeDependencyFamily => "packages" in it;

const folderOf = (manifest: string): string =>
  manifest.includes("/") ? manifest.slice(0, manifest.lastIndexOf("/")) : "";

export const isDependencyOf = (
  it: CodeDependencyResource,
  workspace: string,
): boolean => it.usedIn.some((use) => folderOf(use.manifest) === workspace);

/**
 * The workspaces that ask for a package, the root first.
 */
export const codeDependencyWorkspaces = (
  packages: CodeDependencyResource[],
): CodeDependencyWorkspace[] => {
  const behind = new Map<string, number>();
  for (const it of packages) {
    const folders = new Set(it.usedIn.map((use) => folderOf(use.manifest)));
    for (const folder of folders) {
      behind.set(
        folder,
        (behind.get(folder) ?? 0) + (isDependencyBehind(it) ? 1 : 0),
      );
    }
  }
  return [...behind]
    .map(([path, count]) => ({ path, behind: count }))
    .sort((a, b) => a.path.localeCompare(b.path));
};

/**
 * The packages by how far each is behind, those of one repository folded
 * together, and only those `query` names in `workspace`. A search folds
 * nothing: what it finds must show.
 */
export const codeDependencyGroups = (
  packages: CodeDependencyResource[],
  query: string,
  workspace: string | undefined,
): CodeDependencyGroup[] => {
  const words = query.trim().toLowerCase();
  const kept = packages.filter(
    (it) =>
      (!words || it.name.toLowerCase().includes(words)) &&
      (workspace === undefined || isDependencyOf(it, workspace)),
  );
  return ORDER.map((key) => {
    const own = kept
      .filter((it) => it.update === key)
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.installed.localeCompare(b.installed),
      );
    return {
      key,
      count: own.length,
      entries: words ? own : fold(own),
    };
  }).filter((it) => it.count > 0);
};

/**
 * Each family where its first package was.
 */
const fold = (packages: CodeDependencyResource[]) => {
  const families = new Map<string, CodeDependencyResource[]>();
  for (const it of packages) {
    if (!it.repository) continue;
    families.set(it.repository, [...(families.get(it.repository) ?? []), it]);
  }
  const entries: Array<CodeDependencyResource | CodeDependencyFamily> = [];
  for (const it of packages) {
    const family = it.repository ? families.get(it.repository)! : [];
    if (family.length < FAMILY) entries.push(it);
    else if (family[0] === it) {
      entries.push({ repository: it.repository!, packages: family });
    }
  }
  return entries;
};
