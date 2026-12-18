#!/usr/bin/env node
/**
 * Guards the conventions that had quietly drifted, so they stop drifting.
 *
 *   1. The rules `alepha check` ships to every app (`no-date-now`,
 *      `no-bare-error`, `no-error-class`, `describe-it`, `no-vi-mock`,
 *      `no-module-code`), run through its runner over the trees below. An
 *      exception is an `// alepha-allow <rule>: <reason>` comment at the
 *      site: an unexplained entry is how an allowlist rots into a list of
 *      things nobody dares touch.
 *   2. A workspace declares a `version` if and only if it is published.
 *   3. Everything else here is about this repository, not about an app.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";
import {
  AlephaCliServices,
  type ConventionFile,
  type ConventionRuleFinding,
  ConventionRunner,
  JobNameRule,
} from "alepha/cli";
import { parseAst } from "rolldown/parseAst";

import { HookNamePolicy } from "../packages/alepha/src/core/helpers/HookNamePolicy.ts";
import { checkCiConcurrency, checkCiSetup } from "./conventions/check-ci.ts";
import {
  checkBusyButtons,
  checkReactComponentShape,
  checkSurfaceTokens,
} from "./conventions/check-react-conventions.ts";
import { checkSubpathExports } from "./conventions/check-subpath-exports.ts";
import { checkVitestProjects } from "./conventions/check-vitest-projects.ts";
import {
  type ExportsEntry,
  loadWorktreeWorkspaces,
  type Manifest,
} from "./conventions/workspaces.ts";

const SRC = "packages/alepha/src";

// The docs site sits beside the framework since #Q2766 (`../docs`), and is
// still held to the framework's rules: it renders the guides that state them.
const SRC_ROOTS = [
  "packages/alepha/src",
  "packages/@alepha",
  "apps",
  "../docs/src",
  "../docs/scripts",
];

/**
 * A workspace declares a `version` if and only if it is published.
 *
 * The release job's bump step filters with `--no-private`, so a private
 * workspace that grows a version is skipped forever, and a published one that
 * loses it aborts the whole bump.
 */
const workspaces = loadWorktreeWorkspaces();

const versionViolations: string[] = [];

for (const workspace of workspaces) {
  const manifest: Manifest = JSON.parse(
    readFileSync(`${workspace.location}/package.json`, "utf8"),
  );
  const location = `${workspace.location}/package.json`;

  if (manifest.private === true && manifest.version !== undefined) {
    versionViolations.push(
      `  ${location}\n` +
        `    → private, so it must not declare a version (found ${manifest.version})`,
    );
  }

  if (manifest.private !== true && manifest.version === undefined) {
    versionViolations.push(
      `  ${location}\n    → published, so it must declare a version`,
    );
  }
}

if (versionViolations.length > 0) {
  console.error(
    `\n${versionViolations.length} workspace version violation(s):\n\n` +
      `${versionViolations.join("\n")}\n\n` +
      "A workspace declares a `version` if and only if it is published. The\n" +
      "release job bumps with `--no-private` and relies on it.\n",
  );
  process.exit(1);
}

/**
 * A subpath is a module.
 *
 * Every entry in a package's `exports` names a documented module: the file it
 * resolves to carries an `@module` JSDoc block, which is what gives it a page
 * on the docs site and a line in llms.txt. An export without one is a file that
 * was handed a public path, and `package.json` is the one place in this repo
 * where that decision is permanent - a published subpath is a compatibility
 * promise, and there is no taking it back.
 *
 * `@alepha/lore` is why this exists. It reached the eve of its first release
 * with 14 subpaths and one module: `./key` was `src/shared/sigilKey.ts`,
 * `./paths` was `src/shared/sigilPaths.ts`, ten more of the same. None of them
 * saved a consumer anything, because every importer already loaded the module
 * from the same bundle, and `./react` had no importer at all. Nothing in the
 * repo could see it: inside the monorepo the dev `exports` point at `src` and
 * always resolve, so 13 of 14 subpaths pointed at files the tarball did not
 * contain while every test stayed green.
 *
 * The exemptions below are the shapes that legitimately have no `@module`.
 *
 * `@alepha/ui` was one, with a blanket `"*"`: it exported one wildcard subpath
 * per component and had no file to hold a block. It is seventeen modules now,
 * each an `index.ts` with its own `@module`, and the rules that keep that map
 * honest are further down.
 */
const SUBPATH_EXEMPT: Record<string, string | string[]> = {
  // A container, not a module. `.` is the DI kernel itself; `$module` is
  // declared *by* it.
  alepha: ["."],
};

const subpathViolations = checkSubpathExports(workspaces, {
  exempt: SUBPATH_EXEMPT,
  skipSubpaths: ["./package.json", "./tsconfig.base"],
});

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

