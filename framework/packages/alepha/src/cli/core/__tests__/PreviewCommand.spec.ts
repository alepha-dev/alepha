import { type ChildProcess, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryShellProvider,
  NodeFileSystemProvider,
  NodeShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PreviewCommand } from "../commands/preview.ts";

const PRODUCTION = "postgres://owner:secret@db.example.app:5432/production";

/**
 * A command of the preview, and the environment it was given.
 */
interface PreviewCall {
  command: string;
  env: Record<string, string | undefined>;
}

/**
 * Runs the server for real, and the build only in name.
 */
class ServerShell extends NodeShellProvider {
  public override async run(
    command: string | string[],
    options: Parameters<NodeShellProvider["run"]>[1] = {},
  ): Promise<string> {
    return String(command).startsWith("alepha build")
      ? ""
      : await super.run(command, options);
  }
}

describe("PreviewCommand", () => {
  let app: string;

  beforeEach(() => {
    app = realpathSync(mkdtempSync(join(tmpdir(), "alepha-preview-spec-")));
    write("package.json", JSON.stringify({ name: "acme", type: "module" }));
    for (const name of [
      "APP_SECRET",
      "APP_SECRET_FILE",
      "BUN_ENV",
      "DATABASE_URL",
      "PORT",
      "PUBLIC_URL",
      "SERVER_PORT",
    ]) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(app, { recursive: true, force: true });
  });

  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), content);
  };

  /**
   * What a build for `runtimes` leaves in `dist/`.
   */
  const build = (
    runtimes: string[],
    manifest: Record<string, unknown> = {},
    hasDatabase = true,
  ) =>
    write(
      "dist/manifest.json",
      JSON.stringify({
        manifestVersion: 2,
        project: "acme",
        runtimes: runtimes.map((runtime) => ({
          runtime,
          ...(runtime !== "static" && { entry: `index.${runtime}.js` }),
        })),
        resources: {
          hasDatabase,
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
        ...manifest,
      }),
    );

  const create = (shell: typeof MemoryShellProvider | typeof ServerShell) =>
    Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: shell });

  const preview = async (argv = "") => {
    const alepha = create(MemoryShellProvider);
    await alepha
      .inject(CliProvider)
      .run(alepha.inject(PreviewCommand).preview, { argv, root: app });
    const calls: PreviewCall[] = alepha
      .inject(MemoryShellProvider)
      .calls.map((it) => ({
        command: it.command.replaceAll(app, "<app>"),
        env: it.options.env ?? {},
      }));
    return { calls, server: calls.at(-1)! };
  };

  const SQLITE = () =>
    `sqlite://${join(app, "node_modules/.alepha/preview/sqlite.db")}`;

  it("builds if stale, then starts the primary slice in production mode", async () => {
    build(["node", "workerd"]);

    const { calls, server } = await preview();

    expect(calls.map((it) => it.command)).toEqual([
      "alepha build --if-stale",
      'node "dist/index.node.js"',
    ]);
    expect(server.env).toMatchObject({
      NODE_ENV: "production",
      SERVER_PORT: "3000",
      PUBLIC_URL: "http://localhost:3000",
      DATABASE_URL: SQLITE(),
    });
    expect(server.env.APP_SECRET).toHaveLength(64);
  });

  it("passes --runtime on to the build, and serves on --port", async () => {
    build(["bun", "node"]);
    vi.stubEnv("SERVER_PORT", "4000");

    const { calls, server } = await preview("--runtime bun,node --port 3999");

    expect(calls.map((it) => it.command)).toEqual([
      "alepha build --if-stale --runtime bun,node",
      // Bun would read `.env.production` by itself.
      'bun --no-env-file "dist/index.bun.js"',
    ]);
    expect(server.env.SERVER_PORT).toBe("3999");
    expect((await preview()).server.env.SERVER_PORT).toBe("4000");
  });

  it("gives the server .env, behind the shell, and keeps its secret", async () => {
    build(["node"]);
    write(
      ".env",
      "DATABASE_URL=sqlite://mine.db\nMAIL_TOKEN=file\nPAYMENT_KEY=file\n",
    );
    vi.stubEnv("PAYMENT_KEY", "shell");

    const first = (await preview()).server.env;
    expect(first).toMatchObject({
      DATABASE_URL: "sqlite://mine.db",
      MAIL_TOKEN: "file",
    });
    // Not laid over the variable the server inherits.
    expect(first).not.toHaveProperty("PAYMENT_KEY");

    expect((await preview()).server.env.APP_SECRET).toBe(first.APP_SECRET);
  });

  it("never gives the server a value of .env.production", async () => {
    build(["node"]);
    write(
      ".env.production",
      `HOST=db.example.app\nDATABASE_URL=postgres://owner:secret@\${HOST}:5432/production\nAPP_SECRET=production-secret\nONLY_THERE=1\n`,
    );
    write(
      "dist/index.node.js",
      `import { writeFileSync } from "node:fs";
writeFileSync("env.json", JSON.stringify(process.env));
`,
    );
    const run = async () => {
      const alepha = create(ServerShell);
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(PreviewCommand).preview, { argv: "", root: app });
      const text = readFileSync(join(app, "env.json"), "utf8");
      return { text, env: JSON.parse(text) };
    };

    const { text, env } = await run();
    expect(env.DATABASE_URL).toBe(SQLITE());
    expect(env).not.toHaveProperty("ONLY_THERE");
    expect(text).not.toContain("production-secret");

    // Bun loads the file into the CLI itself once NODE_ENV says production,
    // with its variables expanded.
    if (process.versions.bun) {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("DATABASE_URL", PRODUCTION);
      expect((await run()).env.DATABASE_URL).toBe(SQLITE());
    }
  });

  it("asks for a database it cannot make up", async () => {
    build(["node"], { dialects: ["postgres"] });
    write(".env.production", `DATABASE_URL=${PRODUCTION}\n`);

    await expect(preview()).rejects.toThrow(/DATABASE_URL names no local/);

    write(".env", "DATABASE_URL=postgres://dev@localhost:5432/dev\n");
    expect((await preview()).server.env.DATABASE_URL).toBe(
      "postgres://dev@localhost:5432/dev",
    );
  });

  describe("static", () => {
    let server: ChildProcess | undefined;

    afterEach(() => {
      server?.kill("SIGKILL");
    });

    const freePort = () =>
      new Promise<number>((resolve) => {
        const probe = createServer();
        probe.listen(0, () => {
          const { port } = probe.address() as { port: number };
          probe.close(() => resolve(port));
        });
      });

    it("serves dist/public with its _headers and the 200.html fallback", async () => {
      build(["static"], { browser: ["API_URL"] });
      write("dist/public/index.html", "<p>home</p>");
      write("dist/public/200.html", "<p>shell</p>");
      write("dist/public/404.html", "<p>missing</p>");
      write("dist/public/config.js", "built();");
      write("dist/public/_headers", "/*\n  X-Site: acme\n");
      symlinkSync(
        dirname(createRequire(import.meta.url).resolve("alepha/package.json")),
        join(mkdirp("node_modules"), "alepha"),
        "junction",
      );
      const port = await freePort();
      const started = (await preview(`--port ${port}`)).server;

      const [executable, ...args] = [
        ...started.command
          .replaceAll("<app>", app)
          .matchAll(/"([^"]+)"|(\S+)/g),
      ].map((it) => it[1] ?? it[2]);
      server = spawn(executable, args, {
        cwd: app,
        env: { ...process.env, ...started.env },
        stdio: "ignore",
      });
      const get = (path: string) => fetch(`http://localhost:${port}${path}`);
      await vi.waitFor(() => get("/"), { timeout: 30_000, interval: 50 });

      const home = await get("/");
      expect([home.status, await home.text()]).toEqual([200, "<p>home</p>"]);
      expect(home.headers.get("x-site")).toBe("acme");
      const deep = await get("/orders/12");
      expect([deep.status, await deep.text()]).toEqual([200, "<p>shell</p>"]);
      expect((await get("/gone.js")).status).toBe(404);
      // The file of the build, as on any static host.
      expect(await (await get("/config.js")).text()).toBe("built();");
    }, 60_000);

    const mkdirp = (path: string) => {
      mkdirSync(join(app, path), { recursive: true });
      return join(app, path);
    };
  });

  describe("workerd", () => {
    const worker = (config: Record<string, unknown> = {}) =>
      write(
        "dist/wrangler.jsonc",
        JSON.stringify({
          main: "./main.cloudflare.js",
          assets: { directory: "./public", binding: "ASSETS" },
          ...config,
        }),
      );

    const vars = () =>
      readFileSync(
        join(app, "node_modules/.alepha/preview/worker.env"),
        "utf8",
      );

    const config = () =>
      JSON.parse(
        readFileSync(
          join(app, "node_modules/.alepha/preview/wrangler.json"),
          "utf8",
        ),
      );

    it("says how to install wrangler", async () => {
      build(["workerd"]);
      worker();
      write("package-lock.json", "{}");

      await expect(preview()).rejects.toThrow(
        "npm install --save-dev wrangler",
      );
    });

    it("runs wrangler on the build, with the variables in a file", async () => {
      build(["workerd"], {}, false);
      worker({
        vars: { PUBLIC_URL: "https://acme.example.app" },
        routes: [{ pattern: "acme.example.app", custom_domain: true }],
      });
      write("node_modules/.bin/wrangler", "");
      write(".env", "NODE_ENV=development\nMAIL_TOKEN='a$b \"c\"'\n");
      write(".env.production", "MAIL_TOKEN=live-token\nONLY_THERE=1\n");
      vi.stubEnv("PAYMENT_KEY", "it's");

      const { calls } = await preview("--port 3999");

      expect(calls.map((it) => it.command)).toEqual([
        "alepha build --if-stale",
        'wrangler dev --local --config="<app>/node_modules/.alepha/preview/wrangler.json" --port=3999 --env-file="<app>/node_modules/.alepha/preview/worker.env" --persist-to="<app>/node_modules/.alepha/preview/worker"',
      ]);
      // Every request would get the production host.
      expect(config()).not.toHaveProperty("routes");
      expect(config().main).toBe(join(app, "dist/main.cloudflare.js"));
      expect(vars().match(/NODE_ENV=.*/g)).toEqual(["NODE_ENV=production"]);
      expect(vars()).toContain("MAIL_TOKEN='a\\$b \"c\"'\n");
      expect(vars()).toContain("PAYMENT_KEY=`it's`\n");
      // The config's own wins, as it does deployed.
      expect(vars()).not.toContain("PUBLIC_URL");
      expect(vars()).not.toContain("live-token");
      expect(vars()).not.toContain("ONLY_THERE");
    });

    it("migrates a local D1, never the one of the build", async () => {
      build(["workerd"]);
      worker({
        vars: { DATABASE_URL: "d1://DB" },
        d1_databases: [{ binding: "DB", database_id: "production-id" }],
      });
      write("node_modules/.bin/wrangler", "");
      write("migrations/sqlite/0000_first/migration.sql", "SELECT 1;");

      const { calls } = await preview();

      expect(calls[1].command).toMatch(/^wrangler d1 migrations apply DB /);
      expect(config()).toMatchObject({
        main: join(app, "dist/main.cloudflare.js"),
        assets: { directory: join(app, "dist/public"), binding: "ASSETS" },
        vars: { DATABASE_URL: "d1://DB" },
      });
      expect(config().d1_databases).toEqual([
        {
          binding: "DB",
          database_name: "preview",
          database_id: "preview",
          migrations_dir: "../../../migrations/sqlite",
          migrations_pattern: "../../../migrations/sqlite/*/migration.sql",
        },
      ]);
      expect(vars()).not.toContain("DATABASE_URL");
    });

    it("binds a local Postgres in place of the build's Hyperdrive", async () => {
      build(["workerd"]);
      worker({
        vars: { DATABASE_URL: "hyperdrive://HYPERDRIVE" },
        hyperdrive: [{ binding: "HYPERDRIVE", id: "production-id" }],
      });
      write("node_modules/.bin/wrangler", "");
      write("migrations/sqlite/0000_first/migration.sql", "SELECT 1;");
      write(".env.production", `DATABASE_URL=${PRODUCTION}\n`);

      await expect(preview()).rejects.toThrow(/DATABASE_URL names no local/);

      const url = "postgres://dev@localhost:5432/dev";
      write(".env", `DATABASE_URL=${url}\n`);
      const { calls } = await preview();

      expect(calls).toHaveLength(2);
      expect(config().vars.DATABASE_URL).toBe("hyperdrive://HYPERDRIVE");
      expect(config().hyperdrive).toEqual([
        { binding: "HYPERDRIVE", id: "preview", localConnectionString: url },
      ]);
      expect(config()).not.toHaveProperty("d1_databases");
      expect(vars()).not.toContain("DATABASE_URL");
    });

    it("runs an app with no binding on the database it declares", async () => {
      build(["workerd"], { dialects: ["postgres"] });
      worker();
      write("node_modules/.bin/wrangler", "");
      // Left from before the app moved.
      write("migrations/sqlite/0000_first/migration.sql", "SELECT 1;");

      await expect(preview()).rejects.toThrow(/DATABASE_URL names no local/);

      write(".env", "DATABASE_URL=postgres://dev@localhost:5432/dev\n");
      await preview();
      expect(config().hyperdrive).toHaveLength(1);
    });
  });
});
