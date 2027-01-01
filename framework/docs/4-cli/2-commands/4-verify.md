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

The first failure stops the pipeline. This checks the app's default build, not every runtime, deployed environment or SSR response. There are no verify flags: the `verify` key of `alepha.config.ts` changes the pipeline. Project CLI extensions can replace the command.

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

A task is a command string, or `{ name, run }` to show it under a name. A task that fails stops the pipeline like a built-in step. The final clean runs before the `after` tasks, so one that needs the built `dist/` builds it itself, or the config sets `clean: false`.

`check: false` at the top level of the config still removes the conventions check too (see [Conventions](/docs/guides-testing-conventions)).

## This repository's inner loop

The Alepha monorepo overrides verification: `yarn v` installs dependencies, runs the docs generators (`yarn gen`) and lint, then typecheck and the four `check:*` audits in parallel, then the Node and Bun test lanes, then the MQTT contract suite against a Mosquitto broker (`test:broker`). It neither cleans nor builds. Docker test services must be running, and a shared lock serializes runs across worktrees. Generated docs must be reviewed and staged before `check:docs` passes.

The repository's branch CI is the release gate: checks, six test jobs, app e2e and CLI e2e. A green local pipeline cannot catch every build, SSR or browser regression. Follow the repository's `AGENTS.md`, push the branch, and read the complete CI result before landing it.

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
