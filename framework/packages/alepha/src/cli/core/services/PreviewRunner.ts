import { relative } from "node:path";

import { $inject, $store } from "alepha";
import { CommandError, EnvUtils, type RunnerMethod } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider, ShellProvider } from "alepha/system";

import { buildOptions } from "../atoms/buildOptions.ts";
import type { BuildManifest } from "../schemas/buildManifest.ts";
import { previewStaticMjs } from "../templates/previewStaticMjs.ts";
import { AlephaCliUtils } from "./AlephaCliUtils.ts";
import { BuildManifestReader } from "./BuildManifestReader.ts";
import { BuildSlices } from "./BuildSlices.ts";
import { BuiltServer } from "./BuiltServer.ts";
import { PackageManagerUtils } from "./PackageManagerUtils.ts";

export interface PreviewOptions {
  root: string;
  run: RunnerMethod;
  port?: number;
  /**
   * The runtimes to build for, as `alepha build --runtime` takes them.
   */
  runtime?: string;
}

/**
 * Variables laid over this process's own, where `undefined` removes one.
 */
type PreviewEnv = Record<string, string | undefined>;

/**
 * What a preview reads and changes of the `wrangler.jsonc` a build writes.
 */
interface WorkerConfig {
  main: string;
  assets?: { directory: string };
  vars?: Record<string, string>;
  routes?: unknown;
  route?: unknown;
  d1_databases?: WorkerBinding[];
  hyperdrive?: WorkerBinding[];
}

interface WorkerBinding {
  binding: string;
  [key: string]: unknown;
}

/**
 * Builds an app when its `dist/` is stale, then runs that build on this
 * machine: the primary slice, in production mode.
 *
 * ⚠️ The server never gets a value of `.env.production`. The app applies its
 * migrations as it boots, so a preview holding the production `DATABASE_URL`
 * would migrate production. The build does read that file, which is why it is
 * a process of its own: nothing it loads reaches this one.
 */
export class PreviewRunner {
  public static readonly PORT = 3000;

  /**
   * What a preview keeps from one run to the next, apart from the
   * development server's data.
   */
  protected static readonly DATA = "node_modules/.alepha/preview";

  /**
   * The name `alepha build` binds a D1 database under.
   */
  protected static readonly D1 = "DB";

  /**
   * The name it binds a Postgres under, through Hyperdrive.
   */
  protected static readonly HYPERDRIVE = "HYPERDRIVE";

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly shell = $inject(ShellProvider);
  protected readonly envUtils = $inject(EnvUtils);
  protected readonly utils = $inject(AlephaCliUtils);
  protected readonly pm = $inject(PackageManagerUtils);
  protected readonly slices = $inject(BuildSlices);
  protected readonly manifests = $inject(BuildManifestReader);
  protected readonly server = $inject(BuiltServer);
  protected readonly build = $store(buildOptions);

  /**
   * Resolves once the server has stopped.
   */
  public async run(options: PreviewOptions): Promise<void> {
    const root = this.fs.resolve(options.root);
    const runtimes = this.slices.parseFlag(options.runtime);
    await options.run(
      `alepha build --if-stale${runtimes ? ` --runtime ${runtimes.join(",")}` : ""}`,
      { root },
    );

    const dist = this.build.output?.dist || "dist";
    const manifest = await this.manifests.read(
      this.fs.join(root, dist, "manifest.json"),
    );
    const env = await this.localEnv(root);
    const port = options.port ?? this.portOf(env);
    const { command, env: started } = await this.prepare(
      root,
      dist,
      manifest,
      env,
      port,
      options.run,
    );

    options.run.end();
    this.log.info(
      `Previewing the ${manifest.runtimes[0].runtime} build${port ? ` on http://localhost:${port}` : ""}`,
    );
    await this.shell.run(command, { root, env: started });
  }

  /**
   * The command for the primary slice, and the environment it gets.
   */
  protected async prepare(
    root: string,
    dist: string,
    manifest: BuildManifest,
    env: PreviewEnv,
    port: number,
    run: RunnerMethod,
  ): Promise<{ command: string; env: PreviewEnv }> {
    const [primary] = manifest.runtimes;
    if (primary.runtime === "static") {
      return await this.prepareStatic(root, dist, env, port);
    }

    await this.addSecret(root, env);
    // Port 0 is a free one, known to the server alone.
    if (port && !this.valueOf(env, "PUBLIC_URL")) {
      env.PUBLIC_URL = `http://localhost:${port}`;
    }
    if (primary.runtime === "workerd") {
      return await this.prepareWorker(root, dist, manifest, env, port, run);
    }

    await this.addDatabase(root, manifest, env);
    return {
      command: this.server.command(primary, dist),
      env: { ...env, ...this.server.env(port) },
    };
  }

  // ===========================================
  // Environment
  // ===========================================

