import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * One row of `yarn workspaces list --json`.
 */
export interface Workspace {
  name: string;
  location: string;
}

/**
 * One value of a package's `exports` map: a bare path, or a conditions object
 * whose `types`/`import` branch is what a subpath actually resolves to.
 */
export type ExportsEntry = string | { types?: string; import?: string };

/**
 * The parts of a workspace's `package.json` convention scripts read.
 */
export interface Manifest {
  name?: string;
  private?: boolean;
  version?: string;
  exports?: Record<string, ExportsEntry>;
}

/**
 * `yarn workspaces list` answers for the whole project: framework, lore, bay
 * and docs share one install, and every location is relative to the repository
 * root. Each product's script checks its own worktree only. The row named like
 * the `package.json` beside it gives the worktree's location, and every
 * location kept is made relative to it.
 */
export const ownWorktree = (all: Workspace[]): Workspace[] => {
  const name = JSON.parse(readFileSync("package.json", "utf8")).name;
  const prefix = all.find((workspace) => workspace.name === name)?.location;
  if (prefix === undefined) {
    console.error(`check-conventions: no workspace named ${name}`);
    process.exit(1);
  }
  if (prefix === ".") return all;
  return all
    .filter(
      (workspace) =>
        workspace.location === prefix ||
        workspace.location.startsWith(`${prefix}/`),
    )
    .map((workspace) => ({
      ...workspace,
      location:
        workspace.location === prefix
          ? "."
          : workspace.location.slice(prefix.length + 1),
    }));
};

/**
 * Load the current worktree's workspaces, with locations relative to `cwd`.
 */
export const loadWorktreeWorkspaces = (): Workspace[] =>
  ownWorktree(
    execFileSync("yarn", ["workspaces", "list", "--json"], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line): Workspace => JSON.parse(line)),
  );
