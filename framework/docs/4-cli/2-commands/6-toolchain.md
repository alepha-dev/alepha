# Toolchain Commands

Test, lint, typecheck, clean. The everyday commands, each backed by a tool that comes with `alepha` - your project never declares Vitest, oxlint, oxfmt, or a TypeScript checker as dependencies, and upgrading `alepha` moves the whole toolchain at once.

## test

Run tests with Vitest.

```bash
alepha test                       # run everything
alepha test user                  # only specs whose path matches "user"
alepha test test/auth.spec.ts     # a single file
```

| Flag              | Description                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config`, `-c`  | Path to a Vitest config file                                                                                                                                                                               |
| `--shard`         | One slice of the spec files, `<index>/<count>` (e.g. `2/6`): one leg of a CI matrix                                                                                                                        |
| `--dialect`       | Run the specs on `sqlite` or `postgres`. `postgres` moves every spec with no `DATABASE_URL`, or an in-memory SQLite one, onto the server `POSTGRES_TEST_URL` names (required), each in a schema of its own |
| `--project`, `-p` | Only run these Vitest projects, comma-separated. Accepts globs (`api*`)                                                                                                                                    |
| `--coverage`      | Measure coverage and write `coverage/coverage-summary.json` and `coverage/test-results.json`, keeping the HTML report                                                                                      |

Extra Vitest arguments go through the `VITEST_ARGS` environment variable:

```bash
VITEST_ARGS="--coverage" alepha test
```

Write specs in `test/` or co-locate them as `*.spec.ts` next to your source - both are picked up. `alepha test` supplies Alepha's Vitest defaults (`root`, `globals: true`, tsconfig path aliases, Tailwind) with no `vite.config.ts` required; override Vitest options under `test` in `alepha.config.ts` (or keep a `vite.config.ts`, which continues to work).

## e2e

Run the browser tests of `e2e/` with Playwright, on the built app and an empty database.

```bash
alepha e2e
```

[End-to-End Tests](/docs/guides-testing-e2e-tests) describes the command, its options and its helpers.

## lint

Lint with [oxlint](https://oxc.rs/docs/guide/usage/linter.html), then format with [oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) - two passes of one command:

```bash
alepha lint
```

`oxlint --fix` applies every fix it can and reports what is left; `oxfmt` then formats and sorts imports. The order matters, because a lint fix (dropping an unused import, unwrapping a spread) rewrites code without regard for line width - formatting afterwards is what leaves the tree in a state the next `alepha lint` agrees with.

Lint findings in the `correctness` category are **errors**, so `alepha lint` exits non-zero on a real bug and CI stops. Formatting differences are never an error - they are just fixed.

Alepha owns the base oxlint and oxfmt configurations, so projects carry no `.oxlintrc.json` or `.oxfmtrc.json` of their own and upgrading `alepha` brings updated rules automatically:

- **Linter base**: `correctness` as errors across TypeScript, React, import, promise, unicorn and Vitest plugins, with `typeAware: true` (through `tsrs`) and a handful of rules tuned for Alepha's DI container and Vitest fixtures (`typescript/unbound-method` is off in spec files).
- **Formatter base**: two spaces at 80 columns, double quotes, semicolons, trailing commas, and `sortImports`.

To override rules or formatter options for one project, add `lint` or `fmt` to `alepha.config.ts`:

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  lint: {
    rules: {
      "no-console": "error",
      "vitest/no-alias-methods": "off",
    },
  },
  fmt: {
    printWidth: 100,
  },
});
```

`lint.rules`, `lint.categories` and `lint.options` merge by key over the base (so you can turn a base rule off), `lint.plugins` unions with the base, and `ignorePatterns` and `overrides` append for both `lint` and `fmt`. Any existing `.oxlintrc.json` or `.oxfmtrc.json` in a project is ignored with a warning; move any overrides into `alepha.config.ts` and delete the files.

## check

