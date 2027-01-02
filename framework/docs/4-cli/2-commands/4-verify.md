# Verify Command

`alepha verify` runs the configured verification command and exits nonzero when a step fails. Read the project's pipeline before treating a local result as a release gate.

```bash
alepha verify
```

## Default application pipeline

Without a project override, the framework runs these steps sequentially:

1. Clean generated build artifacts.
2. Lint, then format, with the tools of the app's [toolchain](/docs/cli-commands-toolchain#two-toolchains). In Lore CI (`LORE_CI=1`), the pipeline then fails if that rewrote a tracked file: what was pushed was not formatted.
3. Check the conventions (`alepha check`), unless `alepha.config.ts` sets `check: false`.
4. Typecheck.
5. Run the specs when there are any.
6. Check database migrations (returns cleanly when no database is declared).
7. Build, except for Expo projects.
8. Run the browser tests ([`alepha e2e`](/docs/guides-testing-e2e-tests)) on that build, when the app has some.
9. Clean generated build artifacts again.

The first failure stops the pipeline. This checks the app's default build, not every runtime, deployed environment or SSR response. The `verify` key of `alepha.config.ts` changes the pipeline, and [`--report`](#measure-a-run) records it. Project CLI extensions can replace the command.

## At the root of a workspace

A repository that holds several apps has `workspaces` in its root `package.json` and no root `src/`. There, `alepha verify` checks every workspace with its own `alepha.config.ts`:

| Where                 | Steps                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Once, at the root     | Lint, conventions, then the tests when the root or any workspace has specs                                     |
| In each app           | Clean, typecheck, migrations check, build and browser tests, each under the same conditions as in a single app |
| In each other package | Typecheck, when it has its own `tsconfig.json`                                                                 |

Every app goes through a step before the next step starts, and each line names its app (`apps/web: alepha build`).

- The tests run as one `alepha test` at the root, with the root's test config: an app's `test` options are not read there. When the apps need different environments, list them under `test.projects` there. The browser tests of the apps are left out of it.
- The root's `verify` key applies to every app. `false` on a step in an app's own `verify` key skips it in that app; an app's `before`, `after` and `steps` are not read.
- Vendored packages (`.vendor/`, or the `dir` of [`vendor()`](/docs/cli-plugins-vendor)) are left out: no typecheck, and their specs do not count. They are checked where they are developed.
- With no `alepha.config.ts` in any workspace, the steps are those of a single app, run at the root.

## Changing the pipeline

```typescript
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  verify: {
    migrations: false,
    after: [{ name: "Smoke", run: "node scripts/smoke.ts" }],
  },
});
```

| Key                                                                         | Effect                                                                              |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `clean`, `lint`, `check`, `typecheck`, `test`, `migrations`, `build`, `e2e` | `false` skips that step. `clean: false` skips both cleans.                          |
| `before`, `after`                                                           | Extra tasks run before the first step and after the last one.                       |
| `steps`                                                                     | Replaces the whole sequence: `before`, `after` and the keys above are then ignored. |

