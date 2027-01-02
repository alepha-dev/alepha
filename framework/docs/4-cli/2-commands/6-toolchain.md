# Toolchain Commands

Test, lint, typecheck, clean. The everyday commands, each backed by a tool that comes with `alepha`: your project never declares Vitest, oxlint, oxfmt, Bun or a TypeScript checker as dependencies, and upgrading `alepha` moves the whole toolchain at once.

## Two toolchains

`toolchain` in `alepha.config.ts` says which tools check, build and serve the app:

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  toolchain: "bun", // or "node", the default
});
```

| Command                       | `node` (the default)             | `bun`                      |
| ----------------------------- | -------------------------------- | -------------------------- |
| `alepha lint`                 | oxlint, then oxfmt               | `bun lint`, then `bun fmt` |
| `alepha typecheck`            | `tsrs`                           | `bun lint --type-check`    |
| `alepha test`                 | Vitest                           | `bun test`                 |
| `alepha test --coverage`      | `@vitest/coverage-v8`            | `bun test --coverage`      |
| `alepha db migrations create` | formats the migration with oxfmt | formats it with `bun fmt`  |
| `alepha build`                | Vite                             | `Bun.build`                |
| `alepha dev`                  | Vite, with hot reload            | `Bun.serve`, no hot reload |
| `alepha e2e`                  | Playwright                       | Playwright                 |

The commands, their options and `alepha.config.ts` are the same on both: `lint`, `fmt` and `test` mean the same thing, and a spec still imports `vitest`.

- **Nothing to install.** `alepha` installs Bun 1.5.0 beside its other tools, and never uses the `bun` of your machine: two versions would lint and format one commit differently. See [Where the tools live](#where-the-tools-live).
- **It is not what the app runs on.** That is [`build.runtime`](/docs/cli-commands-build), and the two are independent: an app checked and built with Bun still ships on Node.js by default. The package manager is a third choice, also independent.
- **A workspace has one toolchain.** Set it in the `alepha.config.ts` of the root, and every app follows it. An app that sets another value is refused.
- **`ALEPHA_TOOLCHAIN`** overrides the setting for one command: `ALEPHA_TOOLCHAIN=bun alepha verify`.

A new project takes it from the start with [`alepha init --toolchain bun`](/docs/cli-commands-init).

### Build and dev on toolchain `bun`

`alepha build` writes the same `dist/` with Bun's bundler, for every runtime, Tailwind included. Expect a faster build, and client JavaScript a few percent larger than Vite's.

`alepha dev` has no hot reload: save, then reload the page, and the request rebuilds what changed. A build that fails answers with the error.

Neither loads Vite, so `vite.config.*` and the `vite` key of `alepha.config.ts` are not read. The `bun` key takes their place:

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  toolchain: "bun",
  bun: {
    publicDir: "assets/public", // "public" by default, false for none
    external: ["sharp"], // packages the server bundle leaves to node_modules
    plugins: [], // Bun.build plugins
  },
});
```

These are not supported on `bun`:

- CSS modules, in `alepha dev` and in prerendered pages.
- A base path other than `/`.
- Files a Vite plugin adds to the build, such as generated favicons: put them in `public/`.
- An app that serves HTTPS itself under `alepha dev`.
- Workers and assets that a dependency loads through `new URL(..., import.meta.url)`.
- The dev page of an [MCP view](/docs/guides-ai-mcp).

`alepha db migrations`, `alepha gen`, `alepha docs` and [Capacitor](/docs/guides-deployment-capacitor) still use Vite.

### Switch an existing app

