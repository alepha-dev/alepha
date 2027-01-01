# Before Commit

Every code change must pass linting, type checking, and tests before being committed.

A project created by `alepha init` has a script for each check in its `package.json`: `lint`, `typecheck`, `test`, `build` and `verify` each run the `alepha` command of the same name. The tools come with `alepha`, so there is nothing else to install or configure. This page names those of the default toolchain, `node`: oxlint, oxfmt, tsrs and Vitest. With `toolchain: "bun"` in `alepha.config.ts`, the same commands run `bun lint` and `bun fmt`, `bun lint --type-check` and `bun test`: see [Two toolchains](/docs/cli-commands-toolchain#two-toolchains). To keep the tools between CI runs, see [Where the tools live](/docs/cli-commands-toolchain#where-the-tools-live).

## Required Checks

Run these three commands after every modification:

```bash
npm run lint       # Lint, then format (auto-fixes)
npm run typecheck  # TypeScript type checking, no emit
npm run test       # Run the test suite
```

If any command fails, fix the issue before committing. Do not skip these steps.

## Full Verification

`alepha verify` runs the full pipeline:

```mermaid
flowchart TD
  clean[clean] --> lint[lint] --> check[check] --> tc[typecheck] --> hasTests{spec files?}
  hasTests -->|yes| test[test] --> db[db migrations check]
  hasTests -->|no| db
  db --> expo{Expo project?}
  expo -->|no| build[build] --> hasE2e{e2e specs?}
  expo -->|yes| clean2[clean]
  hasE2e -->|yes| e2e[e2e] --> clean2
  hasE2e -->|no| clean2
```

Each step is the `alepha` command of the same name, and the first one to fail stops the pipeline.

`check` is `alepha check`: it refuses the constructs that break what the framework promises, such as a `Date.now()` a test cannot move or a `vi.mock()` that bypasses the container. See [Conventions](/docs/guides-testing-conventions). `check: false` in `alepha.config.ts` removes the step.

The `verify` key of `alepha.config.ts` skips any other step, adds tasks of your own such as a smoke test, or replaces the sequence: see [Changing the pipeline](/docs/cli-commands-verify#changing-the-pipeline).

The `test` step is skipped when the project has no tests, and `build` is skipped for Expo projects. `e2e` is skipped when the project has no Playwright specs in `e2e/`, and for Expo projects: see [End-to-End Tests](/docs/guides-testing-e2e-tests). `db migrations check` always runs: it returns cleanly when the app has no database, so a project with entities and no migrations fails here instead of in production - that is deliberate. This is the same pipeline you should use in CI. Run it before opening a pull request:

```bash
npm run verify
```

In a repository of several apps, run it at the root: it checks each of them. See [At the root of a workspace](/docs/cli-commands-verify#at-the-root-of-a-workspace).

## What Each Command Does

### lint

On toolchain `node`, uses [oxlint](https://oxc.rs/docs/guide/usage/linter.html) with `--fix`, then [oxfmt](https://oxc.rs/docs/guide/usage/formatter.html). Automatically formats code, sorts imports, and applies lint rules; correctness findings it cannot fix stop the run. No configuration needed. In Lore CI, `alepha verify` also fails when this step rewrites a file, so commit what it changed.

### typecheck

On toolchain `node`, runs [tsrs](https://github.com/oxc-project/tsrs), a TypeScript 7 checker that comes with `alepha` (`oxlint --type-aware --type-check`, with no lint rules), not `tsc`. Catches type errors without producing output files. Each file is checked under its nearest `tsconfig.json`.

### test

Runs [Vitest](https://vitest.dev/) on toolchain `node`, `bun test` on toolchain `bun`. Specs live in `test/` or co-located as `*.spec.ts`; browser tests use the `*.browser.spec.ts(x)` extension with a jsdom project under `test` in `alepha.config.ts` (see [React Tests](/docs/guides-testing-react-tests)).

### build

Part of `alepha verify` rather than the per-commit trio. Builds the project for production; build failures are verification failures - if it can't build, it can't ship.

## Verbose Output

For detailed output from any Alepha CLI command, pass `--verbose`:

```bash
npx alepha build --verbose
```

It raises the log level to `trace` (framework internals included), switches to the `pretty` format, and streams the output of each step (the linter, the type checker, the tests, Vite) live instead of capturing it. Failures keep their stack trace. It is opt-in: nothing turns it on for you, an agent session included. See [Logging](/docs/guides-core-logging) for the formats and levels.

## Follow a Run from Another Program

Set `ALEPHA_PROGRESS_FILE` to a file path and a run writes its progress there, one JSON object per line, while it goes on. A dashboard, an editor or an agent runner reads the file and shows the steps without parsing the terminal output.

```bash
ALEPHA_PROGRESS_FILE=/tmp/verify.ndjson npx alepha verify
```

| `kind`    | Written by                           | Holds                                                                                                               |
| --------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `steps`   | `alepha verify`                      | Every step with its `state` (`pending`, `running`, `passed`, `failed`) and its duration `ms`                        |
| `output`  | `alepha verify`                      | The last lines the step at index `step` printed                                                                     |
| `tests`   | `alepha test` (Vitest or `bun test`) | `passed`, `failed` and `skipped` tests, `filesDone` out of `files`, and the `shard` when the run is one slice of it |
| `failure` | `alepha test` (Vitest or `bun test`) | A failing test: `name`, `file`, `line` and `message`, as soon as it fails                                           |

Each line carries the `run` it belongs to. A test run started by a step also carries `parent`, `<run>:<step index>`. A `steps` or `tests` line replaces the previous one of the same run. On `bun test`, the `failure` line of a test that timed out, or of a file that did not load, comes when its pass ends. Without the variable nothing is written, and a file that cannot be written never fails the run.

`alepha test` reports by itself. When you run `vitest` directly, add the plugin to your config, in every entry of `projects` if you have several:

```ts
import { progressPlugin } from "alepha/testing/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({ plugins: [progressPlugin()] });
```

A command of your own reports its `run` steps with `progress: true`:

```ts
class ProjectCommands {
  verify = $command({
    progress: true,
    handler: async ({ run }) => {
      run.plan(["yarn lint", "yarn test"]);
      await run("yarn lint");
      await run("yarn test");
    },
  });
}
```

`run.plan` is optional: it names the steps before they start, so a reader sees what is left.
