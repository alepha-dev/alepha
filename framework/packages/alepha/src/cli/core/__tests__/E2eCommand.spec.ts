import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryShellProvider,
  NodeFileSystemProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import type { E2eOptions } from "../atoms/e2eOptions.ts";
import { E2eCommand } from "../commands/e2e.ts";
import { E2ePorts } from "../services/E2ePorts.ts";
import { E2eRunner } from "../services/E2eRunner.ts";

/**
 * Leaves the manifest a build would, for the runtime the command asks for.
 */
class BuildingShell extends MemoryShellProvider {
  public runtime = "node";
  public manifest: Record<string, unknown> = {};

  public override async run(
    command: string | string[],
    options: { root?: string; env?: Record<string, string | undefined> } = {},
  ): Promise<string> {
    const build = /^alepha build --if-stale(?: --runtime (\w+))?$/.exec(
      String(command),
    );
    if (build) {
      const runtime = build[1] ?? this.runtime;
      const dist = join(options.root!, "dist");
      mkdirSync(dist, { recursive: true });
      writeFileSync(
        join(dist, "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          project: "acme",
          runtimes: [{ runtime, entry: `index.${runtime}.js` }],
          resources: {
            hasDatabase: true,
            hasBucket: false,
            hasAnalytics: false,
            hasKV: false,
            hasQueue: false,
            hasCron: false,
            hasWebSocket: false,
          },
          crons: [],
          secrets: [{ name: "PAYMENT_KEY" }, { name: "APP_SECRET" }],
          variables: [{ name: "DATABASE_URL" }, { name: "PUBLIC_URL" }],
          ...this.manifest,
        }),
      );
    }
    return await super.run(command, options);
  }
}

class RecordingRunner extends E2eRunner {
  public dropped: string[] = [];

  protected override async dropSchemas(): Promise<void> {
    this.dropped.push(...this.schemas.splice(0).map((it) => it.schema));
  }
}

