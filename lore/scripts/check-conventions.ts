#!/usr/bin/env node
/**
 * Guards the conventions that had quietly drifted, so they stop drifting.
 *
 * Shared monorepo checks (workspaces, subpath `@module` exports, CI workflow
 * concurrency/setup, one Vitest project per workspace) live in
 * `../framework/scripts/conventions/`. Lore-specific checks stay here: the
 * project-atom writer, the `@lore` package dependency graph, and retired
 * words/pillars.
 *
 * Shipped `alepha check` rules (`no-date-now`, `no-bare-error`,
 * `no-error-class`, `no-zod-import`, `no-vi-mock`, `describe-it`,
 * `no-to-throw-error`, `no-module-code`, `no-window-dialog`, `job-name`) run
 * right after this script via `&& alepha check`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import {
  checkCiConcurrency,
  checkCiSetup,
} from "../../framework/scripts/conventions/check-ci.ts";
import {
  checkFileNames,
  FILE_NAMES_REASON,
} from "../../framework/scripts/conventions/check-file-names.ts";
import {
  checkBusyButtons,
  checkReactComponentShape,
  checkSurfaceTokens,
} from "../../framework/scripts/conventions/check-react-conventions.ts";
import { checkSubpathExports } from "../../framework/scripts/conventions/check-subpath-exports.ts";
import { checkVitestProjects } from "../../framework/scripts/conventions/check-vitest-projects.ts";
import {
  loadWorktreeWorkspaces,
  type Manifest,
} from "../../framework/scripts/conventions/workspaces.ts";
import { LorePackageGraph } from "./conventions/lore-package-graph.ts";
import { RetiredPillarsRule } from "./conventions/retired-pillars-rule.ts";
import { RetiredWordsRule } from "./conventions/retired-words-rule.ts";

const workspaces = loadWorktreeWorkspaces();

const fileNameViolations = checkFileNames(["."]);
if (fileNameViolations.length > 0) {
  console.error(
    `\n${fileNameViolations.length} file name violation(s):\n\n` +
      `${fileNameViolations.join("\n")}\n\n${FILE_NAMES_REASON}`,
  );
  process.exit(1);
}

const subpathViolations = checkSubpathExports(workspaces);
if (subpathViolations.length > 0) {
  console.error(
    `\n${subpathViolations.length} subpath violation(s):\n\n` +
      `${subpathViolations.join("\n")}\n\n` +
      "Every export subpath is a module and carries an `@module` JSDoc block.\n" +
      "If a symbol does not deserve a module, export it from one that exists\n" +
      "rather than giving it a path - a published subpath cannot be withdrawn.\n",
  );
  process.exit(1);
}

const concurrencyViolations = checkCiConcurrency();
if (concurrencyViolations.length > 0) {
  console.error(
    `\n${concurrencyViolations.length} CI concurrency violation(s):\n\n` +
      `${concurrencyViolations.join("\n")}\n\n` +
      "A `workflow_run` run resolves `github.ref` to the default branch, so a\n" +
      "group keyed on `github.ref` alone puts it in the same group as a push to\n" +
      "main. With `cancel-in-progress`, the Release follow-up then cancels the\n" +
      "push run that carries the Lore deploy, and nothing goes red.\n",
  );
  process.exit(1);
}

const setupViolations = checkCiSetup();
if (setupViolations.length > 0) {
  console.error(
    `\n${setupViolations.length} CI setup violation(s):\n\n` +
      `${setupViolations.join("\n")}\n\n` +
      "Node 26 bundles no corepack. It has to be installed explicitly, pinned,\n" +
      "and AFTER `setup-node` — otherwise `yarn` resolves through a shim the\n" +
      "runner image happened to leave on PATH, and the day that stops being\n" +
      "true every job fails at once.\n",
  );
  process.exit(1);
}

const vitestViolations = checkVitestProjects(workspaces);
if (vitestViolations.length > 0) {
  console.error(
    `\n${vitestViolations.length} vitest project violation(s):\n\n` +
      `${vitestViolations.join("\n")}\n\n` +
      "Every workspace with spec files owns a vitest.config.ts built from\n" +
      "`workspaceProjects`, and the root vitest.config.ts imports it. That is\n" +
      "what makes `yarn w <workspace> test` mean what it says and keeps\n" +
      "`yarn test` the union of every workspace.\n",
  );
  process.exit(1);
}

/**
 * `currentProjectAtom` is written through `setCurrentProject`, never through
 * the setter `useStore` hands back.
 *
 * `updateProjectById` and friends answer a narrow project resource with no
 * `permissions` on it, and `canInProject` reads an absent set as false. A
 * direct write hides every rank-gated control on the page until the next
 * navigation (#P2141). Reading the atom (`const [project] = useStore(...)`)
 * is untouched.
 */
