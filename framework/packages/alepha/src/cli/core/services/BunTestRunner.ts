import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { $inject, $store } from "alepha";
import { CommandError, type RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";
import { jsdomProject } from "alepha/testing/vitest";
import type { TestProjectInlineConfiguration } from "vitest/config";

import { buildOptions } from "../atoms/buildOptions.ts";
import { testOptions } from "../atoms/testOptions.ts";
import { viteOptions } from "../atoms/viteOptions.ts";
import {
  BunTestCoverage,
  COVERAGE_SUMMARY_FILE,
  TEST_RESULTS_FILE,
} from "../helpers/BunTestCoverage.ts";
import { BunTestProgress } from "../helpers/BunTestProgress.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { SharedTools } from "./SharedTools.ts";
import { TestDefaults } from "./TestDefaults.ts";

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

  /**
   * Arguments added last to each `bun test`.
   */
  args?: string;

  /**
   * Write the reports of `--coverage`.
   */
  coverage?: boolean;

  /**
   * The file that follows the run, and the step of another command it belongs
   * to.
   */
  progress?: { file: string; parent?: string };
}

/**
 * What one pass writes for the CLI, which deletes it once read.
 */
interface BunTestReport {
  junit: string;

  /**
   * The module that sends each result as it comes, and the file it sends to.
   */
  live?: { preload: string; events: string };

  /**
   * The folder of the coverage.
   */
  coverage?: string;
}

/**
 * The options of `test` in `alepha.config.ts` that one pass applies.
 */
export interface BunTestPassOptions {
  globals?: boolean;
  environment?: string;
  setupFiles?: string | string[];
  env?: Record<string, string | undefined>;
  include?: string[];
  exclude?: string[];
  testTimeout?: number;
  retry?: unknown;
  maxWorkers?: number | string;
  server?: { deps?: { inline?: unknown } };
  clearMocks?: boolean;
  mockReset?: boolean;
  restoreMocks?: boolean;
  unstubEnvs?: boolean;
  unstubGlobals?: boolean;
}

/**
 * One `bun test` process: the specs that share an environment and options.
 */
export interface BunTestPass {
  name: string;
  options: BunTestPassOptions;
  conditions?: string[];
  mainFields?: string[];

  /**
   * Keeps some of the files `include` finds.
   */
  only?: (file: string) => boolean;
}

/**
 * `alepha test` on `toolchain: "bun"` (#Q6717): Bun's own test runner, which
 * runs specs that import `"vitest"` as they are.
 *
 * Two passes, one after the other: the specs of the server, then those of the
 * browser (`*.browser.spec.*`), in jsdom and with the `browser` entries of the
 * packages. Both always run, and one failure fails the command.
 *
 * `test` in `alepha.config.ts` is read as Vitest reads it, `projects` included:
 * one pass for each entry. What Bun has no equivalent for is refused by name
 * before any spec runs (#Q6724).
 */
export class BunTestRunner {
  /**
   * What Vitest takes for a spec file when nothing says otherwise.
   */
  protected static readonly SPECS = "**/*.{test,spec}.?(c|m)[jt]s?(x)";
  protected static readonly BROWSER_SPEC =
    /\.browser\.(test|spec)\.[cm]?[jt]sx?$/;
  protected static readonly EXCLUDED = ["**/node_modules/**", "**/.git/**"];

  /**
   * What an entry of `test.projects` may set. The rest of `test` holds for the
   * whole run, in Vitest too or in this command.
   */
  protected static readonly PROJECT_KEYS = [
    "environment",
    "setupFiles",
    "env",
    "include",
    "exclude",
    "testTimeout",
    "retry",
    "maxWorkers",
    "server",
  ];
  /**
   * Options with the same name and the same meaning in `bunfig.toml`.
   */
  protected static readonly MOCK_KEYS = [
    "clearMocks",
    "mockReset",
    "restoreMocks",
    "unstubEnvs",
    "unstubGlobals",
  ] as const;
  protected static readonly KEYS = [
    "globals",
    ...BunTestRunner.PROJECT_KEYS,
    ...BunTestRunner.MOCK_KEYS,
    "projects",
  ];

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly tools = $inject(SharedTools);
  protected readonly defaults = $inject(TestDefaults);
  protected readonly build = $store(buildOptions);
  protected readonly options = $store(testOptions);
  protected readonly vite = $store(viteOptions);

