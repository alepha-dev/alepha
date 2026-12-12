import { randomBytes } from "node:crypto";

import { $inject, Alepha, type State } from "alepha";
import { FileSystemProvider } from "alepha/system";

import { type FmtOptions, fmtOptions } from "../atoms/fmtOptions.ts";
import { type LintOptions, lintOptions } from "../atoms/lintOptions.ts";

/**
 * Alepha's base oxlint and oxfmt configurations, merged with any `lint` / `fmt`
 * overrides declared in `alepha.config.ts`.
 *
 * Projects carry no `.oxlintrc.json` or `.oxfmtrc.json` of their own: bumping
 * `alepha` is how every project picks up new rules and fixes.
 *
 * The merged config is written to a temporary dotfile at the project root for
 * the duration of the command and deleted in `finally`, rather than under
 * `node_modules/.alepha/` or `.gen/`: both oxlint and oxfmt anchor
 * `ignorePatterns` and `overrides[].files` to the directory containing the
 * `-c` file, and oxfmt refuses to match files outside that directory at all.
 */
export class OxcConfigService {
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * Build a per-run filename at the project root so concurrent runs never
   * clobber each other's temporary config file.
   */
  protected tempConfigFileName(kind: "oxlint" | "oxfmt"): string {
    return `.alepha-${kind}.${process.pid}.${randomBytes(4).toString("hex")}.json`;
  }

  /**
   * Alepha's base oxlint configuration: the linter half of `alepha lint`.
   *
   * Only the `correctness` category, and it is an error: a lint gate nobody can
   * pass is a lint gate nobody keeps. The wider categories are not a matter of
   * taste here: `suspicious` + `perf` across every plugin reports thousands of
   * findings on a real app, `react/react-in-jsx-scope` alone accounting for most
   * of them because it predates the automatic JSX runtime every Alepha project
   * compiles with.
   *
   * The rules turned off below are the ones whose premise does not hold in an
   * Alepha app, each for a reason a future reader can check. Everything else is
   * left alone deliberately: a project should fail on a real bug and on nothing
   * else.
   *
   * `ignorePatterns` carries `node_modules` alongside the command-line
   * `--ignore-pattern node_modules` because oxlint has no built-in exclusion
   * for it, unlike oxfmt, and falls back on whatever ignore files it happens to
   * find.
   */
  public getBaseLintConfig(): LintOptions {
    return {
      categories: {
        correctness: "error",
      },
      options: {
        // Rules that read types, such as `no-floating-promises`, through the
        // `tsgolint` binary that ships embedded in `alepha`.
        typeAware: true,
      },
      ignorePatterns: ["node_modules", "dist", ".gen"],
      plugins: [
        "typescript",
        "unicorn",
        "oxc",
        "react",
        "import",
        "promise",
        "vitest",
      ],
      rules: {
        // Alepha's hooks take primitives out of the DI container. Those are stable
        // for the lifetime of the container, and the rule has no way to know it.
        "react-hooks/exhaustive-deps": "off",
        // The latest-ref pattern (`ref.current = props.onChange`), refs used to
        // carry a value across renders precisely so re-rendering is NOT triggered,
        // and refs passed down as a `ref` prop all read as violations. The rule
        // encodes React Compiler semantics, which Alepha does not opt into.
        "react/refs": "off",
        // Reports where React Compiler would have to skip a component. Alepha does
        // not compile with React Compiler, so the diagnostic describes an
        // optimisation that was never going to happen.
        "react/preserve-manual-memoization": "off",
        // Fires on `{Icon && <Icon />}` where `Icon` came out of a lookup table.
        // The rule cannot follow the lookup and reads the capitalised local as a
        // component built during render.
        "react/static-components": "off",
        // Vitest's `expect` takes an optional message as its second argument,
        // which Jest's does not; the rule defaults to Jest's arity.
        "vitest/valid-expect": ["error", { maxArgs: 2 }],
        // Jest-era aliases such as `toThrowError`, which Vitest 5 deprecates in
        // favour of `toThrow`: the same matcher, and `oxlint --fix` rewrites it.
        "vitest/no-alias-methods": "error",
        // A test may take `expect` from the test fixture
        // (`it("…", ({ expect }) => …)`) instead of importing it, and the rule
        // counts assertions by identifier, so it reports such a test, full of
        // assertions, as having none.
        "vitest/expect-expect": "off",
      },
      overrides: [
        {
          // A test reads a method without calling it on purpose, as in
          // `expect(alepha.inject).toBeTypeOf("function")`, which the type-aware
          // rule cannot tell from the bug it hunts. It stays on for the source.
          files: ["**/*.spec.ts", "**/*.spec.tsx", "**/test/**"],
          rules: {
            "typescript/unbound-method": "off",
          },
        },
      ],
    };
  }

  /**
   * Alepha's base oxfmt configuration: the formatter half of `alepha lint`.
   *
   * Two spaces at 80 columns, double quotes, semicolons, trailing commas: the
   * shape Alepha's own sources are written in, so a project reads the same as
   * the framework it imports. These are spelled out rather than left to
   * oxfmt's defaults because the defaults are Prettier's, and one of them (tabs)
   * disagrees with the `.editorconfig` `alepha init` writes.
   *
   * `sortImports` replaces what Biome's `organizeImports` assist used to do. The
   * default groups (node builtins, then packages, then internal, then relative)
   * are what a hand-sorted file already looks like; the visible change is a blank
   * line between the groups.
   *
   * `dist` and `.gen` are ignored because they are build output: oxfmt already
   * skips anything `.gitignore` lists, so this only matters for a project that
   * commits either one.
   */
  public getBaseFmtConfig(): FmtOptions {
    return {
      useTabs: false,
      tabWidth: 2,
      printWidth: 80,
      singleQuote: false,
      semi: true,
      trailingComma: "all",
      sortImports: true,
      ignorePatterns: [
        "dist",
        ".gen",
        "public",
        ".playwright",
        "playwright-report",
        "test-results",
      ],
    };
  }