const PROJECT_ATOM_WRITER =
  "packages/@lore/core/src/web/app/helpers/currentProjectWrite.ts";
const projectAtomViolations: string[] = [];

const atomReaders = execFileSync(
  "git",
  [
    "ls-files",
    "-co",
    "--exclude-standard",
    "apps/lore/src/web",
    "packages/@lore",
  ],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      (file.startsWith("apps/") ||
        /^packages\/@lore\/[^/]+\/src\/web\//.test(file)) &&
      existsSync(file) &&
      /\.tsx?$/.test(file) &&
      !file.includes(".spec."),
  );

for (const file of atomReaders) {
  if (file === PROJECT_ATOM_WRITER) continue;
  const source = readFileSync(file, "utf8");
  if (
    /const\s*\[[^\]]*,[^\]]*\]\s*=\s*useStore\(\s*currentProjectAtom\s*\)/.test(
      source,
    )
  ) {
    projectAtomViolations.push(
      `  ${file}\n    → takes the setter from \`useStore(currentProjectAtom)\`;` +
        " write through `setCurrentProject` so `permissions` and `rank` survive",
    );
  }
}

if (projectAtomViolations.length > 0) {
  console.error(
    `\n${projectAtomViolations.length} currentProjectAtom write(s) bypassing the helper:\n\n` +
      `${projectAtomViolations.join("\n")}\n\n` +
      "`updateProjectById` and friends answer a narrow project resource with\n" +
      "no `permissions` on it, and `canInProject` reads an absent set as false.\n" +
      "A direct write therefore hides every rank-gated control on the page -\n" +
      "the whole sidebar - until the next navigation. `setCurrentProject`\n" +
      "carries the two loader-only fields forward.\n",
  );
  process.exit(1);
}

/*
 * The `@lore` packages depend on core only (#E75, folio #F1356).
 *
 * `plan`, `remember` and `ship` import `@lore/core` and nothing else of
 * Lore's; `core` imports none of them. The graph, and the rules that go with
 * it, live in `scripts/conventions/lore-package-graph.ts`.
 */
const lorePackageExports: Record<string, string[]> = {};
for (const workspace of workspaces) {
  const match = /^packages\/@lore\/([^/]+)$/.exec(workspace.location);
  if (!match) continue;
  const manifest: Manifest = JSON.parse(
    readFileSync(`${workspace.location}/package.json`, "utf8"),
  );
  lorePackageExports[match[1]] = Object.keys(manifest.exports ?? {})
    .filter((subpath) => subpath !== "./package.json")
    .map((subpath) => subpath.slice(2));
}

const packageGraph = new LorePackageGraph(lorePackageExports);
const packageFiles = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard", "packages/@lore"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter((file) => existsSync(file) && /\.tsx?$/.test(file));

const packageGraphViolations: string[] = [];
for (const file of packageFiles) {
  packageGraphViolations.push(
    ...packageGraph.check(file, readFileSync(file, "utf8")),
  );
}

if (packageGraphViolations.length > 0) {
  console.error(
    `\n${packageGraphViolations.length} @lore package-graph violation(s):\n\n` +
      `${packageGraphViolations.join("\n")}\n\n` +
      "Feature packages (`plan`, `remember`, `ship`) depend on `@lore/core`\n" +
      "only, import through declared `exports`, never pull server code into\n" +
      "`./web` at runtime, never import `apps/lore`, and never use `@/`.\n" +
      "See `scripts/conventions/lore-package-graph.ts`.\n",
  );
  process.exit(1);
}

/*
 * blight and estate stay retired (#E147): a new use anywhere in the
 * repository, framework and Bay included, fails here. The survivors (history,
 * Bay's wire v1, stored names) are `RetiredWordsRule`'s allowlist.
 */
const retiredWordsRule = new RetiredWordsRule();
const retiredWordViolations = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard"],
  {
    cwd: "..",
    encoding: "utf8",
  },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      /\.(ts|tsx|mts|js|mjs|go|md|ya?ml|json|sh|sql|css|html|txt)$/.test(
        file,
      ) && existsSync(`../${file}`),
  )
  .flatMap((file) =>
    retiredWordsRule.check(file, readFileSync(`../${file}`, "utf8")),
  );