  /**
   * `.env`, where the shell says nothing: the variables of this process are
   * the server's too.
   */
  protected async localEnv(root: string): Promise<PreviewEnv> {
    const env: PreviewEnv = {};
    if (
      process.versions.bun &&
      [process.env.NODE_ENV, process.env.BUN_ENV].includes("production")
    ) {
      // Bun has read these files into the CLI by itself. By name: it expands
      // `$`, so a value it holds may not be the one the file spells.
      const production = await this.envUtils.parseEnv(root, [
        ".env.production",
        ".env.production.local",
      ]);
      for (const name of Object.keys(production)) {
        env[name] = undefined;
      }
    }
    for (const [name, value] of Object.entries(
      await this.envUtils.parseEnv(root),
    )) {
      if (process.env[name] === undefined || name in env) {
        env[name] = value;
      }
    }
    return env;
  }

  protected valueOf(env: PreviewEnv, name: string): string | undefined {
    return name in env ? env[name] : process.env[name];
  }

  protected portOf(env: PreviewEnv): number {
    const port = Number(
      this.valueOf(env, "SERVER_PORT") || this.valueOf(env, "PORT"),
    );
    return port || PreviewRunner.PORT;
  }

  /**
   * The secret of `alepha dev`, generated on first use: the built server
   * refuses the public default.
   */
  protected async addSecret(root: string, env: PreviewEnv): Promise<void> {
    if (
      this.valueOf(env, "APP_SECRET") ||
      this.valueOf(env, "APP_SECRET_FILE")
    ) {
      return;
    }
    await this.envUtils.ensureDevEnvFile(root);
    const { APP_SECRET } = await this.envUtils.parseEnv(
      this.fs.join(root, "node_modules/.alepha"),
    );
    env.APP_SECRET = APP_SECRET;
  }

  /**
   * A SQLite file of its own. Not the development one, whose schema was
   * pushed: the migrations a production boot replays would fail on it.
   */
  protected async addDatabase(
    root: string,
    manifest: BuildManifest,
    env: PreviewEnv,
  ): Promise<void> {
    if (!manifest.resources.hasDatabase || this.valueOf(env, "DATABASE_URL")) {
      return;
    }
    if (!(await this.server.dialects(root, manifest)).includes("sqlite")) {
      throw this.noPostgres();
    }
    const data = this.fs.join(root, PreviewRunner.DATA);
    await this.fs.mkdir(data, { recursive: true });
    env.DATABASE_URL = `sqlite://${this.fs.join(data, "sqlite.db")}`;
  }

  protected noPostgres(): CommandError {
    return new CommandError(
      "This app runs on Postgres, and DATABASE_URL names no local one. Set it in .env, e.g. DATABASE_URL=postgres://user:password@localhost:5432/mydb (.env.production is never given to a preview).",
    );
  }

  // ===========================================
  // Static
  // ===========================================

  /**
   * The files of the build as a static host serves it: `_headers` applied, `200.html`
   * for an unknown path.
   */
  protected async prepareStatic(
    root: string,
    dist: string,
    env: PreviewEnv,
    port: number,
  ): Promise<{ command: string; env: PreviewEnv }> {
    const entry = await this.utils.writeConfigFile(
      "preview-static.mjs",
      previewStaticMjs(),
      root,
    );
    const flags = process.versions.bun ? " --no-env-file" : "";
    return {
      command: `"${process.execPath}"${flags} "${entry}"`,
      env: {
        ...env,
        ...this.server.env(port),
        STATIC_ROOT: this.fs.join(
          root,
          dist,
          this.build.output?.public || "public",
        ),
        // No manifest: `/config.js` is the file the build wrote, as on a host
        // that only has the files, rather than one made from this environment.
        STATIC_MANIFEST: this.fs.join(root, PreviewRunner.DATA, "none.json"),
      },
    };
  }

  // ===========================================
  // Workers
  // ===========================================

  /**
   * `wrangler dev` on the built Worker. `--local` also turns off the bindings
   * a config marks as remote: they are production's.
   */
  protected async prepareWorker(
    root: string,
    dist: string,
    manifest: BuildManifest,
    env: PreviewEnv,
    port: number,
    run: RunnerMethod,
  ): Promise<{ command: string; env: PreviewEnv }> {
    if (!(await this.hasWrangler(root))) {
      throw new CommandError(
        `This build runs on Cloudflare Workers, and wrangler is not installed. Install it with: ${await this.pm.getInstallCommand(root, "wrangler")}`,
      );
    }
    const data = this.fs.join(root, PreviewRunner.DATA);
    await this.fs.mkdir(data, { recursive: true });
    const config = this.fs.join(data, "wrangler.json");
    const state = `--persist-to="${this.fs.join(data, "worker")}"`;
    const worker = this.localWorker(
      root,
      dist,
      await this.fs.readJsonFile<WorkerConfig>(
        this.fs.join(root, dist, "wrangler.jsonc"),
      ),
    );
    const migrate =
      manifest.resources.hasDatabase &&
      (await this.bindDatabase(root, manifest, env, worker));
    // It may hold the password of a local Postgres.
    await this.fs.writeFile(config, JSON.stringify(worker, null, 2), {
      mode: 0o600,
    });
    if (migrate) {
      await run(
        `wrangler d1 migrations apply ${PreviewRunner.D1} --local --config="${config}" ${state}`,
        { root, alias: "migrate the local D1" },
      );
    }

    const vars = this.fs.join(data, "worker.env");
    await this.fs.writeFile(
      vars,
      this.workerVars(manifest, env, worker.vars ?? {}),
      { mode: 0o600 },
    );
    return {
      command: [
        "wrangler dev --local",
        `--config="${config}"`,
        `--port=${port}`,
        `--env-file="${vars}"`,
        state,
      ].join(" "),
      env: {},
    };
  }