Check the source against the framework's conventions: no `Date.now()`, no bare `Error`, no error class, no `zod` import, no `vi.mock()`, no test case outside a `describe`, no `toThrowError()` (a deprecated alias of `toThrow()`), no code beside a service class, no browser dialog, and a `$job` name that is a literal `<domain>.<action>` in lowercase kebab-case. The [Conventions guide](/docs/guides-testing-conventions) explains each rule; the [reference](/docs/reference-conventions) lists them.

```bash
alepha check                     # every rule, the whole project
alepha check src/api             # one file or directory
alepha check --rule no-date-now  # one rule (comma-separated for several)
alepha check --json              # [{ file, line, column, rule, message, fix }]
alepha check --list              # the rules, with their state in this project
```

It exits non-zero on any finding, and reads the source without booting the app. A genuine exception carries `// alepha-allow <rule>: <reason>` on the line above it. The `check` key of `alepha.config.ts` turns one rule `off` (`check: { rules: { "no-module-code": "off" } }`) or hides paths from every rule (`ignore`); `check: false` removes the step from `alepha verify` only.

## typecheck

Run the TypeScript 7 type checker with no emit. Alias: `alepha tc`.

It runs through [tsrs](https://github.com/oxc-project/tsrs), the same checker that runs `alepha lint`'s type-aware rules, and reports the same diagnostics as `tsc --noEmit`. Each file is checked under its nearest `tsconfig.json`, and only files under the current directory are reported: in a monorepo, run it in each workspace or once at the root.

```bash
alepha typecheck
```

A `tsconfig.json` is created if missing.

## clean

Remove the build output directory (`dist/` by default, or `build.output.dist` from your config).

```bash
alepha clean
```

## Where the tools live

Vite, Vitest, Playwright, oxlint, oxfmt, `tsrs` and their plugins are about 140 MB, so `alepha` keeps one copy per machine instead of one per project. The first command that needs them installs them, at the exact versions your version of `alepha` was tested with:

```
~/.cache/alepha/tools/<hash>-<platform>-<arch>/
```

Projects whose versions of `alepha` use the same tools share a folder. The install uses npm, or Bun where npm is missing, and reads the registry from your project's `.npmrc`. It needs the network once; after that, commands work offline.

Specs import `vitest` and `@playwright/test`, so `alepha` links `@playwright/test`, `vite`, `vitest`, `oxlint` and `oxfmt` into your project's `node_modules`. Installing your dependencies may remove the links, and the next `alepha` command puts them back. If your editor cannot find `vitest` in a fresh clone, run any of `alepha lint`, `alepha typecheck` or `alepha test`.

| To                          | Do                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| Use your own copy of a tool | Add it to your `package.json`, at the same major version. It is used instead of the shared one |
| Move the folder             | Set `ALEPHA_TOOLS_DIR`, or `XDG_CACHE_HOME` for every cache                                    |
| Free the space              | Delete `~/.cache/alepha/tools`. The next command installs what it needs                        |

`@tailwindcss/vite` and `@vitest/coverage-v8` are among the shared tools: a project that uses Tailwind only needs `tailwindcss`. If yours still lists them, remove them, since npm installs Vite and Vitest in the project to satisfy them.

### In CI

A CI runner starts with an empty cache, so it downloads the tools on every run. Cache the folder to avoid it, on GitHub Actions for example:

```yaml
- uses: actions/cache@v6
  with:
    path: ~/.cache/alepha/tools
    key: alepha-tools-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package-lock.json') }}
    restore-keys: alepha-tools-${{ runner.os }}-${{ runner.arch }}-
```

Your lockfile pins `alepha`, and `alepha` pins the tools: it ships the lockfile their install follows, so they do not change until you upgrade it.

## Together

These are the building blocks of [`alepha verify`](/docs/cli-commands-verify), which runs them in order (clean → lint → check → typecheck → test → migrations check → build → e2e → clean). Use them individually for the tight inner loop, and `verify` before you commit.
