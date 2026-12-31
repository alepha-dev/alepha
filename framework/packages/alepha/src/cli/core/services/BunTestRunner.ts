import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { $inject, $store } from "alepha";
import { CommandError, type RunnerMethod } from "alepha/command";
import { $logger } from "alepha/logger";

import { buildOptions } from "../atoms/buildOptions.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { SharedTools } from "./SharedTools.ts";

export interface BunTestRunOptions {
  root: string;
  run: RunnerMethod;

  /**
   * Only the spec files whose path contains one of these.
   */
  filters?: string[];

  /**
   * The slice of the spec files to run, `<index>/<count>`.
   */
  shard?: string;

  /**
   * Folders left out: the browser tests of `alepha e2e`.
   */
  ignore?: string[];
}

/**
 * One `bun test` process: the specs that share an environment.
 */
export interface BunTestPass {
  name: string;
  environment: "node" | "jsdom";

  /**
   * The spec files, as globs relative to the root.
   */
  include: string[];
  exclude: string[];
}

/**
 * `alepha test` on `toolchain: "bun"` (#Q6717): Bun's own test runner, which
 * runs specs that import `"vitest"` as they are.
 *
 * Two passes, one after the other: the specs of the server, then those of the
 * browser (`*.browser.spec.*`), in jsdom and with the `browser` entries of the
 * packages. Both always run, and one failure fails the command.
 */
export class BunTestRunner {
  /**
   * What Vitest takes for a spec file when nothing says otherwise.
   */
  protected static readonly SPECS = "**/*.{test,spec}.?(c|m)[jt]s?(x)";
  protected static readonly BROWSER_SPECS =
    "**/*.browser.{test,spec}.?(c|m)[jt]s?(x)";
  protected static readonly EXCLUDED = ["**/node_modules/**", "**/.git/**"];

  protected readonly log = $logger();
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly tools = $inject(SharedTools);
  protected readonly build = $store(buildOptions);

  public async run(options: BunTestRunOptions): Promise<void> {
    const { root, run } = options;
    const passes: Array<{ pass: BunTestPass; files: string[] }> = [];
    for (const pass of this.passes()) {
      const files = this.filter(
        await this.find(root, pass, options.ignore ?? []),
        root,
        options.filters ?? [],
      );
      if (files.length > 0) {
        passes.push({ pass, files });
      }
    }
    if (passes.length === 0) {
      throw new CommandError(
        options.filters?.length
          ? `No spec file matches ${options.filters.join(", ")}.`
          : "No spec file found.",
      );
    }

    const bun = await this.tools.bun(root);
    let failure: unknown;
    for (const { pass, files } of passes) {
      try {
        await run(await this.command(bun, pass, files, options), {
          root,
          alias: `bun test (${pass.name})`,
        });
      } catch (error) {
        failure ??= error;
      }
    }

    this.noteRuntime();
    if (failure) {
      throw failure;
    }
  }

  protected passes(): BunTestPass[] {
    return [
      {
        name: "server",
        environment: "node",
        include: [BunTestRunner.SPECS],
        exclude: [BunTestRunner.BROWSER_SPECS],
      },
      {
        name: "browser",
        environment: "jsdom",
        include: [BunTestRunner.BROWSER_SPECS],
        exclude: [],
      },
    ];
  }

  /**
   * The command of one pass. Each flag undoes a default that differs from
   * Vitest's:
   *
   * - `--no-env-file`: `bun test` loads `.env`, and a spec that reads it passes
   *   on one machine only.
   * - `--globals=vitest`: `Alepha.create()` stops its container, and prints its
   *   logs when a test fails, through hooks it reads from `globalThis`.
   * - `--parallel`: a process per core, and a fresh global object for each file.
   *
   * The files are listed by the CLI: left to find them, Bun fails a pass that
   * matches none, and `alepha test LoginForm.browser` matches one pass only.
   */
  protected async command(
    bun: string,
    pass: BunTestPass,
    files: string[],
    { root, shard }: BunTestRunOptions,
  ): Promise<string> {
    const list = await this.utils.writeConfigFile(
      `bun-test-${pass.name}.txt`,
      `${files.join("\n")}\n`,
      root,
    );
    return [
      `"${bun}" test --no-env-file --globals=vitest --parallel`,
      ...(pass.environment === "jsdom"
        ? [
            "--conditions=browser",
            "--environment=jsdom",
            `--preload="${this.jsdomSetup()}"`,
          ]
        : []),
      // A slice of a short list may be empty.
      ...(shard ? [`--shard=${shard}`, "--pass-with-no-tests"] : []),
      `--files-from="${list}"`,
    ].join(" ");
  }

  /**
   * What `jsdomProject` loads before each browser spec, as this CLI's own copy.
   */
  protected jsdomSetup(): string {
    return join(
      dirname(createRequire(import.meta.url).resolve("alepha/testing/vitest")),
      "setup.ts",
    );
  }

  // ===========================================
  // Files
  // ===========================================

  /**
   * The spec files of a pass, relative to the root, found with the library and
   * the options Vitest uses, so both runners read a pattern the same way.
   */
  protected async find(
    root: string,
    pass: BunTestPass,
    ignore: string[],
  ): Promise<string[]> {
    const files = await this.glob(root, pass.include, [
      ...BunTestRunner.EXCLUDED,
      ...pass.exclude,
      ...ignore.map((it) => `${it}/**`),
    ]);
    return files.sort();
  }

  /**
   * ⚠️ Reads the real disk, as {@link SharedTools} does. `tinyglobby` is a
   * dependency of Vite, which every toolchain has.
   */
  protected async glob(
    root: string,
    include: string[],
    exclude: string[],
  ): Promise<string[]> {
    const { dir } = await this.tools.locate("vite", root);
    const { glob } = createRequire(join(dir, "package.json"))("tinyglobby");
    return await glob(include, {
      cwd: root,
      ignore: exclude,
      dot: true,
      expandDirectories: false,
    });
  }

  /**
   * Vitest's rule for a filter: a part of the file's path, or a path from the
   * root or from `/`.
   */
  protected filter(files: string[], root: string, filters: string[]): string[] {
    if (filters.length === 0) {
      return files;
    }
    const wanted = filters.flatMap((it) => {
      const path = it.replaceAll("\\", "/");
      const fromRoot = relative(root, resolve(root, it)).replaceAll("\\", "/");
      return isAbsolute(it)
        ? [fromRoot]
        : [path, path.endsWith("/") ? `${fromRoot}/` : fromRoot];
    });
    return files.filter((file) => wanted.some((it) => file.includes(it)));
  }

  // ===========================================
  // Runtime
  // ===========================================

  /**
   * The specs load Bun's providers whatever the app ships on, and somebody
   * reading a green run has to know.
   */
  protected noteRuntime(): void {
    const { runtime = "node" } = this.build;
    const [primary] = [runtime].flat();
    if (primary !== "bun" && primary !== "static") {
      this.log.info(
        `The specs ran on Bun, and this app is built for ${primary}: \`alepha e2e\` tests the built app.`,
      );
    }
  }
}
