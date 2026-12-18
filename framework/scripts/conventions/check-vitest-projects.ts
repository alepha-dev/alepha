import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import type { Workspace } from "./workspaces.ts";

export interface VitestProjectOptions {
  exempt?: Record<string, string>;
}

/**
 * Every workspace holding unit spec files owns a `vitest.config.ts`, the root
 * `vitest.config.ts` imports it, and `jsdom: true` is passed if and only if
 * the workspace has `*.browser.spec.*` files.
 */
export const checkVitestProjects = (
  workspaces: Workspace[],
  options: VitestProjectOptions = {},
): string[] => {
  const exempt = options.exempt ?? {};
  const unitSpecFiles = execFileSync(
    "git",
    ["ls-files", "*.spec.ts", "*.spec.tsx"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter(Boolean)
    .filter((file) => !file.split("/").includes("e2e"));

  const specOwnerOf = (file: string): Workspace | undefined =>
    workspaces
      .filter((w) => w.location === "." || file.startsWith(`${w.location}/`))
      .sort((a, b) => b.location.length - a.location.length)[0];

  const specOwners = new Map<string, { owner: Workspace; browser: boolean }>();

  for (const file of unitSpecFiles) {
    const owner = specOwnerOf(file);
    if (!owner) {
      continue;
    }
    const entry = specOwners.get(owner.location) ?? { owner, browser: false };
    entry.browser ||= /\.browser\.spec\.(ts|tsx)$/.test(file);
    specOwners.set(owner.location, entry);
  }

  const rootVitestConfig = readFileSync("vitest.config.ts", "utf8");
  const violations: string[] = [];

  for (const [location, { owner, browser }] of specOwners) {
    if (location in exempt) {
      continue;
    }

    const config =
      location === "." ? "vitest.config.ts" : `${location}/vitest.config.ts`;

    if (!existsSync(config)) {
      violations.push(
        `  ${location}\n    → has spec files but no vitest.config.ts, so` +
          " `yarn w " +
          owner.name +
          " test` runs the whole monorepo",
      );
      continue;
    }

    const source = readFileSync(config, "utf8");

    if (location !== "." && !rootVitestConfig.includes(`./${config}`)) {
      violations.push(
        `  ${location}\n    → its vitest.config.ts is not imported by the root` +
          " vitest.config.ts, so `yarn test` never runs its specs",
      );
    }

    const declaresJsdom = /\bjsdom:\s*true\b/.test(source);

    if (browser && !declaresJsdom) {
      violations.push(
        `  ${config}\n    → has *.browser.spec files but does not pass` +
          " `jsdom: true`, so they run in the node environment or not at all",
      );
    }

    if (!browser && declaresJsdom) {
      violations.push(
        `  ${config}\n    → passes \`jsdom: true\` but has no *.browser.spec` +
          " files; drop the flag",
      );
    }
  }

  return violations;
};
