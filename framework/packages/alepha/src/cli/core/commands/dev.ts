import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { $inject, $store, type Alepha, z } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { devOptions } from "../atoms/devOptions.ts";
import { AppEntryProvider } from "../providers/AppEntryProvider.ts";
import {
  type OnAlephaLoadedHook,
  ViteDevServerProvider,
} from "../providers/ViteDevServerProvider.ts";
import { PackageManagerUtils } from "../services/PackageManagerUtils.ts";
import { ProjectScaffolder } from "../services/ProjectScaffolder.ts";

export class DevCommand {
  /**
   * The first app's port in a workspace, without `--port`.
   */
  public static readonly BASE_PORT = 5173;

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly pm = $inject(PackageManagerUtils);
  protected readonly scaffolder = $inject(ProjectScaffolder);
  protected readonly viteDevServer = $inject(ViteDevServerProvider);
  protected readonly boot = $inject(AppEntryProvider);
  protected readonly options = $store(devOptions);

  /**
   * Will run the project in watch mode.
   *
   * When run from a workspace root (with apps/ directory), spawns all apps in parallel.
   * When run from an app directory, starts a single Vite dev server.
   */
  public readonly dev = $command({
    name: "dev",
    mode: true,
    description: "Run the project in development mode",
    flags: z.object({
      only: z
        .string()
        .describe(
          "Run only specific apps (comma-separated: --only api,companion)",
        )
        .optional(),
      port: z
        .integer()
        .min(0)
        .max(65535)
        .describe(
          "Port to serve on, ahead of SERVER_PORT and dev.port (0 picks a free one). In a workspace, the first app's port: the others follow in order",
        )
        .optional(),
      retry: z
        .boolean()
        .describe(
          "Keep a server whose first boot failed alive, waiting for the edit that fixes it (the default in a terminal; without one a failed boot exits 1)",
        )
        .optional(),
    }),
    handler: async ({ root, flags, mode }) => {
      const apps = await this.discoverApps(root);

      if (apps.length > 0) {
        await this.runMultiple(root, apps, flags, mode);
      } else {
        this.applyPort(flags.port);
        await this.runBun(root);
      }
    },
  });

  /** Bun-only prototype: no hot reload, an edit is picked up by the next request. */
  protected async runBun(root: string): Promise<void> {
    const proc = spawn(
      "bun",
      [
        fileURLToPath(new URL("../../bun/dev.ts", import.meta.url)),
        root,
        process.env.SERVER_PORT ?? String(this.options.port ?? 5173),
      ],
      { cwd: root, stdio: "inherit" },
    );
    const stop = () => proc.kill();
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    await new Promise((done) => proc.on("exit", done));
  }

  /**
   * `--port` beats `SERVER_PORT`, which beats `dev.port`: written over the
   * variable, the one the dev server and the app both read, so `--port 0`
   * picks a free port exactly as `SERVER_PORT=0` does.
   */
  protected applyPort(port: number | undefined): void {
    if (port !== undefined) {
      process.env.SERVER_PORT = String(port);
    }
  }

  /**
   * Discover apps in the workspace root.
   *
   * Looks for directories under apps/ that contain a package.json.
   * Supports scoped directories (e.g., apps/@acme/api).
   * Returns empty array if not in a workspace root.
   */
  protected async discoverApps(
    root: string,
  ): Promise<Array<{ name: string; path: string }>> {
    const appsDir = join(root, "apps");

    if (!(await this.fs.exists(appsDir))) {
      return [];
    }

    const entries = await readdir(appsDir);
    const apps: Array<{ name: string; path: string }> = [];

    for (const entry of entries) {
      const appPath = join(appsDir, entry);
      const pkgPath = join(appPath, "package.json");

      if (await this.fs.exists(pkgPath)) {
        apps.push({ name: entry, path: appPath });
        continue;
      }

      // Check scoped directories (e.g., apps/@acme/api)
      const entryStat = await stat(appPath).catch(() => null);
      if (entryStat?.isDirectory()) {
        const scopedEntries = await readdir(appPath);
        for (const scopedEntry of scopedEntries) {
          const scopedPath = join(appPath, scopedEntry);
          const scopedPkgPath = join(scopedPath, "package.json");

          if (await this.fs.exists(scopedPkgPath)) {
            apps.push({ name: scopedEntry, path: scopedPath });
          }
        }
      }
    }

    return apps;
  }

  /**
   * Run a single app (existing behavior).
   */
  protected async runSingle(
    root: string,
    opts: { exitOnStartupError?: boolean } = {},
  ): Promise<void> {
    await this.scaffolder.ensureConfig(root, {
      tsconfigJson: true,
    });

    const entry = await this.boot.getAppEntry(root);
    this.log.debug("Entry file found", { entry });

    const options = this.options;

    this.viteDevServer.onAlephaLoaded(this.injectInspector);

    await this.viteDevServer.init({
      root,
      entry,
      noViteReactPlugin: options.noViteReactPlugin ?? false,
      port: options.port,
      exitOnStartupError: opts.exitOnStartupError,
    });

    await this.viteDevServer.start();
  }

