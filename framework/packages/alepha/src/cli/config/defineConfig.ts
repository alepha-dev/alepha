import type { Alepha, Service } from "alepha";
import {
  type AppEntryOptions,
  appEntryOptions,
  type BuildOptions,
  buildOptions,
  type CheckOptions,
  checkOptions,
  type DbOptions,
  dbOptions,
  type DesktopOptions,
  desktopOptions,
  type DevOptions,
  devOptions,
  type E2eOptions,
  e2eOptions,
  type FmtOptions,
  fmtOptions,
  type ImageOptions,
  imageOptions,
  type LintOptions,
  lintOptions,
  type MetaOptions,
  metaOptions,
  type TestOptions,
  testOptions,
  type BunOptions,
  bunOptions,
  type Toolchain,
  type VerifyOptions,
  verifyOptions,
  type ViteOptions,
  viteOptions,
} from "alepha/cli";

import { CliConfigValidator } from "./CliConfigValidator.ts";

// ---------------------------------------------------------------------------------------------------------------------

export interface AlephaCliConfig {
  /**
   * Override entry paths.
   */
  entry?: AppEntryOptions;

  /**
   * The tools that lint, format, type check, test, build and serve the app:
   * `"node"` (the default) runs oxlint, oxfmt, `tsrs`, Vitest and Vite, `"bun"`
   * runs Bun's own. Either way `alepha` installs them, Bun included, and
   * Playwright stays the same.
   *
   * On `"bun"`, `alepha build` and `alepha dev` load no Vite: `vite.config.ts`
   * and the `vite` key are not read (see `bun`), and `alepha dev` has no hot
   * reload, an edit shows on the next request.
   *
   * It does not change what the app runs on: that is `build.runtime`.
   *
   * In a workspace, set it at the root only: every app follows it.
   * `ALEPHA_TOOLCHAIN` overrides it for one command.
   *
   * @example toolchain: "bun"
   */
  toolchain?: Toolchain;

  /**
   * Register more services to the Alepha CLI (enhancements, commands, etc.).
   */
  plugins?: Array<Service>;

  /**
   * Configure Alepha build command.
   */
  build?: Omit<BuildOptions, "runtimes">;

  /**
   * Configure `alepha check`, the convention rules: turn a rule `off` by its
   * id, or hide paths from every rule with `ignore` globs. Every rule is on
   * by default. `check: false` removes the step from `alepha verify` and
   * nothing else: `alepha check` typed by hand still runs.
   *
   * @example check: { rules: { "no-module-code": "off" }, ignore: ["src/legacy/**"] }
   */
  check?: false | Omit<CheckOptions, "enabled">;

  /**
   * The database: which migration dialects the app keeps.
   *
   * `alepha init` writes both. An app that only ever runs one database lists
   * that one, and `alepha db` stops generating and checking the other's
   * folder; the built server then refuses to start on the dialect it left out.
   *
   * @example db: { dialects: ["sqlite"] }
   */
  db?: DbOptions;

  /**
   * Configure Alepha dev command.
   */
  dev?: DevOptions;

  /**
   * Overrides merged over Alepha's base linter configuration for `alepha lint`
   * and `alepha verify`, in oxlint's format, which both toolchains read.
   *
   * `rules` and `categories` merge by key (set a base rule to `"off"` to turn
   * it off), `plugins` union, and `ignorePatterns` and `overrides` append.
   *
   * @example lint: { rules: { "no-console": "error" } }
   */
  lint?: LintOptions;

  /**
   * Overrides merged over Alepha's base formatter configuration for `alepha
   * lint` and `alepha verify`, in oxfmt's format, which both toolchains read.
   *
   * Scalar options replace the base, and `ignorePatterns` and `overrides`
   * append.
   *
   * @example fmt: { printWidth: 100 }
   */
  fmt?: FmtOptions;

  /**
   * Extra Vite configuration merged into `alepha dev`, `alepha build` and
   * `alepha test`.
   *
   * Tailwind (`@tailwindcss/vite`) is wired in automatically when
   * `tailwindcss` is installed, so most projects need no `vite.config.ts` and
   * nothing here.
   *
   * @example vite: { plugins: [myVitePlugin()] }
   */
  vite?: ViteOptions;

  /**
   * Options of the bundler `toolchain: "bun"` builds and serves with, in place
   * of the `vite` key and of `vite.config.ts`.
   *
   * @example bun: { publicDir: "../assets/favicon" }
   */
  bun?: BunOptions;