/**
 * Never write code outside classes.
 *
 * A helper or a constant sitting next to a service class is not
 * substitutable: a test cannot replace it through the container, and a
 * subclass cannot override it. Everything a service uses belongs on the
 * service, which is the whole reason the container exists.
 *
 * ⚠️ SCOPE. This reads only the trees that have actually been cleaned:
 * `cli/`, `api/users/`, `api/jobs/` and `system/` in `packages/alepha/src`,
 * plus all of `packages/@alepha` and `apps`. It is not repo-wide because it
 * cannot yet be - `server/`, `react/` and `core/` still carry about a hundred
 * module-level declarations between them, and an allowlist that large is the
 * "list of things nobody dares touch" this file warns about above. Add a tree
 * here once it is clean, never an exemption inside one.
 *
 * Only service-shaped directories count. A `schemas/`, `entities/`,
 * `atoms/` or `errors/` file is module-level constants by definition - that
 * IS the file (an `$error` constant is declared once at module level, like
 * an `$atom`).
 * `controllers/` and `jobs/` ARE service-shaped: both hold DI classes whose
 * members a test substitutes, so a helper beside one is as unreachable as a
 * helper beside a provider.
 */
const NO_MODULE_CODE_TREES = [
  `${SRC}/cli`,
  `${SRC}/api/users`,
  `${SRC}/api/jobs`,
  `${SRC}/system`,
  "packages/@alepha",
  "apps",
];

/**
 * The rules `alepha check` ships, run here through its runner, each over the
 * trees this file has always held it to (#E122, decision 2: one
 * implementation). The framework replaces the built-in `verify`, so it never
 * gets the `check` step from it: this is where the shipped rules run for it.
 *
 * Called rule by rule rather than through an `alepha.config.ts` `check` key:
 * that key's `ignore` hides a path from every rule, and each rule here reads
 * a different tree.
 *
 * An exception is an `// alepha-allow <rule>: <reason>` comment on the line
 * above the code, never an entry in a list here. `no-zod-import` and
 * `no-window-dialog` run on `packages/@alepha` and `apps` (skipping
 * `packages/alepha`, which imports `zod` and ships the dialog primitives).
 */
/**
 * Framework-side `job-name` rule: jobs under `packages/` must use the
 * `system.` prefix and declare an explicit `timeout` (#Q2452), while jobs
 * under `apps/` must not use `system.`.
 */
class FrameworkJobNameRule extends JobNameRule {
  protected override isFrameworkPath(relativePath: string): boolean {
    return relativePath.startsWith("packages/");
  }

  protected override checkJob(
    file: ConventionFile,
    call: any,
    config: any,
    name: string,
    isFramework: boolean,
  ): ConventionRuleFinding[] {
    if (
      isFramework &&
      name.startsWith("system.") &&
      !this.findProperty(config, "timeout")
    ) {
      return [
        this.at(
          file,
          call,
          `'${name}' ships from packages/ and declares no timeout. Declare one, at most 30 seconds unless the job needs a queue.`,
        ),
      ];
    }
    return [];
  }
}

const conventions = Alepha.create({ env: { LOG_LEVEL: "error" } })
  .with({ provide: JobNameRule, use: FrameworkJobNameRule })
  .with(AlephaCliServices)
  .inject(ConventionRunner);

const SHIPPED_RULE_RUNS: Array<{ rules: string[]; paths: string[] }> = [
  { rules: ["no-bare-error", "no-date-now"], paths: SRC_ROOTS },
  {
    rules: ["no-zod-import", "no-window-dialog"],
    paths: ["packages/@alepha", "apps"],
  },
  // Every `.ts` and `.tsx` of the framework's packages and apps.
  {
    rules: [
      "no-error-class",
      "job-name",
      "describe-it",
      "no-vi-mock",
      "no-to-throw-error",
    ],
    paths: ["packages", "apps"],
  },
  { rules: ["no-vi-mock"], paths: ["../docs/test"] },
  // Clean trees under `packages/alepha/src` plus all of `packages/@alepha` and `apps`.
  { rules: ["no-module-code"], paths: NO_MODULE_CODE_TREES },
];

const shippedViolations: string[] = [];
for (const run of SHIPPED_RULE_RUNS) {
  const report = await conventions.run({ root: process.cwd(), ...run });
  for (const finding of report.findings) {
    shippedViolations.push(
      `  ${finding.file}:${finding.line}  ${finding.rule}\n    → ${finding.message} ${finding.fix}`,
    );
  }
}

if (shippedViolations.length > 0) {
  console.error(
    `\n${shippedViolations.length} convention violation(s):\n\n` +
      `${shippedViolations.join("\n")}\n\n` +
      "A genuine exception carries `// alepha-allow <rule>: <reason>` on the\n" +
      "line above it. The rules are alepha check's: `alepha check --list`.\n",
  );
  process.exit(1);
}

