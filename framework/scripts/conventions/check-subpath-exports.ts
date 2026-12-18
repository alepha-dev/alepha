import { readFileSync } from "node:fs";

import type { Manifest, Workspace } from "./workspaces.ts";

export interface SubpathExportOptions {
  exempt?: Record<string, string | string[]>;
  skipSubpaths?: string[];
}

/**
 * A subpath is a module: every source entry in a package's `exports` must
 * resolve to an existing file carrying an `@module` JSDoc block.
 */
export const checkSubpathExports = (
  workspaces: Workspace[],
  options: SubpathExportOptions = {},
): string[] => {
  const exemptMap = options.exempt ?? {};
  const skipSubpaths = new Set(options.skipSubpaths ?? ["./package.json"]);
  const violations: string[] = [];

  for (const workspace of workspaces) {
    if (workspace.location === ".") continue;

    const manifest: Manifest = JSON.parse(
      readFileSync(`${workspace.location}/package.json`, "utf8"),
    );
    const exempt = manifest.name ? exemptMap[manifest.name] : undefined;
    if (exempt === "*") continue;

    for (const [subpath, value] of Object.entries(manifest.exports ?? {})) {
      if (skipSubpaths.has(subpath)) continue;
      if (exempt?.includes(subpath)) continue;

      const target =
        typeof value === "string" ? value : (value.types ?? value.import);
      // Only source entries are modules. A `.css` or a wildcard is an asset.
      if (!target?.startsWith("./src/") || !/\.tsx?$/.test(target)) continue;
      if (target.includes("*")) continue;

      const file = `${workspace.location}/${target.slice(2)}`;
      let body: string;
      try {
        body = readFileSync(file, "utf8");
      } catch {
        violations.push(
          `  ${manifest.name} ${subpath}\n    → resolves to ${target}, which does not exist`,
        );
        continue;
      }

      if (!/@module\s/.test(body)) {
        violations.push(
          `  ${manifest.name} ${subpath}\n    → ${target} has no \`@module\` block`,
        );
      }
    }
  }

  return violations;
};