describe("E2eCommand", () => {
  let app: string;

  beforeEach(() => {
    app = join(
      realpathSync(mkdtempSync(join(tmpdir(), "alepha-e2e-spec-"))),
      "app",
    );
    write("package.json", JSON.stringify({ name: "acme", type: "module" }));
    write("e2e/home.spec.ts", 'import { test } from "@playwright/test";');
    for (const name of ["CI", "E2E_PORT", "POSTGRES_TEST_URL"]) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dirname(app), { recursive: true, force: true });
  });

  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), content);
  };

  const create = (e2e?: E2eOptions) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: BuildingShell })
      .with({ provide: E2eRunner, use: RecordingRunner });
    defineConfig({ e2e })(alepha);
    const shell = alepha.inject(BuildingShell);
    return {
      shell,
      runner: alepha.inject(RecordingRunner),
      commands: () =>
        shell.calls.map((it) =>
          it.command
            .replaceAll(app, "<app>")
            .replace(/"[^"]*[\\/]cli\.js"/, "playwright"),
        ),
      run: (argv: string | string[] = "") =>
        alepha
          .inject(CliProvider)
          .run(alepha.inject(E2eCommand).e2e, { argv, root: app }),
      /**
       * What Playwright would load.
       */
      config: async () => {
        const file = join(app, "node_modules/.alepha/playwright.config.mjs");
        return (await import(/* @vite-ignore */ pathToFileURL(file).href))
          .default;
      },
    };
  };

  /**
   * The command line a server's supervisor starts.
   */
  const commandOf = (server: { env: Record<string, string> }) =>
    JSON.parse(server.env.ALEPHA_E2E_SERVER).command;

  it("builds, then runs Playwright on the build", async () => {
    const { run, commands, config, shell } = create();
    await run(["home", "login", "--grep", "two words", "--shard", "2/3"]);

    expect(commands()).toEqual([
      "alepha build --if-stale",
      "node playwright install chromium",
      'node playwright test --config="<app>/node_modules/.alepha/playwright.config.mjs" "home" "login" --grep="two words" --shard=2/3',
    ]);
    const { webServer, use, testDir, projects } = await config();
    expect(testDir).toBe(join(app, "e2e"));
    expect(projects.map((it: { name: string }) => it.name)).toEqual([
      "Desktop Chrome",
    ]);
    expect(webServer).toHaveLength(1);
    expect(commandOf(webServer[0])).toBe('node "dist/index.node.js"');
    expect(webServer[0]).toMatchObject({
      command: `node "${join(app, "node_modules/.alepha/e2e-server.mjs")}"`,
      cwd: app,
      url: `${use.baseURL}/readyz`,
      reuseExistingServer: false,
    });
    expect(shell.calls.at(-1)!.options.env).toEqual({
      E2E_URL: use.baseURL,
      E2E_DATA_DIR: join(app, "node_modules/.alepha/e2e/app"),
    });
  });

  it("gives the server an environment that owes nothing to the machine", async () => {
    vi.stubEnv("PAYMENT_KEY", "live_key");
    vi.stubEnv("DATABASE_URL", "sqlite://dev.db");
    write(".env", "MAIL_TOKEN=real\n");

    const { run, config } = create({ env: { ADMIN_EMAIL: "a@example.com" } });
    await run();

    const { webServer, use } = await config();
    const { env } = webServer[0];
    // Present and undefined: the way Playwright removes a variable.
    expect(Object.entries(env)).toContainEqual(["PAYMENT_KEY", undefined]);
    expect(Object.entries(env)).toContainEqual(["MAIL_TOKEN", undefined]);
    expect(env).toMatchObject({
      NODE_ENV: "production",
      DATABASE_URL: "sqlite://:memory:",
      DATA_DIR: join(app, "node_modules/.alepha/e2e/app"),
      PUBLIC_URL: use.baseURL,
      SERVER_PORT: new URL(use.baseURL).port,
      ADMIN_EMAIL: "a@example.com",
    });
    expect(env.APP_SECRET.length).toBeGreaterThan(32);
  });

  it("empties what an earlier run left", async () => {
    write("node_modules/.alepha/e2e/app/emails/old.eml.json", "{}");
    write("node_modules/.alepha/sqlite.db", "dev");

    await create().run();

    expect(existsSync(join(app, "node_modules/.alepha/e2e/app"))).toBe(false);
    expect(existsSync(join(app, "node_modules/.alepha/sqlite.db"))).toBe(true);
  });

  it("starts Bun without its own reading of .env", async () => {
    const { run, config, shell } = create();
    shell.runtime = "bun";
    await run();

    expect(commandOf((await config()).webServer[0])).toBe(
      'bun --no-env-file "dist/index.bun.js"',
    );
  });

  it("tests an app built for Workers alone on Node", async () => {
    const { run, commands, shell } = create();
    shell.runtime = "workerd";
    await run();

    expect(commands().slice(0, 2)).toEqual([
      "alepha build --if-stale",
      "alepha build --if-stale --runtime node",
    ]);
  });

  it("refuses a static build, which has no server", async () => {
    const { run, shell } = create();
    shell.runtime = "static";

    await expect(run()).rejects.toThrow(/static build/);
  });

  describe("on Postgres", () => {
    it("runs in a schema of its own, dropped after", async () => {
      vi.stubEnv("POSTGRES_TEST_URL", "postgres://test@localhost:1/test");
      const { run, config, runner } = create();
      await run("--dialect postgres");

      const { env } = (await config()).webServer[0];
      expect(env.DATABASE_URL).toBe("postgres://test@localhost:1/test");
      expect(env.POSTGRES_SCHEMA).toMatch(/^test_alepha_\d+_[0-9a-f]{8}$/);
      expect(runner.dropped).toEqual([env.POSTGRES_SCHEMA]);
    });

    it("drops the schema of a run that failed", async () => {
      vi.stubEnv("POSTGRES_TEST_URL", "postgres://test@localhost:1/test");
      const { run, runner, shell } = create({ devices: ["Desktop Chrome"] });
      shell.isInstalled = async () => true;
      const original = shell.run.bind(shell);
      shell.run = async (command, options) => {
        if (String(command).includes(" test ")) {
          throw new Error("1 failed");
        }
        return await original(command, options);
      };

      await expect(run("--dialect postgres")).rejects.toThrow();
      expect(runner.dropped).toHaveLength(1);
    });

    it("needs a server for an app that keeps Postgres migrations alone", async () => {
      write("migrations/postgres/0000/migration.sql", "");
      const { run } = create();

      await expect(run()).rejects.toThrow(/needs POSTGRES_TEST_URL/);

      const listed = create();
      rmSync(join(app, "migrations"), { recursive: true });
      listed.shell.manifest = { dialects: ["postgres"] };
      await expect(listed.run()).rejects.toThrow(/needs POSTGRES_TEST_URL/);
    });
  });

  it("starts the other servers first, each on a port of its own", async () => {
    write("../directory/package.json", "{}");
    const { run, commands, config, shell } = create({
      servers: {
        "mock-idp": {
          command: "node e2e/mock-idp.ts",
          path: "/health",
          env: (e2e) => ({ PORT: String(e2e.port("mock-idp")) }),
        },
        directory: { app: "../directory" },
      },
      env: (e2e) => ({
        ISSUER: e2e.url("mock-idp"),
        DIRECTORY: e2e.url("directory"),
        SELF: e2e.url(),
      }),
    });
    await run();

    expect(commands().slice(0, 2)).toEqual([
      "alepha build --if-stale",
      "alepha build --if-stale",
    ]);
    const { webServer, use } = await config();
    const [idp, directory, main] = webServer;
    const origin = `http://localhost:${idp.env.PORT}`;
    expect(commandOf(idp)).toBe("node e2e/mock-idp.ts");
    expect(idp).toMatchObject({
      cwd: app,
      url: `${origin}/health`,
      env: { PORT: idp.env.PORT },
    });
    expect(directory.cwd).toBe(join(dirname(app), "directory"));
    expect(directory.env.DATA_DIR).not.toBe(main.env.DATA_DIR);
    expect(main.env).toMatchObject({
      ISSUER: origin,
      DIRECTORY: directory.env.PUBLIC_URL,
      SELF: use.baseURL,
    });
    expect(new Set([origin, directory.env.PUBLIC_URL, use.baseURL]).size).toBe(
      3,
    );
    expect(shell.calls.at(-1)!.options.env).toMatchObject({
      E2E_URL_MOCK_IDP: origin,
      E2E_URL_DIRECTORY: directory.env.PUBLIC_URL,
      E2E_DATA_DIR_DIRECTORY: directory.env.DATA_DIR,
    });
  });

  it("keeps a port for a server a test starts", async () => {
    const { run, config, shell } = create({
      servers: { partner: {} },
      env: (e2e) => ({ PARTNER_URL: e2e.url("partner") }),
    });
    await run();

    const { webServer } = await config();
    expect(webServer).toHaveLength(1);
    expect(shell.calls.at(-1)!.options.env).toMatchObject({
      E2E_URL_PARTNER: webServer[0].env.PARTNER_URL,
    });
  });

  it("refuses a server that is both an app and a command", async () => {
    const { run } = create({
      servers: { both: { app: "../a", command: "node b" } },
    });

    await expect(run()).rejects.toThrow(/either `app` or `command`/);
  });

  it("names a server the config reads and does not declare", async () => {
    const { run } = create({ env: (e2e) => ({ URL: e2e.url("nope") }) });

    await expect(run()).rejects.toThrow(/"nope"/);
  });

  it("runs the setup files before every device", async () => {
    write("e2e/auth.setup.ts", "");
    const { run, commands, config } = create({
      devices: ["Desktop Chrome", "iPhone 15"],
      playwright: { use: { storageState: "e2e/.auth.json" } },
    });
    await run();

    const { projects } = await config();
    expect(projects.map((it: { name: string }) => it.name)).toEqual([
      "setup",
      "Desktop Chrome",
      "iPhone 15",
    ]);
    // Not the state it is about to write.
    expect(projects[0].use.storageState).toEqual({ cookies: [], origins: [] });
    expect(projects[1].dependencies).toEqual(["setup"]);
    expect(projects[2].dependencies).toEqual(["setup"]);
    expect(commands()).toContain("node playwright install chromium webkit");
  });

  it("declares the test accounts to the app, and signs in as the first", async () => {
    const { run, config } = create({
      users: {
        ada: { role: "admin", attributes: { team: "north" } },
        bob: {},
      },
      servers: { directory: { app: "../directory" } },
    });
    await run();

    const { use, webServer } = await config();
    expect(use.user).toBe("ada");
    const [directory, app] = webServer;
    // Passwordless accounts are refused on a server the network reaches.
    expect(app.env.SERVER_HOST).toBe("127.0.0.1");
    expect(JSON.parse(app.env.TEST_ACCOUNTS)).toEqual([
      { id: "ada", role: "admin", attributes: { team: "north" } },
      { id: "bob" },
    ]);
    expect(directory.env.TEST_ACCOUNTS).toBeUndefined();
  });

  it("starts signed out when asked to, or with no account", async () => {
    const signedOut = create({
      users: { ada: {} },
      playwright: { use: { user: null } },
    });
    await signedOut.run();
    expect((await signedOut.config()).use.user).toBeNull();
  });

  it("merges Playwright options, whose paths are the app's", async () => {
    const { run, config } = create({
      playwright: {
        workers: 3,
        testMatch: /\.browser\.ts$/,
        globalSetup: "./e2e/global.ts",
        reporter: [["html", { outputFolder: "report" }]],
        use: { locale: "fr-FR" },
      },
    });
    await run();

    const resolved = await config();
    expect(resolved).toMatchObject({
      workers: 3,
      testMatch: /\.browser\.ts$/,
      globalSetup: [
        join(app, "e2e/global.ts"),
        join(app, "node_modules/.alepha/e2e-watch.mjs"),
      ],
      reporter: [["html", { outputFolder: join(app, "report") }]],
      use: { locale: "fr-FR", trace: "retain-on-failure" },
      retries: 0,
    });
  });

  it("refuses a function it cannot write to the config", async () => {
    const { run } = create({
      playwright: { grep: (() => true) as never },
    });

    await expect(run()).rejects.toThrow(/`playwright.grep` is a function/);
  });

  it("leaves a project with a Playwright config to it", async () => {
    write("playwright.config.ts", "export default {};");

    const { run, commands } = create();
    await run();
    expect(commands()).toEqual([
      "node playwright install chromium",
      'node playwright test --config="<app>/playwright.config.ts"',
    ]);

    await expect(create({ env: { A: "1" } }).run()).rejects.toThrow(/Keep one/);
  });

  it("says where to write a first test", async () => {
    rmSync(join(app, "e2e"), { recursive: true });

    await expect(create().run()).rejects.toThrow(
      /e2e\/home\.spec\.ts.*@playwright\/test.*alepha\/testing\/e2e/,
    );
  });

  it("leaves a Vitest suite in e2e/ to alepha test", async () => {
    const { runner } = create();
    expect(await runner.hasSpecs(app)).toBe(true);

    write("e2e/home.spec.ts", 'import { test } from "vitest";');
    expect(await runner.hasSpecs(app)).toBe(false);

    // The import is often in one file of fixtures.
    write("e2e/fixtures.ts", 'export * from "@playwright/test";');
    expect(await runner.hasSpecs(app)).toBe(true);
  });

  it("finds specs that import only alepha/testing/e2e", async () => {
    write(
      "e2e/home.spec.ts",
      'import { expect, test } from "alepha/testing/e2e";',
    );

    const { run, runner, commands } = create();
    expect(await runner.hasSpecs(app)).toBe(true);
    await run();
    expect(commands().at(-1)).toContain("playwright test");

    // The name in a comment is no import.
    write(
      "e2e/home.spec.ts",
      '// Not alepha/testing/e2e.\nimport { test } from "vitest";',
    );
    expect(await runner.hasSpecs(app)).toBe(false);
  });

  it("lets go of its ports, even of a run that failed", async () => {
    const { run, shell } = create();
    const ports = Alepha.create().inject(E2ePorts);
    const [expected] = await ports.take(app, 1);
    ports.release();
    shell.errors.set("alepha build --if-stale", "no");

    await expect(run()).rejects.toThrow();

    expect(await ports.take(app, 1)).toEqual([expected]);
    ports.release();
  });
});