/**
 * Every dev port sits in the 33xx band, and the port table knows about it.
 *
 * The bands are disjoint on purpose: e2e lives in 4300-4999 so a `yarn dev`
 * left running in another terminal cannot be adopted by Playwright.
 *
 * The table in the root AGENTS.md is the human-readable half, and it had
 * already drifted: `examples/totp` took 3307 and the table never heard about
 * it. A table nobody checks documents the ports that happened to be assigned
 * when someone last read it, which is worse than none - it is the thing a
 * person consults before picking a "free" number.
 */
const PORT_TABLE_ROW = /^\|\s*`3300-3399`\s*\|(.*)\|\s*$/m;

const declaredPorts = execFileSync(
  "git",
  ["ls-files", "apps/**/alepha.config.ts", "packages/**/vite.config.ts"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(Boolean)
  .flatMap((file) => {
    const src = readFileSync(file, "utf8");
    const dev = /\bdev:\s*\{[^}]*\bport:\s*(\d+)/.exec(src);
    const server = /\bserver:\s*\{[\s\S]*?\bport:\s*(\d+)/.exec(src);
    const port = dev?.[1] ?? server?.[1];
    return port ? [{ file, port: Number(port) }] : [];
  });

const tableRow = PORT_TABLE_ROW.exec(readFileSync("AGENTS.md", "utf8"))?.[1];
const portViolations: string[] = [];

if (!tableRow) {
  portViolations.push(
    "  AGENTS.md\n    → the `3300-3399` row of the port table is missing",
  );
}

for (const { file, port } of declaredPorts) {
  if (port < 3300 || port > 3399) {
    portViolations.push(
      `  ${file}\n    → dev port ${port} is outside the 3300-3399 band`,
    );
    continue;
  }
  if (tableRow && !tableRow.includes(String(port))) {
    portViolations.push(
      `  ${file}\n    → dev port ${port} is not in AGENTS.md's port table`,
    );
  }
}

if (portViolations.length > 0) {
  console.error(
    `\n${portViolations.length} dev port violation(s):\n\n` +
      `${portViolations.join("\n")}\n\n` +
      "Dev servers live in 3300-3399, and the port table in the root\n" +
      "AGENTS.md lists every one of them. Both halves matter: the band keeps\n" +
      "e2e out, and the table is what a person reads before\n" +
      "picking the next number.\n",
  );
  process.exit(1);
}

/*
 * The CI workflow's `workflow_run` runs must not share a concurrency group
 * with a push to main.
 *
 * `github.ref` for a `workflow_run` event is the default branch, so the naive
 * `group: ci-${{ github.ref }}` put a Release follow-up in the same group as a
 * push to main. With `cancel-in-progress`, the follow-up cancelled the push run
 * mid-test - and that push run was the only one carrying
 * `deploy-lore-production` then. The symptom is a run marked `cancelled`,
 * indistinguishable from the ordinary "a newer push superseded this one", and a
 * deploy that simply never happened.
 *
 * Checked here because the alternative is not checkable: proving it needs a
 * Release to complete while a main push is mid-flight, on the real repository.
 * A rule that can only be verified in production is a rule that gets reverted
 * by the next person who finds the expression ugly.
 *
 * The assertion is deliberately about the SHAPE, not the exact string: the
 * group must branch on `github.event_name`, so any expression that keeps the
 * two events apart passes and the one that does not, fails.
 */
const concurrencyViolations = checkCiConcurrency();

if (concurrencyViolations.length > 0) {
  console.error(
    `\n${concurrencyViolations.length} CI concurrency violation(s):\n\n` +
      `${concurrencyViolations.join("\n")}\n\n` +
      "A `workflow_run` run resolves `github.ref` to the default branch, so a\n" +
      "group keyed on `github.ref` alone puts it in the same group as a push to\n" +
      "main. With `cancel-in-progress`, the Release follow-up then cancels the\n" +
      "push run the deploys wait on, and nothing goes red.\n",
  );
  process.exit(1);
}

/*
 * Corepack is installed AFTER the Node the jobs actually run on.
 *
 * `corepack enable` used to be the setup action's first step, executed against
 * whatever Node the runner image booted with. The repository pins Node 26,
 * which ships no corepack at all, so `yarn` only resolved afterwards because
 * the image's older Node had left a shim on PATH - an accident of PATH order
 * that nothing declared and nothing tested. The day the image drops its
 * bundled corepack, every job fails at `yarn` with no clue why.
 *
 * The same reasoning bans `cache: "yarn"` on `setup-node`: its caching runs the
 * package manager to locate the cache directory, which puts a `yarn` call back
 * in front of the corepack install and quietly restores the dependency. The
 * cache is done with `actions/cache` afterwards instead.
 *
 * Checked here because it cannot be checked anywhere else: the failure needs a
 * runner image that has moved on, and by then it is every job at once.
 */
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

/**
 * No bare `useRouter()` in a package (#Q3187).
 *
 * `useRouter()` is typed against the routers the app that compiles it
 * registered (`Routers` in `alepha/react/router`). A package's source is
 * compiled by every app that imports it, Lore included, so a bare call there
 * would be checked against that app's page names: a library navigating by a
 * dynamic name stops compiling the day an app registers. Library code opts out
 * with `useRouter<any>()`, or names its own router class. Apps are free to
 * rely on their registration; specs construct their own routers.
 */
const BARE_USE_ROUTER = /\buseRouter\(\)/;

const packageSources = execFileSync(
  "git",
  [
    "ls-files",
    "-c",
    "-o",
    "--exclude-standard",
    "packages/*.ts",
    "packages/*.tsx",
  ],
  { encoding: "utf8" },
)
  .split("\n")
  .filter(
    (file) =>
      file && !/__tests__|\.spec\.|fixtures/.test(file) && existsSync(file),
  );

const bareRouterViolations: string[] = [];

for (const file of packageSources) {
  const lines = readFileSync(file, "utf8").split("\n");
  for (const [index, line] of lines.entries()) {
    if (/^\s*(\*|\/\/)/.test(line)) continue;
    if (BARE_USE_ROUTER.test(line)) {
      bareRouterViolations.push(
        `  ${file}:${index + 1}\n    → useRouter<any>()`,
      );
    }
  }
}

if (bareRouterViolations.length > 0) {
  console.error(
    `\n${bareRouterViolations.length} bare useRouter() call(s) in a package:\n\n` +
      `${bareRouterViolations.join("\n")}\n\n` +
      "A bare useRouter() is typed against the router of whichever app compiles\n" +
      "this package. Write useRouter<any>() in code meant for any app, or name\n" +
      "the package's own router class.\n",
  );
  process.exit(1);
}

/*
 * 6. A workspace holding spec files owns a Vitest config, and the root config
 *    knows about it.
 *
 * Until Vitest 5, Vitest walked up from its cwd until it found a config.
 * Before per-workspace configs existed that walk always ended at the
 * repository root, whose `test.root` was the repository, so
 * `yarn w @alepha/protobuf test` ran all 892 specs in the monorepo and
 * `yarn w alepha test` ran 328 files that are not in `packages/alepha`. Every
 * one of those commands reported success, so nobody had a reason to look.
 * Vitest 5 no longer walks up, which only makes the miss quieter: a workspace
 * without its own config now runs its specs on bare defaults, with no service
 * env, no Paris timezone, no tsconfig aliases and no jsdom project.
 *
 * The failure this guards is the same shape in the other direction: a
 * workspace whose config exists but is missing from the root's import list
 * contributes nothing to `yarn test`, and a suite that silently shrinks looks
 * exactly like a suite that passes.
 *
 * `apps/e2e-cli` is the one exemption. It packs a tarball and scaffolds a real
 * project, and the root run has always excluded it; it owns a config and runs
 * from `yarn e2e-cli`.
 */
const VITEST_ROOT_EXEMPT = {
  "apps/e2e-cli":
    "packs a tarball; runs from `yarn e2e-cli`, never `yarn test`",
};

const vitestViolations = checkVitestProjects(workspaces, {
  exempt: VITEST_ROOT_EXEMPT,
});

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
 * `@alepha/ui`'s module map keeps its shape.
 *
 * The package is seventeen modules, one subpath each, and every rule below is a
 * way that shape used to break, or would break silently:
 *
 * 1. **Symmetry.** Every `src/**\/index.ts` is exported, every export points at
 *    one, and the dev and publish maps list the same keys. A module created and
 *    never exported ships as dead files; an export that outlives its directory
 *    resolves to nothing; and a key only the dev map carries resolves in the
 *    monorepo and not from the tarball, which is exactly how the `.ts` subpaths
 *    went missing from the published package for weeks.
 * 2. **Placement.** Every file under `src` other than `styles.css` lives inside
 *    an exported module's directory. tsdown's entry glob builds whatever is
 *    there, so a stray `src/components/foo/` would ship, be exported by
 *    nothing, and pass rule 1 because it has no `index.ts`.
 * 3. **No self-import.** No `@alepha/ui` specifier under the package's `src`,
 *    and no relative import of a module's `index.ts`. Inside the package every
 *    import is relative and names a concrete file: tsdown `unbundle` keeps that
 *    one file at a time, and an import through a barrel is how a module ends up
 *    importing itself in a cycle.
 * 4. **Layering**, over non-spec sources. `core` imports no other module, so
 *    `import { Button } from "@alepha/ui"` never loads the form stack; `chart`,
 *    `command`, `calendar`, `otp`, `resizable`, `sortable`, `i18n/en` and `i18n/fr` import only
 *    `core`, so an opt-in wrapper cannot quietly grow a heavy dependency;
 *    `organizations` imports only `core`, `form`, `table`, and `settings`;
 *    `ai` imports only `core`, `markdown` and `form`; and
 *    the module graph has no cycle. Specs are outside it
 *    (`AdminRouter.spec.ts` imports another module's router, legitimately), and
 *    there is deliberately no allow-list of edges: an edge that is not a cycle
 *    is a design decision, not a violation.
 *
 * The imports are parsed with `rolldown/parseAst`, never grepped: a multi-line
 * `import type` defeats a line regex, and a comment that names a specifier is
 * not an import. Type-only imports are edges too - they are edges of the
 * declaration graph the package publishes.
 */
const UI_PACKAGE = "packages/@alepha/ui";
const UI_SRC = `${UI_PACKAGE}/src/`;
const UI_LEAF_MODULES = [
  "core",
  "chart",
  "command",
  "calendar",
  "otp",
  "resizable",
  "sortable",
  "i18n/en",
  "i18n/fr",
];
const UI_ALLOWED_IMPORTS: Record<string, ReadonlySet<string>> = {
  organizations: new Set(["core", "form", "table", "settings"]),
  ai: new Set(["core", "markdown", "form"]),
  lightbox: new Set(["core", "markdown"]),
  "markdown-editor": new Set(["core", "markdown"]),
};
const uiViolations: string[] = [];

const uiManifest = JSON.parse(
  readFileSync(`${UI_PACKAGE}/package.json`, "utf8"),
) as Manifest & {
  publishConfig?: {
    exports?: Record<string, ExportsEntry | { default?: string }>;
  };
};

// Tracked AND untracked: a module a session has just created is exactly the
// file that must not slip past because it was not yet added.
const uiFiles = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", UI_SRC],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter((file) => file && existsSync(file));

const exportTarget = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  const conditions = entry as {
    types?: string;
    import?: string;
    default?: string;
  };
  return conditions?.types ?? conditions?.import ?? conditions?.default;
};

// Rule 1: symmetry.
const uiModules = new Map<string, string>(); // src-relative dir -> subpath
const devKeys = Object.keys(uiManifest.exports ?? {});
const publishKeys = Object.keys(uiManifest.publishConfig?.exports ?? {});
for (const key of devKeys) {
  if (key === "./package.json" || key === "./styles.css") continue;
  const target = exportTarget(uiManifest.exports?.[key]);
  const match = target?.match(/^\.\/src\/(.+)\/index\.ts$/);
  if (!match) {
    uiViolations.push(
      `  ${key}\n    → points at ${target}, not at a module's \`src/<module>/index.ts\``,
    );
    continue;
  }
  if (!existsSync(`${UI_SRC}${match[1]}/index.ts`)) {
    uiViolations.push(`  ${key}\n    → ${target} does not exist`);
  }
  uiModules.set(match[1], key);
  const published = uiManifest.publishConfig?.exports?.[key] as
    | { types?: string; default?: string }
    | undefined;
  if (
    published &&
    (published.types !== `./dist/${match[1]}/index.d.ts` ||
      published.default !== `./dist/${match[1]}/index.js`)
  ) {
    uiViolations.push(
      `  ${key}\n    → publishes ${JSON.stringify(published)}, not ./dist/${match[1]}/index.{d.ts,js}`,
    );
  }
}
for (const key of new Set([...devKeys, ...publishKeys])) {
  if (!devKeys.includes(key) || !publishKeys.includes(key)) {
    uiViolations.push(
      `  ${key}\n    → in the ${devKeys.includes(key) ? "dev" : "publish"} exports map only; both maps list the same keys`,
    );
  }
}
for (const file of uiFiles) {
  const match = file.slice(UI_SRC.length).match(/^(.+)\/index\.ts$/);
  if (match && !uiModules.has(match[1])) {
    uiViolations.push(
      `  ${file}\n    → a module index that no subpath exports; add \`./${match[1]}\` to both exports maps, or move the file`,
    );
  }
}

// Rule 2: placement.
const uiModuleOf = (file: string): string | undefined => {
  const rel = file.slice(UI_SRC.length);
  let best: string | undefined;
  for (const dir of uiModules.keys()) {
    if (rel.startsWith(`${dir}/`) && (!best || dir.length > best.length))
      best = dir;
  }
  return best;
};
for (const file of uiFiles) {
  if (file === `${UI_SRC}styles.css`) continue;
  if (!uiModuleOf(file)) {
    uiViolations.push(
      `  ${file}\n    → outside every module directory; tsdown would build it and no subpath would export it`,
    );
  }
}

// Rules 3 and 4 read the parsed import graph.
const uiIsSpec = (file: string): boolean =>
  /\.spec\.tsx?$/.test(file) || file.includes("/__tests__/");
const uiSpecifiers = (file: string): string[] => {
  const ast = parseAst(readFileSync(file, "utf8"), {
    lang: file.endsWith(".tsx") ? "tsx" : "ts",
  });
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const n = node as {
      type?: string;
      source?: { type?: string; value?: unknown };
    };
    if (
      (n.type === "ImportDeclaration" ||
        n.type === "ExportNamedDeclaration" ||
        n.type === "ExportAllDeclaration" ||
        n.type === "ImportExpression") &&
      typeof n.source?.value === "string"
    ) {
      found.push(n.source.value);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast.body);
  return found;
};

const uiEdges = new Map<string, Map<string, string>>(); // from -> to -> example
for (const file of uiFiles) {
  if (!/\.tsx?$/.test(file)) continue;
  const from = uiModuleOf(file);
  for (const specifier of uiSpecifiers(file)) {
    if (specifier === "@alepha/ui" || specifier.startsWith("@alepha/ui/")) {
      uiViolations.push(
        `  ${file}\n    → imports "${specifier}"; inside the package, import the concrete file by a relative path`,
      );
      continue;
    }
    if (!specifier.startsWith(".")) continue;
    const target = join(dirname(file), specifier);
    const to = uiModuleOf(target);
    if (to && target === `${UI_SRC}${to}/index.ts`) {
      uiViolations.push(
        `  ${file}\n    → imports the \`${to}\` barrel ("${specifier}"); name the concrete file instead`,
      );
    }
    if (uiIsSpec(file) || !from || !to || from === to) continue;
    if (!uiEdges.has(from)) uiEdges.set(from, new Map());
    if (!uiEdges.get(from)?.has(to)) uiEdges.get(from)?.set(to, file);
  }
}

// Rule 4: layering.
for (const leaf of UI_LEAF_MODULES) {
  for (const [to, example] of uiEdges.get(leaf) ?? []) {
    if (leaf !== "core" && to === "core") continue;
    uiViolations.push(
      `  ${example}\n    → \`${leaf}\` imports \`${to}\`; ${leaf === "core" ? "core imports no other module" : `${leaf} imports only core`}`,
    );
  }
}
for (const [from, allowed] of Object.entries(UI_ALLOWED_IMPORTS)) {
  for (const [to, example] of uiEdges.get(from) ?? []) {
    if (allowed.has(to)) continue;
    uiViolations.push(
      `  ${example}\n    → \`${from}\` imports \`${to}\`; ${from} imports only ${[...allowed].join(", ")}`,
    );
  }
}
const uiVisiting: string[] = [];
const uiDone = new Set<string>();
const uiCycles = new Set<string>();
const uiWalk = (mod: string): void => {
  if (uiDone.has(mod)) return;
  const at = uiVisiting.indexOf(mod);
  if (at !== -1) {
    // One report per cycle, whichever module the walk entered it from.
    const loop = uiVisiting.slice(at);
    const first = loop.indexOf([...loop].sort()[0] as string);
    const cycle = [...loop.slice(first), ...loop.slice(0, first)];
    const label = [...cycle, cycle[0]].join(" → ");
    if (!uiCycles.has(label)) {
      uiCycles.add(label);
      uiViolations.push(`  module cycle: ${label}`);
    }
    return;
  }
  uiVisiting.push(mod);
  for (const to of uiEdges.get(mod)?.keys() ?? []) uiWalk(to);
  uiVisiting.pop();
  uiDone.add(mod);
};
for (const mod of uiModules.keys()) uiWalk(mod);

if (uiViolations.length > 0) {
  console.error(
    `\n${uiViolations.length} @alepha/ui module-map violation(s):\n\n` +
      `${uiViolations.join("\n")}\n\n` +
      "`@alepha/ui` is one subpath per module, each a `src/<module>/index.ts`\n" +
      "listed in both exports maps. Inside the package, imports are relative and\n" +
      "name a concrete file. `core` imports no other module, the opt-in wrappers\n" +
      "and `i18n/en`/`i18n/fr` import only `core`, `organizations` imports only `core`, `form`, `table`, and `settings`, and the module graph has no cycle.\n",
  );
  process.exit(1);
}

/**
 * `@alepha/ui` keeps the React conventions AGENTS.md states for components.
 *
 * #E51 converted the package: every component an arrow taking named props,
 * one component per file, Context only under a written exemption. Nothing kept
 * it that way, so the next primitive written from an upstream example would
 * have brought `function Button({ className, ...props })` straight back. These
 * five rules are the part of that a line scan can hold, over `.tsx` files in
 * `packages/@alepha/ui/src`, specs and fixtures excluded as everywhere else in
 * this file. Apps are not covered: their drift is a separate decision.
 *
 * 1. **Arrow components only**: no column-zero PascalCase `function X(`.
 * 2. **Props are not destructured in the parameter list**: no `const X = ({`.
 * 3. **Props are named and exported**: a component that takes props takes
 *    `props: <Name>Props` (a generic and a default value allowed), declared
 *    as an `export interface` or `export type` in the same file.
 * 4. **One component per file**, except the compound primitive families in
 *    `UI_COMPOUND_FILES`, AGENTS.md's one exemption.
 * 5. **`createContext` only with its exemption**: the comment directly above
 *    the call contains `Context exemption:`, the marker #Q2188 fixed.
 *
 * A component is a column-zero `const X = (` (or `= <T,>(`) or `function X(`
 * whose name is PascalCase, capital then lowercase, so `PAGE_SIZES` is not
 * one. It is read after `stripLiterals`, so a component inside a template or a
 * comment is not one either. `const Combobox = ComboboxPrimitive.Root` is an
 * alias, not a component, and matches neither shape. A `memo(Impl)` wrapper
 * and its `Impl` are ONE component, named after the wrapper: `Impl` takes the
 * wrapper's props type (`TreeViewRow`).
 */
const UI_REACT_SRC = "packages/@alepha/ui/src/";

/**
 * The files allowed more than one component: each holds one compound
 * primitive, a root and the parts that only mean something inside it
 * (`DropdownMenu` and its content, items, separators). AGENTS.md, "One
 * component per file", names this as its one exemption.
 *
 * A list rather than a pattern, on purpose. A prefix rule ("`DropdownMenu*`
 * may live in `DropdownMenu.tsx`") would equally let `AppShellHeader` back
 * into `AppShell.tsx`, which is the exact file #E51 split. Adding a family
 * here is a deliberate edit, like adding a subpath.
 */
const UI_COMPOUND_FILES = new Set([
  "core/Alert.tsx",
  "core/AlertDialog.tsx",
  "core/Avatar.tsx",
  "core/Breadcrumb.tsx",
  "core/ButtonGroup.tsx",
  "core/Card.tsx",
  "core/Collapsible.tsx",
  "core/Combobox.tsx",
  "core/ContextMenu.tsx",
  "core/Dialog.tsx",
  "core/Drawer.tsx",
  "core/DropdownMenu.tsx",
  "core/Empty.tsx",
  "core/HoverCard.tsx",
  "core/InputGroup.tsx",
  "core/Kbd.tsx",
  "core/Menubar.tsx",
  "core/Pagination.tsx",
  "core/Popover.tsx",
  "core/Progress.tsx",
  "core/Sheet.tsx",
  "core/Sidebar.tsx",
  "core/Table.tsx",
  "core/Tooltip.tsx",
  "chart/Chart.tsx",
  "calendar/Calendar.tsx",
  "command/Command.tsx",
  "otp/InputOTP.tsx",
  "resizable/Resizable.tsx",
]);

const reactFiles = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", UI_REACT_SRC],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((file) => file.endsWith(".tsx") && existsSync(file))
  .filter((file) => !/__tests__|\.spec\.|fixtures/.test(file));

const reactViolations = checkReactComponentShape({
  files: reactFiles,
  compoundFiles: UI_COMPOUND_FILES,
  stripPrefix: UI_REACT_SRC,
});

if (reactViolations.length > 0) {
  console.error(
    `\n${reactViolations.length} @alepha/ui React convention violation(s):\n\n` +
      `${reactViolations.join("\n")}\n\n` +
      "In `@alepha/ui`, a component is an arrow function taking\n" +
      "`props: <Name>Props`, exported from its own file, one component per file\n" +
      "(compound primitives excepted, see UI_COMPOUND_FILES), and Context is\n" +
      "used only under a `Context exemption:` comment. See AGENTS.md, React\n" +
      "components.\n",
  );
  process.exit(1);
}

const surfaceFiles = [
  ...execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "packages/@alepha/ui/src",
      "packages/@alepha/commerce/src",
      "apps",
    ],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && existsSync(file)),
  ...execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "docs/src"],
    { cwd: "..", encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && existsSync(`../${file}`))
    .map((file) => `../${file}`),
].filter((file) => !/__tests__|\.spec\.|fixtures/.test(file));