  public async run(options: BunTestRunOptions): Promise<void> {
    const { root, run } = options;
    const declared = this.passes();
    await this.warnUnread(root);

    const passes: Array<{ pass: BunTestPass; files: string[] }> = [];
    for (const pass of declared) {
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
    const sizes = passes.map(({ files }) =>
      this.sliceSize(files.length, options.shard),
    );
    const progress =
      options.progress &&
      new BunTestProgress({
        ...options.progress,
        root: this.fs.resolve(root),
        shard: options.shard,
      });
    progress?.begin(sizes.reduce((sum, it) => sum + it, 0));
    const coverage = options.coverage
      ? new BunTestCoverage(this.fs.resolve(root))
      : undefined;

    let failure: unknown;
    for (const [index, { pass, files }] of passes.entries()) {
      const report =
        progress || coverage
          ? await this.createReport(root, Boolean(progress), Boolean(coverage))
          : undefined;
      const start = async () => {
        const command = await this.command(bun, pass, files, options, report);
        await run(command, {
          root,
          env: {
            ...pass.options.env,
            // A spec that runs a command of its own is not a run to follow.
            ...(progress && {
              ALEPHA_PROGRESS_FILE: undefined,
              ALEPHA_PROGRESS_PARENT: undefined,
            }),
          },
          alias: `bun test (${pass.name})`,
        });
      };
      const startTime = this.dateTime.nowMillis();
      try {
        await (progress && report
          ? this.follow(progress, pass, sizes[index], report, start)
          : start());
      } catch (error) {
        failure ??= error;
      }
      if (report) {
        coverage?.add(
          {
            startTime,
            endTime: this.dateTime.nowMillis(),
            junit: await this.read(report.junit),
            lcov: await this.read(join(report.coverage ?? "", "lcov.info")),
          },
          this.setupFiles(pass, root),
        );
        await this.removeReport(report);
      }
    }
    progress?.end(failure ? "failed" : "passed");
    if (coverage) {
      await this.writeCoverage(coverage, root, !failure);
    }

    this.noteRuntime();
    if (failure) {
      throw failure;
    }
  }

  // ===========================================
  // Reports
  // ===========================================

  protected async createReport(
    root: string,
    live: boolean,
    coverage: boolean,
  ): Promise<BunTestReport> {
    const junit = await this.utils.writeConfigFile(
      `bun-test-${randomUUID()}.xml`,
      "",
      this.fs.resolve(root),
    );
    const report: BunTestReport = { junit };
    if (coverage) {
      report.coverage = junit.replace(/\.xml$/, "-coverage");
    }
    if (live) {
      const events = junit.replace(/xml$/, "ndjson");
      const preload = junit.replace(/xml$/, "mjs");
      await this.fs.writeFile(events, "");
      await this.fs.writeFile(preload, BunTestProgress.preload(events));
      report.live = { events, preload };
    }
    return report;
  }

  protected async removeReport(report: BunTestReport): Promise<void> {
    const paths = [
      report.junit,
      report.coverage,
      report.live?.events,
      report.live?.preload,
    ];
    for (const path of paths) {
      if (path) {
        await this.fs
          .rm(path, { force: true, recursive: true })
          .catch(() => null);
      }
    }
  }

  protected async read(path: string): Promise<string | undefined> {
    return await this.fs.readTextFile(path).catch(() => undefined);
  }

  /**
   * As Vitest does, a failed run gives its results and no coverage.
   */
  protected async writeCoverage(
    coverage: BunTestCoverage,
    root: string,
    success: boolean,
  ): Promise<void> {
    const write = async (file: string, content: object) => {
      const path = join(root, file);
      await this.fs.mkdir(dirname(path), { recursive: true });
      await this.fs.writeFile(path, `${JSON.stringify(content, null, 2)}\n`);
    };
    await write(TEST_RESULTS_FILE, coverage.results(success));
    if (!success) {
      return;
    }
    const summary = coverage.summary();
    await write(COVERAGE_SUMMARY_FILE, summary);
    const { lines, functions } = summary.total;
    if (lines.total > 0) {
      this.log.info(
        `Coverage: ${lines.pct}% of lines, ${functions.pct}% of functions (${COVERAGE_SUMMARY_FILE}).`,
      );
    }
  }

  // ===========================================
  // Progress
  // ===========================================

  /**
   * Run a pass, taking in what its workers send twice a second.
   */
  protected async follow(
    progress: BunTestProgress,
    pass: BunTestPass,
    files: number,
    { junit, live }: BunTestReport,
    start: () => Promise<void>,
  ): Promise<void> {
    let read = 0;
    const receive = async () => {
      const text = (live && (await this.read(live.events))) ?? "";
      // The last line may be half written.
      const end = text.lastIndexOf("\n") + 1;
      if (end > read) {
        const lines = text.slice(read, end);
        read = end;
        progress.receive(lines);
      }
    };

    progress.beginPass(pass.name);
    const interval = this.dateTime.createInterval(receive, 500, true);
    try {
      await start();
    } finally {
      this.dateTime.clearInterval(interval);
      await receive();
      progress.endPass(files, await this.read(junit));
    }
  }

  /**
   * How many of `count` files Bun gives a slice: as even as can be, the first
   * ones taking what is left over.
   */
  protected sliceSize(count: number, shard?: string): number {
    if (!shard) {
      return count;
    }
    const [index, total] = shard.split("/").map(Number);
    return Math.floor(count / total) + (index <= count % total ? 1 : 0);
  }

  // ===========================================
  // Options
  // ===========================================

  /**
   * The passes `test` asks for, in the order they run.
   *
   * @throws CommandError naming what Bun cannot run.
   */
  protected passes(): BunTestPass[] {
    const { projects, ...own } = this.options as BunTestPassOptions & {
      projects?: unknown;
    };
    const options = this.extend({ ...this.defaults.options() }, own);
    this.refuse("test", this.options, BunTestRunner.KEYS);
    this.checkValues("test", options);

    if (projects !== undefined) {
      if (!Array.isArray(projects)) {
        throw this.unsupported("test.projects", "it has to be a list");
      }
      const passes = projects.map((it, index) =>
        this.projectPass(`test.projects[${index}]`, it, options),
      );
      this.checkNames(passes);
      return passes;
    }

    // An environment of its own is for every spec, as with Vitest.
    if (options.environment) {
      const name = options.environment === "jsdom" ? "browser" : "server";
      return [this.withEnvironment({ name, options })];
    }

    const isBrowser = (file: string) => BunTestRunner.BROWSER_SPEC.test(file);
    return [
      { name: "server", options, only: (file) => !isBrowser(file) },
      this.withEnvironment({
        name: "browser",
        options: { ...options, environment: "jsdom" },
        only: isBrowser,
      }),
    ];
  }

  /**
   * One entry of `test.projects`: what the React testing guide and
   * `jsdomProject` write, and nothing else.
   */
  protected projectPass(
    path: string,
    entry: unknown,
    shared: BunTestPassOptions,
  ): BunTestPass {
    if (typeof entry === "string") {
      throw this.unsupported(
        `${path} ("${entry}")`,
        "a path or a glob names a Vitest config. Write the entry inline",
      );
    }
    if (typeof entry !== "object" || entry === null) {
      throw this.unsupported(path, "an entry has to be an object");
    }
    this.refuse(path, entry, ["extends", "plugins", "resolve", "test"]);
    const project = entry as TestProjectInlineConfiguration;

    if (typeof project.extends === "string") {
      throw this.unsupported(
        `${path}.extends`,
        "a path names a Vitest config. `true` takes the options of `test`",
      );
    }
    for (const plugin of [project.plugins ?? []].flat()) {
      // The one `jsdomProject` adds.
      const { name = "unnamed" } = plugin as { name?: string };
      if (name !== "alepha-progress") {
        throw this.unsupported(
          `${path}.plugins ("${name}")`,
          "Bun does not run Vite plugins",
        );
      }
    }
    this.refuse(`${path}.resolve`, project.resolve ?? {}, [
      "conditions",
      "mainFields",
    ]);

    const { name, execArgv, ...test } = project.test ?? {};
    this.refuse(`${path}.test`, test, BunTestRunner.PROJECT_KEYS);
    // Node.js has its own `localStorage`, which `jsdomProject` turns off. Bun
    // has none.
    const flag = execArgv?.find((it) => it !== "--no-experimental-webstorage");
    if (flag) {
      throw this.unsupported(
        `${path}.test.execArgv ("${flag}")`,
        "it is a flag of Node.js",
      );
    }
    this.checkValues(`${path}.test`, test as BunTestPassOptions);

    const label = typeof name === "string" ? name : name?.label;
    return this.withEnvironment({
      name: label ?? (test.environment === "jsdom" ? "browser" : "server"),
      options: project.extends ? this.extend(shared, test) : test,
      conditions: project.resolve?.conditions,
      mainFields: project.resolve?.mainFields,
    });
  }

  /**
   * `extends: true`: lists add up, the rest is replaced, as Vite merges two
   * configs.
   */
  protected extend(
    shared: BunTestPassOptions,
    own: BunTestPassOptions,
  ): BunTestPassOptions {
    const lists = (key: "include" | "exclude" | "setupFiles") => {
      const values = [shared[key], own[key]].flat().filter((it) => it != null);
      return values.length > 0 ? { [key]: values } : {};
    };
    return {
      ...shared,
      ...own,
      env: { ...shared.env, ...own.env },
      ...lists("include"),
      ...lists("exclude"),
      ...lists("setupFiles"),
    };
  }

  /**
   * A jsdom pass has what `jsdomProject` sets, whoever wrote the entry: the
   * polyfills, and the browser's side of each package.
   */
  protected withEnvironment(pass: BunTestPass): BunTestPass {
    if (pass.options.environment !== "jsdom") {
      return pass;
    }
    const { test, resolve } = jsdomProject();
    const own = [pass.options.setupFiles ?? []].flat();
    // The app's copy of `alepha` may not be this CLI's.
    const hasPolyfills = own.some((it) =>
      /[\\/]testing[\\/]vitest[\\/]setup\.ts$/.test(it),
    );
    return {
      ...pass,
      options: {
        ...pass.options,
        setupFiles: hasPolyfills
          ? own
          : [...[test?.setupFiles ?? []].flat(), ...own],
      },
      conditions: pass.conditions ?? resolve?.conditions,
      mainFields:
        pass.mainFields ?? (resolve?.mainFields as string[] | undefined),
    };
  }

  /**
   * The options whose name Bun knows, and not each of their values.
   */
  protected checkValues(path: string, options: BunTestPassOptions): void {
    const { environment, retry, maxWorkers, server } = options;
    if (environment && environment !== "node" && environment !== "jsdom") {
      throw this.unsupported(
        `${path}.environment ("${environment}")`,
        "it is `node` or `jsdom`",
      );
    }
    if (retry !== undefined && typeof retry !== "number") {
      throw this.unsupported(`${path}.retry`, "it has to be a number");
    }
    if (maxWorkers !== undefined && typeof maxWorkers !== "number") {
      throw this.unsupported(
        `${path}.maxWorkers ("${maxWorkers}")`,
        "it has to be a number",
      );
    }
    // `inline` hands a package to Vite, for what Node.js cannot load, such as
    // the stylesheet a component imports. Bun loads it: nothing to do.
    this.refuse(`${path}.server`, server ?? {}, ["deps"]);
    this.refuse(`${path}.server.deps`, server?.deps ?? {}, ["inline"]);
  }

  protected checkNames(passes: BunTestPass[]): void {
    const seen = new Set<string>();
    for (const { name } of passes) {
      if (seen.has(name)) {
        throw new CommandError(
          `Two entries of test.projects are named "${name}". Give each its own \`test.name\`.`,
        );
      }
      seen.add(name);
    }
  }

  protected refuse(path: string, value: object, accepted: string[]): void {
    const unknown = Object.entries(value)
      .filter(([key, it]) => it !== undefined && !accepted.includes(key))
      .map(([key]) => `${path}.${key}`);
    if (unknown.length > 0) {
      throw this.unsupported(
        unknown.join(", "),
        `${path} accepts ${accepted.join(", ")}`,
      );
    }
  }

  protected unsupported(what: string, reason: string): CommandError {
    return new CommandError(
      `${what} in alepha.config.ts does not work on toolchain "bun": ${reason}.`,
    );
  }

  /**
   * Names what holds test options for another runner, or for a `bun test`
   * started by hand: this command reads `alepha.config.ts` alone.
   */
  protected async warnUnread(root: string): Promise<void> {
    const names = await this.fs.ls(root).catch(() => [] as string[]);
    const unread = names
      .filter((it) => /^(vitest|vite)\.config\.[cm]?[jt]s$/.test(it))
      .sort();
    if (this.vite.plugins?.length) {
      unread.push("`vite.plugins` of alepha.config.ts");
    }
    if (names.includes("bunfig.toml")) {
      const bunfig = await this.fs.readTextFile(join(root, "bunfig.toml"));
      if (/^\s*\[\s*test\s*[.\]]/m.test(bunfig)) {
        unread.push("[test] of bunfig.toml");
      }
    }
    if (unread.length > 0) {
      this.log.warn(
        `Not read by \`alepha test\` on toolchain "bun": ${unread.join(", ")}. Its options are \`test\` in alepha.config.ts.`,
      );
    }
  }

  // ===========================================
  // Command
  // ===========================================

  /**
   * The command of one pass. Each flag undoes a default that differs from
   * Vitest's:
   *
   * - `--no-env-file`: `bun test` loads `.env`, and a spec that reads it passes
   *   on one machine only.
   * - `--parallel`: a process per core unless `maxWorkers` says fewer, and a
   *   fresh global object for each file, with one process too.
   *
   * The files are listed by the CLI: left to find them, Bun fails a pass that
   * matches none, and `alepha test LoginForm.browser` matches one pass only.
   */
  protected async command(
    bun: string,
    pass: BunTestPass,
    files: string[],
    { root, shard, args }: BunTestRunOptions,
    report?: BunTestReport,
  ): Promise<string> {
    const slug = pass.name.replace(/[^\w.-]+/g, "-");
    const list = await this.utils.writeConfigFile(
      `bun-test-${slug}.txt`,
      `${files.join("\n")}\n`,
      root,
    );
    const config = await this.utils.writeConfigFile(
      `bunfig-${slug}.toml`,
      this.bunfig(pass, root, report?.live?.preload),
      root,
    );
    const { testTimeout, retry, maxWorkers } = pass.options;
    return [
      `"${bun}" test --config="${config}" --no-env-file --parallel${maxWorkers === undefined ? "" : `=${maxWorkers}`}`,
      ...this.conditions(pass).map((it) => `--conditions=${it}`),
      ...(pass.mainFields ?? []).map((it) => `--main-fields=${it}`),
      // Not keys of `bunfig.toml`.
      ...(testTimeout === undefined ? [] : [`--timeout=${testTimeout}`]),
      ...(typeof retry === "number" ? [`--retry=${retry}`] : []),
      // A slice of a short list may be empty.
      ...(shard ? [`--shard=${shard}`, "--pass-with-no-tests"] : []),
      // Added to what Bun prints, not in place of it.
      ...(report
        ? [
            `--reporter=junit --reporter-outfile="${report.junit}" --reporter-junit-suites=flat`,
          ]
        : []),
      ...(report?.coverage
        ? [
            `--coverage --coverage-reporter=lcov --coverage-dir="${report.coverage}"`,
          ]
        : []),
      `--files-from="${list}"`,
      ...(args ? [args] : []),
    ].join(" ");
  }

  /**
   * The conditions to ask for: these are chosen by how a module is loaded, and
   * forcing one would load the wrong half of a package.
   */
  protected conditions({ conditions = [] }: BunTestPass): string[] {
    return conditions.filter(
      (it) => !["import", "require", "default", "node"].includes(it),
    );
  }

  /**
   * Bun reads this file in place of the app's own `bunfig.toml`.
   *
   * `globals = "vitest"`: `Alepha.create()` stops its container, and prints its
   * logs when a test fails, through hooks it reads from `globalThis`.
   */
  protected bunfig(pass: BunTestPass, root: string, first?: string): string {
    const { options } = pass;
    const preload = [...(first ? [first] : []), ...this.setupFiles(pass, root)];
    const lines = [
      `globals = "${options.globals === false ? "bun" : "vitest"}"`,
      `environment = "${options.environment ?? "node"}"`,
      // A JSON string is a TOML string.
      `preload = ${JSON.stringify(preload)}`,
      ...BunTestRunner.MOCK_KEYS.filter((it) => options[it] !== undefined).map(
        (it) => `${it} = ${options[it]}`,
      ),
    ];
    return `# Written by \`alepha test\` on every run.\n[test]\n${lines.join("\n")}\n`;
  }

  protected setupFiles({ options }: BunTestPass, root: string): string[] {
    return [options.setupFiles ?? []]
      .flat()
      .map((it) => this.setupFile(it, root));
  }

  /**
   * A setup file is a module of a package, or a path from the root.
   */
  protected setupFile(file: string, root: string): string {
    try {
      return createRequire(join(root, "package.json")).resolve(file);
    } catch {
      return resolve(root, file);
    }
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
    const { include = [BunTestRunner.SPECS], exclude = [] } = pass.options;
    const files = await this.glob(root, include, [
      ...BunTestRunner.EXCLUDED,
      ...exclude,
      ...ignore.map((it) => `${it}/**`),
    ]);
    return files.filter((it) => pass.only?.(it) ?? true).sort();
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
