import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { $inject, Alepha, z } from "alepha";
import { $command, CommandError } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

import { testOptions } from "../atoms/testOptions.ts";
import { viteOptions } from "../atoms/viteOptions.ts";
import {
  COVERAGE_SUMMARY_FILE,
  TEST_RESULTS_FILE,
} from "../helpers/BunTestCoverage.ts";
import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { BunTestRunner } from "../services/BunTestRunner.ts";
import { E2eRunner } from "../services/E2eRunner.ts";
import { ProjectScaffolder } from "../services/ProjectScaffolder.ts";
import { SharedTools } from "../services/SharedTools.ts";
import { TestDefaults } from "../services/TestDefaults.ts";
import { ToolchainResolver } from "../services/ToolchainResolver.ts";
import { ViteUtils } from "../services/ViteUtils.ts";
import { WorkspaceApps } from "../services/WorkspaceApps.ts";

export class TestCommand {
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly e2e = $inject(E2eRunner);
  protected readonly scaffolder = $inject(ProjectScaffolder);
  protected readonly tools = $inject(SharedTools);
  protected readonly viteUtils = $inject(ViteUtils);
  protected readonly workspace = $inject(WorkspaceApps);
  protected readonly toolchain = $inject(ToolchainResolver);
  protected readonly bunTests = $inject(BunTestRunner);
  protected readonly defaults = $inject(TestDefaults);

  protected readonly configFileNames = [
    "vitest.config.ts",
    "vitest.config.mts",
    "vitest.config.cts",
    "vitest.config.js",
    "vitest.config.mjs",
    "vitest.config.cjs",
    "vite.config.ts",
    "vite.config.mts",
    "vite.config.cts",
    "vite.config.js",
    "vite.config.mjs",
    "vite.config.cjs",
  ];