A task is a command string, or `{ name, run }` to show it under a name, with an optional `phase` for [the report](#measure-a-run). A task that fails stops the pipeline like a built-in step. The final clean runs before the `after` tasks, so one that needs the built `dist/` builds it itself, or the config sets `clean: false`.

`check: false` at the top level of the config still removes the conventions check too (see [Conventions](/docs/guides-testing-conventions)).

## Measure a run

```bash
alepha verify --report
```

The run writes `node_modules/.alepha/verify-report.json`, under the folder the command was typed in: how long each step took, and how big each build is. The same figures end the output. The file is removed when the command starts and says `"complete": true` only when every step passed.

`durationMs` is the whole run as the clock saw it, not the sum of the steps: some may run at the same time. The wait for the command's slot on the machine and the reading of the sizes count in neither.

Each step has its name, its duration and its **phase**: `lint` (the format pass included), `check`, `typecheck`, `test`, `migrations`, `build` or `e2e`. The phase of a task of yours is its `phase`, else what it runs (`yarn test`, `alepha build`), else its name (`e2e mobile`). A step that fits none, such as a clean or an install, is reported without one.

```typescript
verify: {
  after: [{ name: "Devices", run: "node scripts/devices.ts", phase: "e2e" }],
}
```

The sizes are in bytes, one entry per app, read right after the step that built it:

| Figure         | What is counted                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `clientJs`     | The `.js` files of the public folder, each gzipped at level 9, added up. No source map.                                               |
| `clientCss`    | The `.css` files, the same way                                                                                                        |
| `clientChunks` | How many `.js` files the public folder has                                                                                            |
| `server`       | The `.js` files outside the public folder, uncompressed. Of the first runtime only when the build has several.                        |
| `packed`       | The archive `alepha pack` makes                                                                                                       |
| `dependencies` | The packages the build bundled, from `dist/sbom.cdx.json`. Needs [`build.sbom`](/docs/cli-commands-build#software-bill-of-materials). |

A figure the build does not have is left out, never written as 0. When a run builds an app twice, for a second runtime say, the first build is the app's, and the later one is reported under the name of its step. An app built inside a `test` step, by a spec that tries it, is not reported.

Two builds of one commit do not weigh the very same: the entry file holds the build's date, so its hash changes, and with it the name other files call it by. Measured on an app of 609 chunks built in two folders, the client JavaScript differed by 0.03%, the server by 18 bytes and the archive by 0.2%. A change smaller than that says nothing.

A repository whose `verify` is a command of its own records it with the same service:

```typescript
import { $inject, z } from "alepha";
import { VerifyReporter } from "alepha/cli";
import { $command } from "alepha/command";

export class RepositoryCommands {
  reporter = $inject(VerifyReporter);

  verify = $command({
    flags: z.object({ report: z.boolean().optional() }),
    handler: ({ run, flags, root }) =>
      this.reporter.record({ root, enabled: flags.report }, async () => {
        await run("yarn lint");
        await run(["yarn typecheck", "yarn test"]);
        await run("yarn build");
      }),
  });
}
```

## This repository's inner loop

The Alepha monorepo overrides verification: `yarn v` installs dependencies, runs the docs generators (`yarn gen`) and lint, then typecheck and the four `check:*` audits in parallel, then `yarn test` (every spec on Bun, then the `*.node.spec` ones on Vitest), then the MQTT contract suite against a Mosquitto broker (`test:broker`). It neither cleans nor builds. Docker test services must be running, and a shared lock serializes runs across worktrees. Generated docs must be reviewed and staged before `check:docs` passes.

The release gate is the repository's Verify workflow. It runs on the `lore/land` branch, where changes are stacked before they reach `main`, and on pull requests, not on a plain branch push: checks, the test shards, the MQTT contract, app e2e, the accessibility scan and CLI e2e. A green local pipeline cannot catch every build, SSR or browser regression. Follow the repository's `AGENTS.md` to land a change.

## Local feedback and deployment

Use individual checks for quick feedback while changing code:

```bash
alepha lint
alepha typecheck
alepha test
alepha db migrations check
```

Build the runtime artifact and run the project's integration checks separately when its verification pipeline does not cover them:

```bash
alepha build --runtime workerd
```

That plain Worker build needs no cloud credentials. With explicit [infra configuration](/docs/cli-plugins-infra), `alepha deploy` runs authentication, provisioning, build, migration, deployment and secret handling. `--prebuilt` preserves that lifecycle while refreshing deploy configuration around an existing bundle. `alepha infra deploy` instead authenticates and calls only the adapter's deploy step against a suitable existing artifact.

## Failures

Read the failing step's output, correct the cause, and rerun the required pipeline. Exit code zero means its configured checks passed; it does not prove that a deployment works. Keep tests and migration checks in the project's CI, and include build/e2e coverage for the behavior being shipped.
