import { randomBytes } from "node:crypto";

import { $inject, $store } from "alepha";
import { CommandError, EnvUtils, type RunnerMethod } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import { buildOptions } from "../atoms/buildOptions.ts";
import {
  type E2eAddresses,
  type E2eEnv,
  type E2eOptions,
  type E2eServer,
  e2eOptions,
} from "../atoms/e2eOptions.ts";
import type { BuildManifest } from "../schemas/buildManifest.ts";
import { e2eServerMjs } from "../templates/e2eServerMjs.ts";
import { e2eWatchMjs } from "../templates/e2eWatchMjs.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { BuildManifestReader } from "./BuildManifestReader.ts";
import { BuildSlices } from "./BuildSlices.ts";
import { BuiltServer } from "./BuiltServer.ts";
import { E2ePorts } from "./E2ePorts.ts";
import { SharedTools } from "./SharedTools.ts";

export interface E2eRunOptions {
  root: string;
  run: RunnerMethod;
  /**
   * Arguments passed to `playwright test` as they are.
   */
  args: string[];
  /**
   * A Playwright config to use instead of Alepha's.
   */
  config?: string;
  dialect?: "sqlite" | "postgres";
}

/**
 * An environment, where `undefined` removes a variable the process has.
 */
type ServerEnv = Record<string, string | undefined>;

/**
 * How a server ended before the run did, as `e2eServerMjs` writes it.
 */
interface ServerExit {
  code: number | null;
  signal?: string | null;
  /**
   * The end of what it wrote, both streams together.
   */
  output: string;
}

interface PlaywrightDevice {
  defaultBrowserType: string;
}

/**
 * Runs an app's browser tests the way `alepha e2e` promises (#Q6513): on the
 * built app, never on `alepha dev`, on a port nothing else uses, and with an
 * environment that owes nothing to the machine.
 *
 * Playwright starts and stops the servers, each under a small process that
 * says how it ended when it did not last the run. What it is given is a config
 * written to `node_modules/.alepha/playwright.config.mjs`, with every value
 * already resolved: it imports neither `alepha.config.ts` nor Playwright.
 */
export class E2eRunner {
  protected static readonly SPEC = /\.(spec|test|e2e)\.[cm]?[jt]sx?$/;
  protected static readonly SETUP = /\.setup\.[cm]?[jt]sx?$/;
  protected static readonly CONFIG = /^playwright\.config\.[cm]?[jt]s$/;