  /**
   * The built config, to be run from outside `dist/`, which `alepha pack`
   * archives whole: its paths become absolute. Without its routes, or
   * wrangler gives every request the production host.
   */
  protected localWorker(
    root: string,
    dist: string,
    { routes, route, ...worker }: WorkerConfig,
  ): WorkerConfig {
    const at = (path: string) => this.fs.resolve(root, dist, path);
    return {
      ...worker,
      main: at(worker.main),
      ...(worker.assets && {
        assets: { ...worker.assets, directory: at(worker.assets.directory) },
      }),
    };
  }

  /**
   * Binds a local database in place of the build's, which is production's or
   * none. Returns whether it is a D1 to migrate: a Worker applies no
   * migration itself.
   */
  protected async bindDatabase(
    root: string,
    manifest: BuildManifest,
    env: PreviewEnv,
    worker: WorkerConfig,
  ): Promise<boolean> {
    const url = this.valueOf(env, "DATABASE_URL") ?? "";
    const local = /^postgres(ql)?:/.test(url);
    const built = worker.vars?.DATABASE_URL ?? "";
    const postgres =
      built.startsWith("hyperdrive:") ||
      (!built.startsWith("d1:") &&
        (local ||
          !(await this.server.dialects(root, manifest)).includes("sqlite")));

    if (postgres) {
      if (!local) {
        throw this.noPostgres();
      }
      const binding = PreviewRunner.HYPERDRIVE;
      worker.vars = { ...worker.vars, DATABASE_URL: `hyperdrive://${binding}` };
      worker.hyperdrive = this.bind(worker.hyperdrive, {
        binding,
        id: "preview",
        localConnectionString: url,
      });
      return false;
    }

    const binding = PreviewRunner.D1;
    const migrations = this.fs.join(root, "migrations/sqlite");
    const dir = relative(
      this.fs.join(root, PreviewRunner.DATA),
      migrations,
    ).replaceAll("\\", "/");
    worker.vars = { ...worker.vars, DATABASE_URL: `d1://${binding}` };
    worker.d1_databases = this.bind(worker.d1_databases, {
      binding,
      database_name: "preview",
      // Never the id a build for production wrote.
      database_id: "preview",
      migrations_dir: dir,
      migrations_pattern: `${dir}/*/migration.sql`,
    });
    if (await this.fs.exists(migrations)) {
      return true;
    }
    this.log.warn(
      "No migrations/sqlite: the local D1 has no table. Create the migrations with: alepha db migrations create",
    );
    return false;
  }

  protected bind(
    bindings: WorkerBinding[] = [],
    added: WorkerBinding,
  ): WorkerBinding[] {
    return [...bindings.filter((it) => it.binding !== added.binding), added];
  }

  protected async hasWrangler(root: string): Promise<boolean> {
    for (let dir = root; ;) {
      if (
        await this.fs.exists(this.fs.join(dir, "node_modules/.bin/wrangler"))
      ) {
        return true;
      }
      const parent = this.fs.resolve(dir, "..");
      if (parent === dir) {
        return await this.shell.isInstalled("wrangler");
      }
      dir = parent;
    }
  }

  /**
   * A Worker reads no process environment: what the app declares, and the
   * project's `.env`, go to it through a file. Without the names the config
   * sets itself, such as the `DATABASE_URL` that points at a binding.
   */
  protected workerVars(
    manifest: BuildManifest,
    env: PreviewEnv,
    own: object,
  ): string {
    const names = new Set([
      ...[...manifest.secrets, ...manifest.variables].map((it) => it.name),
      ...Object.keys(env),
    ]);
    // Whatever `.env` says: this is the production build.
    names.delete("NODE_ENV");
    const lines = "NODE_ENV" in own ? [] : ["NODE_ENV=production"];
    for (const name of names) {
      const value = this.valueOf(env, name);
      if (value === undefined || name in own) {
        continue;
      }
      // No dotenv quote can be escaped, and wrangler expands `$`.
      const quote = ["'", "`", '"'].find((it) => !value.includes(it));
      if (!quote) {
        throw new CommandError(
          `${name} holds the three kinds of quotes, which wrangler's env file cannot carry.`,
        );
      }
      lines.push(`${name}=${quote}${value.replaceAll("$", "\\$")}${quote}`);
    }
    return `${lines.join("\n")}\n`;
  }
}