const surfaceViolations = checkSurfaceTokens(surfaceFiles);
if (surfaceViolations.length > 0) {
  console.error(
    `\n${surfaceViolations.length} surface-token violation(s):\n\n` +
      `${surfaceViolations.join("\n")}\n\n` +
      "Interactive hover/focus/highlighted/selected states use `bg-hover` or\n" +
      "`bg-hover-weak`, never `bg-accent` or `bg-muted`.\n",
  );
  process.exit(1);
}

const loadingViolations = checkBusyButtons(reactFiles);
if (loadingViolations.length > 0) {
  console.error(
    `\n${loadingViolations.length} @alepha/ui busy button violation(s):\n\n` +
      `${loadingViolations.join("\n")}\n\n` +
      "A Button that starts async work takes `loading={pending}`: it shows the\n" +
      "spinner and disables the button. `disabled` stays for validity only.\n",
  );
  process.exit(1);
}

/**
 * Hook declarations share the runtime's migration vocabulary and naming rule.
 * Parse TypeScript so payload fields, comments and examples are not hook keys.
 */
const hookViolations: string[] = [];
const hookSourceFiles = [
  ...new Set(
    execFileSync(
      "git",
      ["ls-files", "-c", "-o", "--exclude-standard", "--", "packages", "apps"],
      { encoding: "utf8" },
    ).split("\n"),
  ),
].filter((file) => /\.tsx?$/.test(file) && existsSync(file));
for (const file of hookSourceFiles) {
  const source = readFileSync(file, "utf8");
  if (!/\binterface\s+Hooks\b/.test(source)) continue;
  const ast = parseAst(source, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const declaration = node as {
      type?: string;
      id?: { name?: string };
      body?: {
        body?: Array<{
          key?: { value?: unknown; name?: string; start?: number };
        }>;
      };
    };
    if (
      declaration.type === "TSInterfaceDeclaration" &&
      declaration.id?.name === "Hooks"
    ) {
      for (const member of declaration.body?.body ?? []) {
        const key = member.key;
        const name = typeof key?.value === "string" ? key.value : key?.name;
        if (!name || !HookNamePolicy.isValid(name)) {
          const line = source.slice(0, key?.start ?? 0).split("\n").length;
          const replacement = name ? HookNamePolicy.retired[name] : undefined;
          hookViolations.push(
            `  ${file}:${line} - invalid Hooks key "${name ?? "computed"}"${replacement ? `; use "${replacement}"` : "; use namespace[:subject]:verb[:phase]"}`,
          );
        }
      }
    }
    for (const value of Object.values(node))
      if (value && typeof value === "object") visit(value);
  };
  visit(ast.body);
}
// The table lives in the internal-events guide since CHANGELOG.md went (#Q3641).
const HOOK_MIGRATION_GUIDE = "docs/1-guides/3-core/5-internal-events.md";
const hookMigrationRows = readFileSync(HOOK_MIGRATION_GUIDE, "utf8")
  .split("\n")
  .filter((line) => line.startsWith("|"))
  .map((line) => line.split("|").map((cell) => cell.trim()));