  /**
   * What tells a browser test from a Vitest suite: Playwright by name, or
   * Alepha's `test` over it, which may be all a spec imports (#Q6891).
   */
  protected static readonly PLAYWRIGHT =
    /\bplaywright\b|["']alepha\/testing\/e2e["']/;

  /**
   * Where browser tests are when `e2e.dir` says nothing.
   */
  public static readonly DIR = "e2e";

  /**
   * The name of the app under test among the servers.
   */
  protected static readonly APP = "app";

  /**
   * How much of an ended server's output is printed.
   */
  protected static readonly LAST_LINES = 40;

  protected readonly fs = $inject(FileSystemProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly envUtils = $inject(EnvUtils);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly tools = $inject(SharedTools);
  protected readonly slices = $inject(BuildSlices);
  protected readonly manifests = $inject(BuildManifestReader);
  protected readonly server = $inject(BuiltServer);
  protected readonly ports = $inject(E2ePorts);
  protected readonly options = $store(e2eOptions);
  protected readonly build = $store(buildOptions);

  /**
   * The Postgres schemas this run created.
   */
  protected readonly schemas: Array<{ url: string; schema: string }> = [];

  // ===========================================
  // Detection
  // ===========================================

  /**
   * The folder of the browser tests, relative to the app.
   */
  public get dir(): string {
    return (this.options as E2eOptions).dir ?? E2eRunner.DIR;
  }

  /**
   * Whether the app has browser tests: a spec in the folder, and a file there
   * that names Playwright or imports `alepha/testing/e2e`, so a Vitest suite in
   * a folder called `e2e` stays with `alepha test`.
   *
   * @param dir - The folder of an app other than the one this process runs,
   *   whose `e2e.dir` is not in the store.
   */
  public async hasSpecs(root: string, dir = this.dir): Promise<boolean> {
    const files = await this.files(root, dir);
    if (!files.some((file) => E2eRunner.SPEC.test(file))) {
      return false;
    }
    for (const file of files) {
      if (!/\.[cm]?[jt]sx?$/.test(file)) {
        continue;
      }
      const content = await this.fs.readTextFile(this.fs.join(root, dir, file));
      if (E2eRunner.PLAYWRIGHT.test(content)) {
        return true;
      }
    }
    return false;
  }

  /**
   * The project's own Playwright config, beside `package.json` or in the
   * folder of the tests.
   */
  public async findConfig(root: string): Promise<string | undefined> {
    for (const dir of [root, this.fs.join(root, this.dir)]) {
      const names = await this.fs.ls(dir).catch(() => [] as string[]);
      const name = names.find((it) => E2eRunner.CONFIG.test(it));
      if (name) {
        return this.fs.join(dir, name);
      }
    }
    return undefined;
  }

  protected async files(root: string, dir: string): Promise<string[]> {
    const files = await this.fs
      .ls(this.fs.join(root, dir), { recursive: true })
      .catch(() => [] as string[]);
    return files.filter((file) => !/(^|[\\/])node_modules[\\/]/.test(file));
  }

  // ===========================================
  // Run
  // ===========================================

  public async run(options: E2eRunOptions): Promise<void> {
    const own = options.config ?? (await this.findConfig(options.root));
    if (own) {
      await this.runOwnConfig(options, own);
      return;
    }

    if (!(await this.hasSpecs(options.root))) {
      throw new CommandError(
        `No browser test in ${this.dir}/. Write one as ${this.dir}/home.spec.ts, with \`test\` from "@playwright/test" or "alepha/testing/e2e".`,
      );
    }

    try {
      const { config, env, browsers } = await this.prepare(options);
      const path = await this.utils.writeConfigFile(
        "playwright.config.mjs",
        `// Written by \`alepha e2e\` on every run.\nexport default ${this.serialize(config)};\n`,
        options.root,
      );
      await this.installBrowsers(options, browsers);
      try {
        await this.playwright(options, path, env);
      } finally {
        // In place of Playwright's own failure, which is only its effect.
        await this.refuseEndedServer(options.root);
      }
    } finally {
      this.ports.release();
      await this.dropSchemas();
    }
  }

  /**
   * A project with a Playwright config of its own answers for its servers:
   * Alepha brings Playwright and Chromium.
   */
  protected async runOwnConfig(
    options: E2eRunOptions,
    config: string,
  ): Promise<void> {
    if (Object.keys(this.options).some((key) => key !== "dir")) {
      throw new CommandError(
        `${config} and the \`e2e\` key of alepha.config.ts both configure the browser tests. Keep one: with a Playwright config, Alepha's options are not read.`,
      );
    }
    await this.installBrowsers(options, ["chromium"]);
    await this.playwright(options, config, {});
  }

  protected async installBrowsers(
    { root, run }: E2eRunOptions,
    browsers: string[],
  ): Promise<void> {
    const cli = await this.cli(root);
    await run(`node "${cli}" install ${browsers.join(" ")}`, {
      alias: `playwright install ${browsers.join(" ")}`,
      root,
    });
  }

  /**
   * Streamed rather than captured: the run is long, and `--ui` and `--debug`
   * need the terminal.
   */
  protected async playwright(
    { root, run, args }: E2eRunOptions,
    config: string,
    env: Record<string, string>,
  ): Promise<void> {
    const cli = await this.cli(root);
    const command = [
      `node "${cli}" test`,
      `--config=${JSON.stringify(config)}`,
      ...args,
    ].join(" ");
    await run({
      name: "playwright test",
      handler: () => this.shell.run(command, { root, env }),
    });
  }

  /**
   * The folder holding one `<server>.json` for each server that ended.
   */
  protected exits(root: string): string {
    return this.fs.join(
      this.fs.resolve(root),
      "node_modules/.alepha/e2e/.exits",
    );
  }

  /**
   * Fail the run when a server ended during it, with the exit code or the
   * signal and the last lines it wrote. Thrown, so it is the last thing the
   * command prints.
   */
  protected async refuseEndedServer(root: string): Promise<void> {
    const dir = this.exits(root);
    const files = await this.fs.ls(dir).catch(() => [] as string[]);
    const reports: string[] = [];
    for (const file of files.filter((it) => it.endsWith(".json")).sort()) {
      const { code, signal, output }: ServerExit = JSON.parse(
        await this.fs.readTextFile(this.fs.join(dir, file)),
      );
      const name = file.slice(0, -".json".length);
      const how = signal
        ? `was ended by ${signal}`
        : `exited with code ${code}`;
      const lines = output.trimEnd().split("\n").slice(-E2eRunner.LAST_LINES);
      reports.push(
        [
          `The server "${name}" ${how} before the end of the run.`,
          output.trim()
            ? `Its last output:\n\n${lines.join("\n")}`
            : "It wrote nothing.",
        ].join(" "),
      );
    }
    if (reports.length > 0) {
      throw new CommandError(reports.join("\n\n"));
    }
  }

  protected async cli(root: string): Promise<string> {
    return await this.utils.resolveToolBin(
      "@playwright/test",
      "playwright",
      root,
    );
  }

  // ===========================================
  // Servers
  // ===========================================

  /**
   * Build the apps, choose the ports, and resolve the Playwright config.
   */
  protected async prepare(options: E2eRunOptions): Promise<{
    config: Record<string, unknown>;
    env: Record<string, string>;
    browsers: string[];
  }> {
    const { root } = options;
    const declared = this.options as E2eOptions;
    const servers: Array<[string, E2eServer]> = [
      ...Object.entries(declared.servers ?? {}),
      [E2eRunner.APP, { app: ".", env: declared.env }],
    ];
    if (declared.servers?.[E2eRunner.APP]) {
      throw new CommandError(
        "`e2e.servers.app` is the name of the app under test. Name the other server something else.",
      );
    }

    // One after the other: two builds may share a workspace's files.
    const builds = new Map<string, { manifest: BuildManifest; dist: string }>();
    for (const [name, server] of servers) {
      if (server.app && server.command) {
        throw new CommandError(
          `\`e2e.servers.${name}\` takes either \`app\` or \`command\`.`,
        );
      }
      if (server.app) {
        builds.set(name, await this.buildApp(options, server.app));
      }
    }

    // Last before the servers start, and never before a build that may fail.
    const ports = await this.ports.take(this.fs.resolve(root), servers.length);
    const addresses = this.addresses(
      new Map(servers.map(([name], index) => [name, ports[index]])),
    );

    // Emptied, so a run never reads what an earlier one left.
    const data = this.fs.join(
      this.fs.resolve(root),
      "node_modules/.alepha/e2e",
    );
    await this.fs.rm(data, { recursive: true, force: true });

    const over = this.fs.join(this.exits(root), "over");
    const supervisor = await this.utils.writeConfigFile(
      "e2e-server.mjs",
      e2eServerMjs(),
      this.fs.resolve(root),
    );
    const watch = await this.utils.writeConfigFile(
      "e2e-watch.mjs",
      e2eWatchMjs(this.exits(root), over),
      this.fs.resolve(root),
    );

    const webServer: Array<Record<string, unknown>> = [];
    for (const [name, server] of servers) {
      if (!server.app && !server.command) {
        // A port alone, for a server a test starts.
        continue;
      }
      const { command, env, ...started } = await this.webServer(name, server, {
        options,
        addresses,
        data: this.fs.join(data, name),
        build: builds.get(name),
      });
      webServer.push({
        ...started,
        command: `node "${supervisor}"`,
        env: {
          ...env,
          ...(env.NODE_OPTIONS ? { NODE_OPTIONS: undefined } : {}),
          ALEPHA_E2E_SERVER: JSON.stringify({
            command,
            over,
            nodeOptions: env.NODE_OPTIONS,
            exit: this.fs.join(this.exits(root), `${name}.json`),
          }),
        },
      });
    }

    const env: Record<string, string> = {
      E2E_URL: addresses.url(),
      E2E_DATA_DIR: this.fs.join(data, E2eRunner.APP),
    };
    for (const [name, server] of servers) {
      if (name === E2eRunner.APP) {
        continue;
      }
      const suffix = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
      env[`E2E_URL_${suffix}`] = addresses.url(name);
      if (server.app) {
        env[`E2E_DATA_DIR_${suffix}`] = this.fs.join(data, name);
      }
    }

    const { config, browsers } = await this.playwrightConfig(root, {
      baseURL: addresses.url(),
      outputDir: this.fs.join(data, "results"),
      webServer,
      watch,
    });
    return { config, env, browsers };
  }

  protected addresses(ports: Map<string, number>): E2eAddresses {
    const port = (server: string = E2eRunner.APP) => {
      const found = ports.get(server);
      if (found === undefined) {
        throw new CommandError(
          `alepha.config.ts reads the address of "${server}", which \`e2e.servers\` does not declare.`,
        );
      }
      return found;
    };
    return { port, url: (server) => `http://localhost:${port(server)}` };
  }

  /**
   * Build an app when its `dist` is stale, for a runtime this machine can
   * spawn: an app deployed to Workers alone is tested on Node.
   */
  protected async buildApp(
    { root, run }: E2eRunOptions,
    app: string,
  ): Promise<{ manifest: BuildManifest; dist: string }> {
    const cwd = this.fs.join(root, app);
    const isMain = app === ".";
    const dist = (isMain && this.build.output?.dist) || "dist";
    const build = (runtime = "") =>
      run(`alepha build --if-stale${runtime}`, {
        root: cwd,
        alias: isMain ? undefined : `alepha build ${app}`,
      });
    const read = () =>
      this.manifests.read(this.fs.join(cwd, dist, "manifest.json"));

    const known =
      isMain &&
      !this.slices.isStaticBuild(this.build) &&
      !this.slices.fromOptions(this.build).some((it) => this.server.spawns(it));
    await build(known ? " --runtime node" : "");

    let manifest = await read();
    if (manifest.runtimes.some((it) => it.runtime === "static")) {
      throw new CommandError(
        `${isMain ? "The app" : app} is a static build, with no server for alepha e2e to start.`,
      );
    }
    if (!this.server.slice(manifest)) {
      await build(" --runtime node");
      manifest = await read();
    }
    return { manifest, dist };
  }

  protected async webServer(
    name: string,
    server: E2eServer,
    context: {
      options: E2eRunOptions;
      addresses: E2eAddresses;
      data: string;
      build?: { manifest: BuildManifest; dist: string };
    },
  ): Promise<{ command?: string; env: ServerEnv; [key: string]: unknown }> {
    const { options, addresses, build } = context;
    const env = this.resolveEnv(server.env, addresses);
    const common = {
      name,
      // Whatever answers there is not this run's server.
      reuseExistingServer: false,
      timeout: 120_000,
      // The server logs little more than its errors, and Playwright hides stdout by default.
      stdout: "pipe",
      stderr: "pipe",
    };

    if (!build) {
      return {
        ...common,
        command: server.command,
        cwd: this.fs.resolve(options.root),
        ...(server.path
          ? { url: `${addresses.url(name)}${server.path}` }
          : { port: addresses.port(name) }),
        env,
      };
    }

    const cwd = this.fs.resolve(options.root, server.app!);
    const slice = this.server.slice(build.manifest)!;
    return {
      ...common,
      command: this.server.command(slice, build.dist),
      // The server finds `dist/public` from its working directory.
      cwd,
      // 503 until the migrations and the start hooks are done.
      url: `${addresses.url(name)}/readyz`,
      env: {
        ...(await this.isolate(cwd, build.manifest)),
        ...this.server.env(addresses.port(name)),
        // Its errors, and the signal that stopped it, which the core logs.
        LOG_LEVEL: "alepha.core:info,error",
        PUBLIC_URL: addresses.url(name),
        DATA_DIR: context.data,
        // The built server refuses the default one. Not generated: nothing
        // outside this machine is signed with it.
        APP_SECRET: "alepha-e2e-secret-never-used-outside-a-test-run",
        ...(env.DATABASE_URL
          ? {}
          : await this.database(name, cwd, build.manifest, options.dialect)),
        ...(name === E2eRunner.APP ? this.testAccounts() : {}),
        ...env,
      },
    };
  }

  /**
   * `e2e.users` as the app reads them. Accounts with no password are refused
   * on a server the network reaches.
   */
  protected testAccounts(): Record<string, string> {
    const users = Object.entries((this.options as E2eOptions).users ?? {});
    if (users.length === 0) {
      return {};
    }
    return {
      SERVER_HOST: "127.0.0.1",
      TEST_ACCOUNTS: JSON.stringify(
        users.map(([id, user]) => ({ id, ...user })),
      ),
    };
  }

  protected resolveEnv(
    env: E2eEnv | undefined,
    addresses: E2eAddresses,
  ): Record<string, string> {
    return (typeof env === "function" ? env(addresses) : env) ?? {};
  }

  /**
   * Remove what the machine says about the app: every variable it declares,
   * which the manifest lists, and every variable of its `.env` files, which
   * the CLI has already loaded. A key exported in a terminal would otherwise
   * send test payments to a real provider.
   */
  protected async isolate(
    root: string,
    manifest: BuildManifest,
  ): Promise<ServerEnv> {
    const env: ServerEnv = {};
    for (const { name } of [...manifest.secrets, ...manifest.variables]) {
      env[name] = undefined;
    }
    for (const name of Object.keys(await this.envUtils.parseEnv(root))) {
      env[name] = undefined;
    }
    return env;
  }

  // ===========================================
  // Database
  // ===========================================

  /**
   * An empty database: SQLite in memory, or a schema of its own on the
   * Postgres server `POSTGRES_TEST_URL` names, as `alepha test` uses it. The
   * app migrates it as it starts.
   */
  protected async database(
    name: string,
    root: string,
    manifest: BuildManifest,
    asked?: "sqlite" | "postgres",
  ): Promise<Record<string, string>> {
    if (!manifest.resources.hasDatabase) {
      return {};
    }
    const dialects = await this.server.dialects(root, manifest);
    const dialect =
      asked && dialects.includes(asked)
        ? asked
        : dialects.includes("sqlite")
          ? "sqlite"
          : "postgres";
    if (dialect === "sqlite") {
      return { DATABASE_URL: "sqlite://:memory:" };
    }

    const url = process.env.POSTGRES_TEST_URL;
    if (!url) {
      throw new CommandError(
        `${name === E2eRunner.APP ? "The app" : name} runs on Postgres: alepha e2e needs POSTGRES_TEST_URL, a server for tests (postgres://user:password@host:port/database).`,
      );
    }
    // Named as a spec's schema, so a run that was killed is cleaned up by the
    // next `alepha test --dialect postgres`.
    const seconds = Math.floor(this.dateTime.nowMillis() / 1000);
    const schema = `test_alepha_${seconds}_${randomBytes(4).toString("hex")}`;
    this.schemas.push({ url, schema });
    return { DATABASE_URL: url, POSTGRES_SCHEMA: schema };
  }

  protected async dropSchemas(): Promise<void> {
    if (this.schemas.length === 0) {
      return;
    }
    const { connect } = await import("drizzle-orm/postgres");
    for (const { url, schema } of this.schemas.splice(0)) {
      const client = await connect(url);
      try {
        await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await client.end();
      }
    }
  }

  // ===========================================
  // Playwright config
  // ===========================================

  protected async playwrightConfig(
    root: string,
    resolved: {
      baseURL: string;
      outputDir: string;
      webServer: unknown[];
      watch: string;
    },
  ): Promise<{ config: Record<string, unknown>; browsers: string[] }> {
    const declared = this.options as E2eOptions;
    const { use, expect, projects, ...rest } = declared.playwright ?? {};
    const ci = Boolean(process.env.CI);
    const [user] = Object.keys(declared.users ?? {});

    const { devices } = await this.tools.load<{
      devices: Record<string, PlaywrightDevice>;
    }>("@playwright/test", root);
    const names = declared.devices ?? ["Desktop Chrome"];
    const unknown = names.filter((name) => !devices[name]);
    if (unknown.length > 0) {
      throw new CommandError(
        `Playwright has no device named ${unknown.map((it) => `"${it}"`).join(", ")}.`,
      );
    }

    const setup = (await this.files(root, this.dir)).some((file) =>
      E2eRunner.SETUP.test(file),
    );
    const tested: NonNullable<typeof projects> =
      projects ?? names.map((name) => ({ name, use: devices[name] as {} }));
    const all = setup
      ? [
          {
            name: "setup",
            testMatch: E2eRunner.SETUP,
            // The state the setup is about to write does not exist yet.
            use: {
              ...devices[names[0]],
              storageState: { cookies: [], origins: [] },
            },
          },
          ...tested.map((project) => ({
            ...project,
            dependencies: ["setup", ...(project.dependencies ?? [])],
          })),
        ]
      : tested;

    const browsers = new Set<string>();
    for (const project of all) {
      const using = { ...use, ...project.use } as {
        browserName?: string;
        defaultBrowserType?: string;
      };
      browsers.add(using.browserName ?? using.defaultBrowserType ?? "chromium");
    }

    const config = {
      testMatch: E2eRunner.SPEC,
      reporter: "list",
      // The tests share one server and its database.
      fullyParallel: false,
      workers: 1,
      forbidOnly: ci,
      retries: ci ? 2 : 0,
      timeout: 60_000,
      outputDir: resolved.outputDir,
      ...rest,
      expect: { timeout: ci ? 15_000 : 5_000, ...expect },
      use: {
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
        // Read by the `test` of `alepha/testing/e2e`.
        ...(user ? { user } : {}),
        ...use,
        baseURL: resolved.baseURL,
      },
      projects: all,
      testDir: this.fs.resolve(root, this.dir),
      webServer: resolved.webServer,
      // Last, so it is undone first: the app's own teardown may stop a server.
      // One that ended during the app's setup is seen as soon as it starts.
      globalSetup: [rest.globalSetup ?? [], resolved.watch].flat(),
    };
    return {
      config: this.anchor(root, config),
      browsers: [...browsers],
    };
  }

  /**
   * Playwright reads a path from the folder of its config, which is not where
   * the person wrote it.
   */
  protected anchor(
    root: string,
    config: Record<string, any>,
  ): Record<string, unknown> {
    const at = (path: string) => this.fs.resolve(root, path);
    // A bare name is a package.
    const script = (path: string) => (path.startsWith(".") ? at(path) : path);
    const anchored = { ...config };
    for (const key of ["outputDir", "snapshotDir", "testDir", "tsconfig"]) {
      if (typeof anchored[key] === "string") {
        anchored[key] = at(anchored[key]);
      }
    }
    for (const key of ["globalSetup", "globalTeardown"]) {
      if (anchored[key]) {
        anchored[key] = [anchored[key]].flat().map(script);
      }
    }
    if (Array.isArray(anchored.reporter)) {
      anchored.reporter = anchored.reporter.map(
        ([name, options]: [string, Record<string, unknown> | undefined]) => {
          const result = { ...options };
          for (const key of ["outputFolder", "outputFile", "outputDir"]) {
            if (typeof result[key] === "string") {
              result[key] = at(result[key]);
            }
          }
          return [script(name), result];
        },
      );
    }
    if (Array.isArray(anchored.projects)) {
      anchored.projects = anchored.projects.map((project) =>
        this.anchor(root, project),
      );
    }
    return anchored;
  }

  /**
   * As JavaScript rather than JSON: a pattern stays a pattern, and an
   * `undefined` variable is one Playwright removes.
   */
  protected serialize(value: unknown, path = "playwright"): string {
    if (value === undefined) {
      return "undefined";
    }
    if (value instanceof RegExp) {
      return String(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((it, i) => this.serialize(it, `${path}[${i}]`)).join(", ")}]`;
    }
    if (typeof value === "object" && value !== null) {
      const entries = Object.entries(value).map(
        ([key, it]) =>
          `${JSON.stringify(key)}: ${this.serialize(it, `${path}.${key}`)}`,
      );
      return `{ ${entries.join(", ")} }`;
    }
    if (typeof value === "function" || typeof value === "symbol") {
      throw new CommandError(
        `\`${path}\` is a ${typeof value}, which alepha.config.ts cannot hand to Playwright. A project that needs one keeps a playwright.config.ts.`,
      );
    }
    return JSON.stringify(value);
  }
}