  /**
   * Merge project `lint` overrides over Alepha's base oxlint configuration.
   *
   * - `categories`, `options`, `rules`, `env`, `globals`, `settings`: merged by
   *   key (setting a base rule to `"off"` disables it).
   * - `plugins`: union, base order preserved.
   * - `ignorePatterns`: appended, deduplicated.
   * - `overrides`: appended.
   */
  public resolveLintConfig(
    overrides: LintOptions = this.alepha.get(lintOptions),
    extraIgnorePatterns: string[] = [],
  ): LintOptions {
    const base = this.getBaseLintConfig();
    const pluginIgnores = this.getPluginIgnorePatterns();

    const merged: LintOptions = {
      ...overrides,
      categories: {
        ...base.categories,
        ...overrides.categories,
      },
      options: {
        ...base.options,
        ...overrides.options,
      },
      ignorePatterns: this.dedupe([
        ...(base.ignorePatterns ?? []),
        ...pluginIgnores,
        ...extraIgnorePatterns,
        ...(overrides.ignorePatterns ?? []),
      ]),
      plugins: this.dedupe([
        ...(base.plugins ?? []),
        ...(overrides.plugins ?? []),
      ]),
      rules: {
        ...base.rules,
        ...overrides.rules,
      },
      overrides: [...(base.overrides ?? []), ...(overrides.overrides ?? [])],
    };

    if (base.env || overrides.env) {
      merged.env = { ...base.env, ...overrides.env };
    }
    if (base.globals || overrides.globals) {
      merged.globals = { ...base.globals, ...overrides.globals };
    }
    if (base.settings || overrides.settings) {
      merged.settings = { ...base.settings, ...overrides.settings };
    }

    return merged;
  }

  /**
   * Merge project `fmt` overrides over Alepha's base oxfmt configuration.
   *
   * - Scalar options: overrides replace the base.
   * - `ignorePatterns`: appended, deduplicated.
   * - `overrides` and `associations`: appended.
   */
  public resolveFmtConfig(
    overrides: FmtOptions = this.alepha.get(fmtOptions),
    extraIgnorePatterns: string[] = [],
  ): FmtOptions {
    const base = this.getBaseFmtConfig();
    const pluginIgnores = this.getPluginIgnorePatterns();

    const merged: FmtOptions = {
      ...base,
      ...overrides,
      ignorePatterns: this.dedupe([
        ...(base.ignorePatterns ?? []),
        ...pluginIgnores,
        ...extraIgnorePatterns,
        ...(overrides.ignorePatterns ?? []),
      ]),
    };

    if (base.overrides?.length || overrides.overrides?.length) {
      merged.overrides = [
        ...(base.overrides ?? []),
        ...(overrides.overrides ?? []),
      ];
    }
    if (base.associations?.length || overrides.associations?.length) {
      merged.associations = [
        ...(base.associations ?? []),
        ...(overrides.associations ?? []),
      ];
    }

    return merged;
  }

  /**
   * Write the merged oxlint config to a temporary file at `root`, invoke `fn`
   * with its path, and always remove the file afterwards.
   */
  public async withLintConfig<T>(
    root: string,
    fn: (configPath: string) => Promise<T>,
  ): Promise<T> {
    const fileName = this.tempConfigFileName("oxlint");
    const config = this.resolveLintConfig(this.alepha.get(lintOptions), [
      ".alepha-ox*.json",
      fileName,
    ]);
    return await this.withTempConfig(root, fileName, config, fn);
  }

  /**
   * Write the merged oxfmt config to a temporary file at `root`, invoke `fn`
   * with its path, and always remove the file afterwards.
   */
  public async withFmtConfig<T>(
    root: string,
    fn: (configPath: string) => Promise<T>,
  ): Promise<T> {
    const fileName = this.tempConfigFileName("oxfmt");
    const config = this.resolveFmtConfig(this.alepha.get(fmtOptions), [
      ".alepha-ox*.json",
      fileName,
    ]);
    return await this.withTempConfig(root, fileName, config, fn);
  }

  protected async withTempConfig<T>(
    root: string,
    fileName: string,
    config: unknown,
    fn: (configPath: string) => Promise<T>,
  ): Promise<T> {
    const configPath = this.fs.join(root, fileName);
    await this.fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
    try {
      return await fn(configPath);
    } finally {
      await this.fs.rm(configPath, { force: true }).catch(() => null);
    }
  }

  /**
   * Ignore patterns contributed by optional CLI plugins when mounted in
   * `alepha.config.ts` (read by atom key to avoid circular package imports).
   */
  protected getPluginIgnorePatterns(): string[] {
    const patterns: string[] = [];

    const vendor = this.alepha.store.get(
      "alepha.cli.vendor.options" as keyof State,
    ) as { dir?: string } | undefined;
    if (vendor) {
      patterns.push(`${vendor.dir ?? ".vendor"}/**`);
    }

    // Native projects generated by `@alepha/capacitor` hold Xcode/Gradle JSON
    // and sources that oxfmt/oxlint must not rewrite.
    const capacitor = this.alepha.store.get(
      "alepha.capacitor.options" as keyof State,
    );
    if (capacitor) {
      patterns.push("ios", "android");
    }

    return patterns;
  }

  protected dedupe<T>(items: T[]): T[] {
    return Array.from(new Set(items));
  }
}