  /**
   * Test options, as Vitest names them, merged over Alepha's defaults (`root`,
   * `globals: true`) when running `alepha test`. On toolchain `"bun"`, an
   * option Bun has no equivalent for is refused by name.
   *
   * @example test: { env: { DATABASE_URL: "sqlite://:memory:" } }
   */
  test?: TestOptions;

  /**
   * Configure `alepha e2e`, the browser tests: the variables of the built app,
   * the other servers it needs, the devices, and Playwright options.
   *
   * @example e2e: { env: { ADMIN_EMAIL: "admin@example.com" }, devices: ["Desktop Chrome", "Pixel 7"] }
   */
  e2e?: E2eOptions;

  /**
   * Customize `alepha verify`: extend the built-in sequence with `before` /
   * `after` tasks, toggle individual built-in steps, or replace the entire
   * sequence with `steps`.
   *
   * @example verify: { after: [{ name: "Smoke", run: "node scripts/smoke.ts" }] }
   */
  verify?: VerifyOptions;

  /**
   * Configure `alepha image`: the base image, the tag, baked env, volumes,
   * OCI labels.
   *
   * ⚠️ **Top level, not `build.docker`.** Config follows the command that
   * reads it, and Docker left `alepha build --target=docker` for `alepha
   * image`. `build.cloudflare` correctly stays under `build`, because
   * `wrangler.jsonc` really is written by the build.
   */
  image?: ImageOptions;

  /**
   * A native macOS window for `alepha compile --desktop`: `name` and
   * reverse-DNS `identifier` (both required), an optional PNG `icon` and
   * `window` options. Read by that command only; it changes nothing about
   * `build`, an ordinary `compile`, or `image`. Needs `@alepha/desktop`.
   */
  desktop?: DesktopOptions;

  /**
   * Override what `alepha.meta` reports about this build.
   *
   * The build resolves version, commit and name on its own, so most apps set
   * nothing. Declare `version` when the git tag is not the answer you want to
   * publish - typically a continuously deployed app, where tags exist only on
   * releases and every other deploy would otherwise report `"latest"`.
   *
   * Baked into the server AND the client bundle at compile time.
   */
  meta?: MetaOptions;

  /**
   * Environment variables to set before running commands.
   *
   * Always use .env files by default, this is only for dynamic values.
   */
  env?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------------------------------

export const defineConfig = (input: AlephaCliConfig) => {
  const config = CliConfigValidator.parse(input);
  const configure = (alepha: Alepha) => {
    if (config.plugins) {
      for (const it of config.plugins) {
        alepha.with(it);
      }
    }

    if (config.env) {
      for (const [key, value] of Object.entries(config.env)) {
        process.env[key] = String(value);
      }
    }

    if (config.build) {
      alepha.set(buildOptions, config.build);
    }

    if (config.check === false) {
      alepha.set(checkOptions, { enabled: false });
    } else if (config.check) {
      alepha.set(checkOptions, { ...config.check, enabled: true });
    }

    if (config.db) {
      alepha.set(dbOptions, config.db);
    }

    if (config.dev) {
      alepha.set(devOptions, config.dev);
    }

    if (config.lint) {
      alepha.set(lintOptions, config.lint);
    }

    if (config.fmt) {
      alepha.set(fmtOptions, config.fmt);
    }

    if (config.vite) {
      alepha.set(viteOptions, config.vite);
    }

    if (config.bun) {
      alepha.set(bunOptions, config.bun);
    }

    if (config.test) {
      alepha.set(testOptions, config.test);
    }

    if (config.e2e) {
      alepha.set(e2eOptions, config.e2e);
    }

    if (config.verify) {
      alepha.set(verifyOptions, config.verify);
    }

    if (config.image) {
      alepha.set(imageOptions, config.image);
    }

    if (config.desktop) {
      alepha.set(desktopOptions, config.desktop);
    }

    if (config.meta) {
      alepha.set(metaOptions, config.meta);
    }

    if (config.entry) {
      alepha.set(appEntryOptions, config.entry);
    }

    return {};
  };

  // Expose the validated config without executing `configure(alepha)` (so
  // Vitest's config loader can read `vite.plugins` and `test` without applying
  // `env` or registering CLI plugins).
  Object.defineProperty(configure, Symbol.for("alepha.cli.config"), {
    value: config,
  });

  return configure;
};