1. Try it, with nothing changed: `ALEPHA_TOOLCHAIN=bun alepha verify`.
2. In the specs, replace the Node.js provider names, as the [table of differences](/docs/guides-testing-unit-tests#on-toolchain-bun) shows.
3. Move what a Vitest config file, or the `[test]` section of a `bunfig.toml`, holds to `test` in `alepha.config.ts`, and delete the file. `alepha test` names each file it does not read.
4. Move what a `vite.config.*` or the `vite` key holds to the [`bun` key](#build-and-dev-on-toolchain-bun), and try `ALEPHA_TOOLCHAIN=bun alepha build`.
5. Set `toolchain: "bun"`.

The first `alepha lint` may touch a few files. `bun fmt` lays out four things differently from oxfmt: a union after the `?` or `:` of a conditional type, a comma expression in parentheses, a call chain with a comment inside, and a callback with destructured parameters whose first line is exactly 80 columns wide. `bun lint` runs the same rules and may report a few more findings.

## test

Run the specs with Vitest, or with `bun test` on toolchain `bun`.

```bash
alepha test                       # run everything
alepha test user                  # only specs whose path matches "user"
alepha test test/auth.spec.ts     # a single file
```

| Flag              | Description                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config`, `-c`  | Path to a Vitest config file. Toolchain `node` only                                                                                                                                                        |
| `--shard`         | One slice of the spec files, `<index>/<count>` (e.g. `2/6`): one leg of a CI matrix                                                                                                                        |
| `--dialect`       | Run the specs on `sqlite` or `postgres`. `postgres` moves every spec with no `DATABASE_URL`, or an in-memory SQLite one, onto the server `POSTGRES_TEST_URL` names (required), each in a schema of its own |
| `--project`, `-p` | Only run these Vitest projects, comma-separated. Accepts globs (`api*`). Toolchain `node` only                                                                                                             |
| `--coverage`      | Measure coverage and write `coverage/coverage-summary.json` and `coverage/test-results.json`. See [Coverage](/docs/guides-testing-unit-tests#coverage)                                                     |

Extra arguments go through an environment variable, `VITEST_ARGS` or `BUN_TEST_ARGS`:

```bash
VITEST_ARGS="--bail 1" alepha test   # toolchain "node"
BUN_TEST_ARGS="--bail" alepha test   # toolchain "bun"
```

Write specs in `test/` or co-locate them as `*.spec.ts` next to your source - both are picked up. `alepha test` supplies the defaults (`root`, `globals: true`, tsconfig path aliases, Tailwind) with no `vite.config.ts` required; override them under `test` in `alepha.config.ts`. On `node`, a `vite.config.ts` continues to work.

On `bun`, the specs run in two passes, server then browser, on Bun's providers. [On toolchain `bun`](/docs/guides-testing-unit-tests#on-toolchain-bun) says what that changes.

## e2e

Run the browser tests of `e2e/` with Playwright, on the built app and an empty database.

```bash
alepha e2e
```

[End-to-End Tests](/docs/guides-testing-e2e-tests) describes the command, its options and its helpers.

## lint

Lint with [oxlint](https://oxc.rs/docs/guide/usage/linter.html), then format with [oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) - two passes of one command. On toolchain `bun`, `bun lint` and `bun fmt` do the same work, from the same configuration:

```bash
alepha lint
```

The linter applies every fix it can and reports what is left; the formatter then formats and sorts imports. The order matters, because a lint fix (dropping an unused import, unwrapping a spread) rewrites code without regard for line width - formatting afterwards is what leaves the tree in a state the next `alepha lint` agrees with.

Lint findings in the `correctness` category are **errors**, so `alepha lint` exits non-zero on a real bug and CI stops. Formatting differences are never an error - they are just fixed.

Alepha owns the base configurations of both, in oxlint's and oxfmt's formats, which Bun reads too, so projects carry no `.oxlintrc.json` or `.oxfmtrc.json` of their own and upgrading `alepha` brings updated rules automatically:

- **Linter base**: `correctness` as errors across TypeScript, React, import, promise, unicorn and Vitest plugins, with `typeAware: true` and a handful of rules tuned for Alepha's DI container and Vitest fixtures (`typescript/unbound-method` is off in spec files).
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

It runs through [tsrs](https://github.com/oxc-project/tsrs), or Bun on toolchain `bun`: the same checker that runs `alepha lint`'s type-aware rules. It reports the same diagnostics as `tsc --noEmit`. Each file is checked under its nearest `tsconfig.json`, and only files under the current directory are reported: in a monorepo, run it in each workspace or once at the root.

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

The tools weigh too much to install in every project, so `alepha` keeps one copy per machine. The first command that needs them installs them, at the exact versions your version of `alepha` was tested with:

```
~/.cache/alepha/tools/<hash>-<platform>-<arch>/
```

Each toolchain has its own folder, installed only when a project uses it:

| Toolchain | Tools                                                             | Size                                                    |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------------- |
| `node`    | Vite, Vitest, Playwright, oxlint, oxfmt, `tsrs` and their plugins | About 140 MB                                            |
| `bun`     | Bun 1.5.0, Vite, Playwright and their plugins                     | About 215 MB, of which Bun is 130 to 150 MB by platform |

Projects whose versions of `alepha` use the same tools share a folder. The install uses npm, or Bun where npm is missing, and reads the registry from your project's `.npmrc`. It needs the network once; after that, commands work offline.

Specs import `vitest` and `@playwright/test`, so `alepha` links `@playwright/test`, `vite`, `vitest`, `oxlint` and `oxfmt` into your project's `node_modules`. On toolchain `bun`, the links to `vitest`, `oxlint` and `oxfmt` hold their types only, for TypeScript and your editor. Installing your dependencies may remove the links, and the next `alepha` command puts them back. If your editor cannot find `vitest` in a fresh clone, run any of `alepha lint`, `alepha typecheck` or `alepha test`.

| To                          | Do                                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use your own copy of a tool | Add it to your `package.json`, at the same major version. It is used instead of the shared one. Bun is used only at the exact version `alepha` pins |
| Move the folder             | Set `ALEPHA_TOOLS_DIR`, or `XDG_CACHE_HOME` for every cache                                                                                         |
| Free the space              | Delete `~/.cache/alepha/tools`. The next command installs what it needs                                                                             |

`@tailwindcss/vite` is among the shared tools, and `@vitest/coverage-v8` on `node`: a project that uses Tailwind only needs `tailwindcss`. If yours still lists them, remove them, since npm installs Vite and Vitest in the project to satisfy them.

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