  /**
   * Put `alepha/inspector` into the app this dev server runs, on every load.
   *
   * No app imports the inspector: `alepha dev` is how it gets in, which is
   * what makes every app on the machine visible to a tool without a line of
   * configuration. Loaded through Vite's SSR loader rather than imported here,
   * so the module comes from the app's own graph, the same `alepha` instance
   * the app runs on, and the CLI never pulls the inspector's dependencies.
   *
   * A failure is a warning, not a failed boot: the app still runs without it.
   * The module applies its own guard, so a production or test `NODE_ENV`
   * still leaves it out.
   */
  protected readonly injectInspector: OnAlephaLoadedHook = async (
    app: Alepha,
    server,
  ) => {
    try {
      const mod = await server.ssrLoadModule("alepha/inspector");
      app.with(mod.AlephaInspector);
    } catch (error) {
      this.log.warn(
        "Could not load alepha/inspector, alepha mcp cannot see this app",
        {
          error,
        },
      );
    }
  };

  /**
   * Assign each app its port and apply the `--only` filter. `basePort` is
   * `--port` when given: the first app's port, the others following.
   *
   * Ports come from the app's position in the FULL list, before filtering:
   * an app has to keep the same port whether or not its siblings are running,
   * because OAuth redirect URIs and client configs are pinned to it. Numbering
   * the filtered list instead meant `--only api` moved `api` to 5173.
   */
  protected selectApps(
    apps: Array<{ name: string; path: string }>,
    only?: string,
    basePort = DevCommand.BASE_PORT,
  ): Array<{ name: string; path: string; port: number }> {
    // `--port 0`: every app picks a free port of its own.
    const withPorts = apps.map((app, i) => ({
      ...app,
      port: basePort === 0 ? 0 : basePort + i,
    }));

    if (!only) {
      return withPorts;
    }

    const filter = new Set(only.split(",").map((s) => s.trim().toLowerCase()));
    return withPorts.filter((app) => filter.has(app.name.toLowerCase()));
  }

  /**
   * Run multiple apps in parallel with colored prefixed output.
   */
  protected async runMultiple(
    root: string,
    apps: Array<{ name: string; path: string }>,
    flags: Record<string, unknown>,
    mode?: string,
  ): Promise<void> {
    const selected = this.selectApps(
      apps,
      flags.only as string | undefined,
      (flags.port as number | undefined) ?? DevCommand.BASE_PORT,
    );

    if (selected.length === 0) {
      this.log.warn("No apps found to run");
      return;
    }

    this.log.debug(
      `Starting ${selected.length} apps: ${selected.map((a) => a.name).join(", ")}`,
    );

    const packageManager = await this.pm.getPackageManager(root);
    const processes = selected.map((app) =>
      this.spawnApp(app, app.port, packageManager, mode, !!flags.retry),
    );

    // Handle graceful shutdown
    const cleanup = () => {
      for (const proc of processes) {
        proc.kill("SIGTERM");
      }
    };

    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);

    // Wait for all processes (they run until killed)
    await Promise.allSettled(
      processes.map(
        (proc) =>
          new Promise<void>((resolve) => {
            proc.on("exit", () => resolve());
          }),
      ),
    );
  }

  /**
   * The argv of a child `alepha dev`.
   *
   * `yarn` was hardcoded once, so npm/pnpm/bun workspaces failed outright.
   * npm needs `run` before the script name, and a `--` before the script's
   * own arguments: it reads anything flag-shaped after the script name as one
   * of its own configs, so `--mode` would never reach the child. The others
   * take the binary and its arguments as they are.
   */
  protected spawnArgs(
    packageManager: "yarn" | "pnpm" | "npm" | "bun",
    mode?: string,
    retry = false,
  ): string[] {
    const args = [
      "dev",
      ...(mode ? ["--mode", mode] : []),
      ...(retry ? ["--retry"] : []),
    ];

    return packageManager === "npm"
      ? ["run", "alepha", "--", ...args]
      : ["alepha", ...args];
  }

  /**
   * Spawn a single app process with inherited stdio.
   *
   * Each child process gets APP_NAME set, so the Alepha logger
   * handles prefixing automatically.
   *
   * `mode` is forwarded rather than left to the inherited environment: the
   * children do inherit whatever the workspace `.env.<mode>` exported, but
   * each app's own `.env.<mode>` is read by the child and only when the child
   * is told which mode it is running in.
   */
  protected spawnApp(
    app: { name: string; path: string },
    port: number,
    packageManager: "yarn" | "pnpm" | "npm" | "bun" = "yarn",
    mode?: string,
    retry = false,
  ): ReturnType<typeof spawn> {
    const proc = spawn(
      packageManager,
      this.spawnArgs(packageManager, mode, retry),
      {
        cwd: app.path,
        // Windows package managers are `.cmd` shims, which `spawn` cannot
        // execute without a shell.
        shell: process.platform === "win32",
        stdio: "inherit",
        env: {
          ...process.env,
          APP_NAME: app.name.toUpperCase(),
          SERVER_PORT: String(port),
          // The children write through this process's stdout, which they see
          // as a pipe: colour is forced only when that stdout is a terminal,
          // so `alepha dev > dev.log` stays plain text.
          ...(process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}),
        },
      },
    );

    proc.on("exit", (code) => {
      if (code !== 0 && code !== null) {
        this.log.error(`${app.name} exited with code ${code}`);
      }
    });

    return proc;
  }
}