for (const [oldName, newName] of Object.entries(HookNamePolicy.retired)) {
  if (
    !hookMigrationRows.some(
      (cells) => cells[1] === `\`${oldName}\`` && cells[2] === `\`${newName}\``,
    )
  ) {
    hookViolations.push(
      `  ${HOOK_MIGRATION_GUIDE} - missing hook migration row: ${oldName} to ${newName}`,
    );
  }
}
if (hookViolations.length) {
  console.error(
    `\n${hookViolations.length} hook naming convention violation(s):\n${hookViolations.join("\n")}\nSee AGENTS.md, Architecture.`,
  );
  process.exit(1);
}

/*
 * `--destructive` folded into `--danger` (#Q2562), so a Tailwind colour
 * utility on `destructive` (`text-destructive`, `bg-destructive/10`, ...)
 * generates nothing, and the line it styles draws in the body colour
 * (#Q4811). Text on the page reads `danger-text`; a fill, border or ring
 * reads `danger`. `destructive` survives only as a component word
 * (`variant="destructive"`). Read over the whole repository: Lore's screens
 * use the same kit.
 */
const DEAD_DESTRUCTIVE =
  /(^|[\s"'`{:!])(?:[a-z-]+:)*!?(?:text|bg|border(?:-[xytrbles])?|ring(?:-offset)?|outline|fill|stroke|divide|decoration|accent|caret|shadow|from|via|to)-(?:destructive(?:-foreground)?|\(--destructive(?:-foreground)?\)|\[var\(--destructive(?:-foreground)?\)\])(?:\/[\w.[\]]+)?!?(?![\w-])/;
const destructiveViolations = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard"],
  { cwd: "..", encoding: "utf8" },
)
  .trim()
  .split("\n")
  .filter(
    (file) =>
      /\.(tsx|ts|css)$/.test(file) &&
      !file.endsWith("scripts/check-conventions.ts") &&
      existsSync(`../${file}`),
  )
  .flatMap((file) =>
    readFileSync(`../${file}`, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        DEAD_DESTRUCTIVE.test(line)
          ? [`  ${file}:${index + 1}: ${line.trim().slice(0, 160)}`]
          : [],
      ),
  );
if (destructiveViolations.length) {
  console.error(
    `\n${destructiveViolations.length} line(s) use a colour utility on the retired destructive token:\n${destructiveViolations.join("\n")}\n` +
      "It generates no colour since --destructive folded into --danger: text reads text-danger-text, a fill or border reads danger.\n",
  );
  process.exit(1);
}

console.log("conventions OK");