if (retiredWordViolations.length > 0) {
  console.error(
    `\n${retiredWordViolations.length} line(s) use a word #E147 retired:\n\n` +
      `${retiredWordViolations.join("\n")}\n\n` +
      "Lore says error and host (#E147), in code, UI, docs and data alike.\n" +
      "A survivor that has to stay (Bay wire v1, a stored name) goes in\n" +
      "RetiredWordsRule's allowlist, in\n" +
      "scripts/conventions/retired-words-rule.ts, with its reason.\n",
  );
  process.exit(1);
}

/*
 * Lore's pillars are Plan, Remember and Ship (#E143): the old package names,
 * their modules and the old capability keys stay gone, in code, specs,
 * fixtures and guides alike. History is `RetiredPillarsRule`'s allowlist.
 */
const retiredPillarsRule = new RetiredPillarsRule();
const retiredPillarViolations = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard"],
  { cwd: "..", encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      /\.(ts|tsx|mts|js|mjs|md|ya?ml|json|sql)$/.test(file) &&
      existsSync(`../${file}`),
  )
  .flatMap((file) =>
    retiredPillarsRule.check(file, readFileSync(`../${file}`, "utf8")),
  );

if (retiredPillarViolations.length > 0) {
  console.error(
    `\n${retiredPillarViolations.length} line(s) use a name #E143 retired:\n\n` +
      `${retiredPillarViolations.join("\n")}\n\n` +
      "Lore's packages are @lore/plan, @lore/remember and @lore/ship, and its\n" +
      "capabilities plan, remember and ship; feedback is the option\n" +
      "plan.feedback (#E143). History is RetiredPillarsRule's allowlist, in\n" +
      "scripts/conventions/retired-pillars-rule.ts.\n",
  );
  process.exit(1);
}

/*
 * React component conventions (#Q5461): arrow components only, non-destructured
 * `props: <Name>Props` exported in the same file, one component per file,
 * `Context exemption:` on `createContext`, busy `<Button>` `loading`, and
 * interactive surface tokens (`bg-hover` / `bg-hover-weak`, never `bg-accent`
 * or `bg-muted`). Shared with `@alepha/ui` via `framework/scripts/conventions/`.
 */
const loreReactFiles = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard", "apps/lore/src", "packages"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      file &&
      existsSync(file) &&
      file.endsWith(".tsx") &&
      !/__tests__|\/test\/|\.spec\.|fixtures/.test(file),
  );

const loreReactViolations = checkReactComponentShape({
  files: loreReactFiles,
});
if (loreReactViolations.length > 0) {
  console.error(
    `\n${loreReactViolations.length} React convention violation(s):\n\n` +
      `${loreReactViolations.join("\n")}\n\n` +
      "A component is an arrow function taking `props: <Name>Props`, exported\n" +
      "from its own file, one component per file, and Context is used only\n" +
      "under a `Context exemption:` comment. See lore/AGENTS.md, React components.\n",
  );
  process.exit(1);
}

const loreBusyButtonViolations = checkBusyButtons(loreReactFiles);
if (loreBusyButtonViolations.length > 0) {
  console.error(
    `\n${loreBusyButtonViolations.length} busy <Button> violation(s):\n\n` +
      `${loreBusyButtonViolations.join("\n")}\n\n` +
      "A `<Button>` that submits or triggers async work and disables on a\n" +
      "pending flag must pass `loading` so it shows the spinner and keeps\n" +
      "keyboard focus.\n",
  );
  process.exit(1);
}

const loreSurfaceFiles = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard", "apps/lore/src", "packages"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      file &&
      existsSync(file) &&
      /\.tsx?$/.test(file) &&
      !/__tests__|\/test\/|\.spec\.|fixtures/.test(file),
  );

const loreSurfaceViolations = checkSurfaceTokens(loreSurfaceFiles);
if (loreSurfaceViolations.length > 0) {
  console.error(
    `\n${loreSurfaceViolations.length} surface-token violation(s):\n\n` +
      `${loreSurfaceViolations.join("\n")}\n\n` +
      "Interactive hover/focus/highlighted/selected states use `bg-hover` or\n" +
      "`bg-hover-weak`, never `bg-accent` or `bg-muted`. See lore/AGENTS.md,\n" +
      "Surfaces.\n",
  );
  process.exit(1);
}

console.log("conventions OK");