  /**
   * Find an existing `vitest.config.*` or `vite.config.*` in `root`, if any.
   */
  protected async findExistingConfig(
    root: string,
  ): Promise<string | undefined> {
    for (const name of this.configFileNames) {
      const candidate = this.fs.join(root, name);
      if (await this.fs.exists(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  /**
   * Whether a program follows this run through its progress file.
   */
  protected isReported(): boolean {
    return Boolean(this.progressEnv("FILE"));
  }

  protected progressEnv(name: "FILE" | "PARENT"): string | undefined {
    const key = `ALEPHA_PROGRESS_${name}`;
    const value = this.alepha.env[key] ?? process.env[key];
    return value ? String(value) : undefined;
  }

  /**
   * Where the plugin reporting a run is, as this CLI's own copy: the project
   * may not resolve `alepha` from its root.
   */
  protected progressPluginUrl(): string {
    return pathToFileURL(
      createRequire(import.meta.url).resolve("alepha/testing/vitest"),
    ).href;
  }

  /**
   * A Vitest config that is the project's own, plus the plugin reporting the
   * run (`alepha/testing/vitest`).
   *
   * A plugin and not `--reporter`: a reporter named on the command line
   * replaces the ones the project's config chose.
   */
  protected async writeReportedConfig(
    root: string,
    existingConfig: string,
  ): Promise<string> {
    const { from } = await this.tools.locate("vite", root);
    const viteUrl = pathToFileURL(createRequire(from).resolve("vite")).href;
    const source = `import { loadConfigFromFile, mergeConfig } from ${JSON.stringify(viteUrl)};
import { progressPlugin } from ${JSON.stringify(this.progressPluginUrl())};

export default async (env) => {
  const loaded = await loadConfigFromFile(
    env,
    ${JSON.stringify(this.fs.resolve(existingConfig))},
    ${JSON.stringify(this.fs.resolve(root))},
  );
  return mergeConfig(loaded?.config ?? {}, { plugins: [progressPlugin()] });
};
`;
    return await this.utils.writeConfigFile(
      "vitest.progress.config.mjs",
      source,
      root,
    );
  }

  /**
   * Resolve the `--config` argument for Vitest.
   *
   * - Explicit `--config` / `-c` wins untouched.
   * - A project that keeps its own `vitest.config.*` or `vite.config.*` and
   *   declares neither `test` nor `vite.plugins` in `alepha.config.ts` lets
   *   Vitest load that file directly.
   * - Otherwise Alepha generates `node_modules/.alepha/vitest.config.mjs`
   *   carrying Alepha's defaults (`root`, `globals: true`, those of
   *   {@link TestDefaults}, tsconfig path aliases, optional
   *   `@tailwindcss/vite`) merged with any existing
   *   `vite.config.*` and with `alepha.config.ts`'s `vite.plugins` and `test`.
   */
  protected async resolveConfigArg(
    root: string,
    explicitConfig?: string,
  ): Promise<string> {
    if (explicitConfig) {
      return `--config=${JSON.stringify(explicitConfig)}`;
    }

    const existingConfig = await this.findExistingConfig(root);
    const hasTestOptions =
      Object.keys(this.alepha.get(testOptions) ?? {}).length > 0;
    const hasVitePlugins =
      (this.alepha.get(viteOptions)?.plugins?.length ?? 0) > 0;

    if (existingConfig && !hasTestOptions && !hasVitePlugins) {
      if (!this.isReported()) {
        return "";
      }
      const reported = await this.writeReportedConfig(root, existingConfig);
      return `--config=${JSON.stringify(reported)}`;
    }

    const configPath = await this.writeVitestConfig(root, existingConfig);
    return `--config=${JSON.stringify(configPath)}`;
  }

  /**
   * Write the generated Vitest config under `node_modules/.alepha/`.
   */
  protected async writeVitestConfig(
    root: string,
    existingConfig?: string,
  ): Promise<string> {
    const { from } = await this.tools.locate("vite", root);
    const viteUrl = pathToFileURL(createRequire(from).resolve("vite")).href;
    const tailwindUrl = await this.viteUtils.resolveTailwindcss(root);

    const resolvedRoot = this.fs.resolve(root);
    const alephaConfigPath = this.fs.join(resolvedRoot, "alepha.config.ts");
    const hasAlephaConfig = await this.fs.exists(alephaConfigPath);

    // Relative from `<root>/node_modules/.alepha/vitest.config.mjs`, so it
    // works under both `bundle` and `native` config loaders on POSIX and
    // Windows, whether `root` was relative or absolute.
    const alephaConfigImport = hasAlephaConfig
      ? `import alephaConfigExport from "../../alepha.config.ts";`
      : `const alephaConfigExport = undefined;`;

    const progressImport = this.isReported()
      ? `import { progressPlugin } from ${JSON.stringify(this.progressPluginUrl())};
const progressPlugins = [progressPlugin()];`
      : "const progressPlugins = [];";

    const source = `import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadConfigFromFile, mergeConfig } from ${JSON.stringify(viteUrl)};
${progressImport}
${alephaConfigImport}

const root = ${JSON.stringify(resolvedRoot)};
const existingConfig = ${JSON.stringify(existingConfig ? this.fs.resolve(existingConfig) : null)};
const tailwindUrl = ${JSON.stringify(tailwindUrl ?? null)};
const defaults = ${JSON.stringify(this.defaults.options())};

const createTsconfigPathsPlugin = () => ({
  name: "alepha-tsconfig-paths",
  async config(config) {
    const base = config.root || root;
    const tsconfigPath = join(base, "tsconfig.json");
    let content;
    try {
      content = await readFile(tsconfigPath, "utf-8");
    } catch {
      return;
    }
    let tsconfig;
    try {
      tsconfig = JSON.parse(content);
    } catch {
      try {
        tsconfig = JSON.parse(
          content.replace(/\\/\\/.*$/gm, "").replace(/\\/\\*[\\s\\S]*?\\*\\//g, ""),
        );
      } catch {
        return;
      }
    }
    const paths = tsconfig?.compilerOptions?.paths;
    if (!paths || typeof paths !== "object") return;
    const alias = {};
    for (const [pattern, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      const target = targets[0];
      const aliasKey = pattern.replace(/\\*$/, "");
      const aliasPath = target.replace(/\\*$/, "").replace(/^\\.\\//, "");
      const resolved = resolve(base, aliasPath);
      alias[aliasKey] = aliasKey.endsWith("/") ? \`\${resolved}/\` : resolved;
    }
    if (Object.keys(alias).length === 0) return;
    return { resolve: { alias } };
  },
});

const hasTailwindPlugin = async (plugins) => {
  if (!plugins) return false;
  const resolved = await plugins;
  if (!resolved) return false;
  if (Array.isArray(resolved)) {
    for (const item of resolved) {
      if (await hasTailwindPlugin(item)) return true;
    }
    return false;
  }
  return (
    typeof resolved === "object" &&
    "name" in resolved &&
    typeof resolved.name === "string" &&
    resolved.name.startsWith("@tailwindcss/vite")
  );
};

export default async (env) => {
  let config = {
    root,
    plugins: [createTsconfigPathsPlugin(), ...progressPlugins],
    test: {
      root,
      globals: true,
      ...defaults,
      server: { deps: { inline: ${JSON.stringify(TestDefaults.INLINE)} } },
    },
  };

  if (existingConfig) {
    const loaded = await loadConfigFromFile(env, existingConfig, root);
    if (loaded?.config) {
      config = mergeConfig(config, loaded.config);
    }
  }

  const alephaConfig = alephaConfigExport?.[Symbol.for("alepha.cli.config")];
  if (alephaConfig?.vite?.plugins?.length) {
    config = mergeConfig(config, { plugins: alephaConfig.vite.plugins });
  }
  if (alephaConfig?.test) {
    config = mergeConfig(config, { test: alephaConfig.test });
  }
  // \`inline: true\` was merged into the list of the defaults, where Vitest
  // expects names only.
  if (config.test.server.deps.inline.includes?.(true)) {
    config.test.server.deps.inline = true;
  }

  if (!(await hasTailwindPlugin(config.plugins))) {
    if (tailwindUrl) {
      const { default: tailwindcss } = await import(tailwindUrl);
      config = mergeConfig(config, { plugins: [tailwindcss()] });
    }
  }

  return config;
};
`;

    return await this.utils.writeConfigFile("vitest.config.mjs", source, root);
  }

  /**
   * `--project` for each name in a comma-separated list.
   *
   * A repeated flag is what Vitest itself takes, and a repeated flag is not
   * what this CLI parses: an array-typed flag here expects a JSON value, which
   * is no way to name two projects. So the list is one string on the way in
   * and one flag per entry on the way out.
   *
   * The values reach the shell as literal arguments, so a glob is passed
   * through rather than resolved against the working directory on the way.
   * That matters because selecting a workspace whole is a glob: a workspace
   * with browser specs owns both `<name>` and `<name>:jsdom`, and only
   * `<name>*` picks up the pair.
   */
  protected projectArgs(project?: string): string {
    if (!project) {
      return "";
    }

    return project
      .split(",")
      .map((it) => it.trim())
      .filter(Boolean)
      .map((it) => `--project ${it}`)
      .join(" ");
  }

  /**
   * The folders of browser tests under `root`: the project's own, and at the
   * root of a workspace those of its apps.
   */
  protected async e2eDirs(root: string): Promise<string[]> {
    const dirs: string[] = [];
    if (await this.e2e.hasSpecs(root)) {
      dirs.push(this.e2e.dir);
    }
    for (const app of await this.workspace.apps(root, {
      lenient: true,
    })) {
      const dir = app.config.e2e?.dir ?? E2eRunner.DIR;
      if (await this.e2e.hasSpecs(app.root, dir)) {
        dirs.push(`${app.name}/${dir}`);
      }
    }
    return dirs;
  }

  /**
   * The vitest flags that turn a run into a pair of machine-readable reports,
   * written where every Alepha project already ignores them: `coverage/` is
   * vitest's own `reportsDirectory` and is gitignored by the templates.
   *
   * This is the convention half of `lore quality push`: the command
   * finds these two files without being told where they are, which is the
   * only reason it does not need a path argument.
   *
   * Every flag below is here because running vitest 4.1.10 said so, and the
   * obvious shorter spelling is wrong in each case:
   *
   * - `--coverage.reporter=json-summary` REPLACES the config's reporter list.
   *   Ask for the summary alone and the browsable HTML report silently stops
   *   being written, so `html` is named again here. Repeated occurrences of
   *   the flag accumulate, which is what makes naming both work.
   * - `--reporter=json` REPLACES the default reporter. On its own it writes
   *   the file and reduces the whole run's output to one line, so CI would
   *   trade every readable failure for a report nobody reads on a green run.
   * - `--outputFile.json=` is the keyed form. Bare `--outputFile=` names a
   *   path with nothing saying which of the two reporters owns it.
   */
  protected reportArgs(): string {
    return [
      "--coverage",
      "--coverage.reporter=html",
      "--coverage.reporter=json-summary",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${TEST_RESULTS_FILE}`,
    ].join(" ");
  }

  /**
   * Lets the shared Vitest load the app's `jsdom` or `happy-dom`.
   *
   * Vitest imports the one a spec asks for from its own folder. That is the
   * machine's tools folder (#Q6498), where a dependency of the app is not. A
   * variable and not a flag: the import happens in the workers, and `execArgv`
   * belongs to the project's config.
   */
  protected async vitestEnv(
    vitest: string,
    root: string,
  ): Promise<Record<string, string> | undefined> {
    if (!existsSync(vitest) || !this.tools.isShared(vitest)) {
      return undefined;
    }
    const hook = await this.utils.writeConfigFile(
      "vitest.environments.mjs",
      `// Written by \`alepha test\` on every run.
import { registerHooks } from "node:module";

const app = ${JSON.stringify(pathToFileURL(this.fs.join(this.fs.resolve(root), "package.json")).href)};

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier !== "jsdom" && specifier !== "happy-dom") throw error;
      return nextResolve(specifier, { ...context, parentURL: app });
    }
  },
});
`,
      root,
    );
    return {
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--import "${pathToFileURL(this.fs.resolve(hook)).href}"`,
      ]
        .filter(Boolean)
        .join(" "),
    };
  }

  /**
   * The flags that name something only Vitest has.
   */
  protected refuseVitestFlags(flags: {
    config?: string;
    project?: string;
  }): void {
    const reasons = {
      config:
        "it names a Vitest config. `test` in alepha.config.ts is read on both toolchains",
      project:
        "it names Vitest projects. Pass a filter instead, e.g. `alepha test LoginForm.browser`",
    };
    for (const [flag, reason] of Object.entries(reasons)) {
      if (flags[flag as keyof typeof reasons]) {
        throw new CommandError(
          `--${flag} does not work on toolchain "bun": ${reason}.`,
        );
      }
    }
  }

  public readonly test = $command({
    name: "test",
    description:
      "Run the specs with the test runner of the app's toolchain: Vitest, or Bun. Pass a filter to run only matching specs, e.g. `alepha test user auth` or `alepha test test/auth.spec.ts`",
    args: z
      .array(z.string())
      .meta({
        title: "filter",
        description:
          "Only run spec files whose path matches one of these strings",
      })
      .optional(),
    flags: z.object({
      config: z
        .string()
        .meta({ alias: "c" })
        .describe("Path to Vitest config file")
        .optional(),
      coverage: z
        .boolean()
        .describe(
          'Measure coverage and write coverage/coverage-summary.json and coverage/test-results.json. Vitest writes an HTML report too. Toolchain "bun" has none, and measures lines and functions only',
        )
        .optional(),
      shard: z
        .string()
        .regex(
          /^[1-9]\d*\/[1-9]\d*$/,
          "--shard takes <index>/<count>, e.g. 2/6",
        )
        .describe(
          "Run one slice of the spec files, `<index>/<count>` (e.g. `2/6`): one leg of a CI matrix",
        )
        .optional(),
      dialect: z
        .enum(["sqlite", "postgres"])
        .describe(
          "Run the specs on this database. `postgres` moves every spec with no DATABASE_URL, or an in-memory SQLite one, onto the server POSTGRES_TEST_URL names, each in a schema of its own",
        )
        .optional(),
      project: z
        .string()
        .meta({ alias: "p" })
        .describe(
          "Only run these Vitest projects, comma-separated. Accepts globs, e.g. `lore*`",
        )
        .optional(),
    }),
    env: z.object({
      VITEST_ARGS: z
        .string()
        .describe("Additional arguments to pass to Vitest. E.g., --coverage")
        .default("")
        .optional(),
      BUN_TEST_ARGS: z
        .string()
        .describe(
          'Additional arguments to pass to `bun test`, on toolchain "bun". E.g., --bail',
        )
        .default("")
        .optional(),
    }),
    handler: async ({ run, root, flags, env, args }) => {
      await this.scaffolder.ensureConfig(root, {
        tsconfigJson: true,
      });

      // The run's children inherit the environment, and the ORM reads the
      // switch in each spec's container (#Q3473).
      if (flags.dialect) {
        if (flags.dialect === "postgres" && !process.env.POSTGRES_TEST_URL) {
          throw new CommandError(
            "alepha test --dialect postgres needs POSTGRES_TEST_URL, the Postgres server the specs run against (postgres://user:password@host:port/database).",
          );
        }
        process.env.DATABASE_TEST_DIALECT = flags.dialect;
      }

      // A run that fails, or does not start, must not leave the figures of an
      // earlier one for `lore quality push` to send.
      if (flags.coverage) {
        for (const file of [COVERAGE_SUMMARY_FILE, TEST_RESULTS_FILE]) {
          await this.fs.rm(this.fs.join(root, file), { force: true });
        }
      }

      if ((await this.toolchain.resolve(root)) === "bun") {
        this.refuseVitestFlags(flags);
        if (env.VITEST_ARGS) {
          throw new CommandError(
            'VITEST_ARGS does not work on toolchain "bun": use BUN_TEST_ARGS.',
          );
        }
        const progressFile = this.progressEnv("FILE");
        await this.bunTests.run({
          root,
          run,
          filters: args,
          shard: flags.shard,
          ignore: await this.e2eDirs(root),
          args: env.BUN_TEST_ARGS,
          coverage: flags.coverage,
          progress: progressFile
            ? { file: progressFile, parent: this.progressEnv("PARENT") }
            : undefined,
        });
        return;
      }

      // Quoted like the filter below: the command is one string, split on
      // spaces on its way to the child.
      const config = await this.resolveConfigArg(root, flags.config);

      // The positional args are forwarded to Vitest as filename filters:
      // `alepha test user auth` runs only specs whose path matches one.
      const filter = (args ?? []).map((it) => JSON.stringify(it)).join(" ");

      // Playwright's specs carry the same names, and Vitest cannot run them:
      // they belong to `alepha e2e`.
      const exclude = (await this.e2eDirs(root))
        .map((it) => `--exclude ${JSON.stringify(`${it}/**`)}`)
        .join(" ");

      const reports = flags.coverage ? this.reportArgs() : "";

      const projects = this.projectArgs(flags.project);

      // Vitest splits the spec files by a hash of their path into equal
      // COUNTS, not equal durations: fine for a suite of many files, and
      // refused outright by vitest when the count exceeds the files.
      const shard = flags.shard ? `--shard=${flags.shard}` : "";

      // The project never declares Vitest: `SharedTools` finds it.
      const vitest = await this.utils.resolveToolBin("vitest", "vitest", root);

      // `VITEST_ARGS` stays last on the line. Nothing here is precedence in
      // the API sense: this is one concatenated string, so the only thing
      // that makes the escape hatch an escape hatch is that it is appended
      // after the flags built above.
      await run(
        `node "${vitest}" run ${config} ${projects} ${shard} ${exclude} ${filter} ${reports} ${env.VITEST_ARGS}`
          .replace(/\s+/g, " ")
          .trim(),
        { root, env: await this.vitestEnv(vitest, root) },
      );
    },
  });
}
