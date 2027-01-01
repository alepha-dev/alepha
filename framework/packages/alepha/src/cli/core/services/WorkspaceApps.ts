import { pathToFileURL } from "node:url";

import { $inject } from "alepha";
import { CommandError } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

import type { VerifyOptions } from "../atoms/verifyOptions.ts";
import type { Toolchain } from "../schemas/toolchainSchema.ts";
import { PackageManagerUtils } from "./PackageManagerUtils.ts";

/**
 * The part of an app's `alepha.config.ts` the workspace root needs.
 */
export interface WorkspaceAppConfig {
  e2e?: { dir?: string };
  verify?: VerifyOptions;
  build?: { output?: { dist?: string; public?: string } };
  toolchain?: Toolchain;
}

export interface WorkspaceApp {
  /**
   * Its folder, relative to the workspace root (`apps/web`).
   */
  name: string;
  root: string;
  config: WorkspaceAppConfig;
}

/**
 * What a repository holding several apps is made of, for the commands typed
 * at its root.
 */
export class WorkspaceApps {
  protected static readonly CONFIG = "alepha.config.ts";

  protected readonly fs = $inject(FileSystemProvider);
  protected readonly pm = $inject(PackageManagerUtils);

  /**
   * The workspaces of `root`, relative to it. None when `root` is an app
   * itself: one with a `src/` of its own, or with no `workspaces`.
   */
  public async workspaces(root: string): Promise<string[]> {
    if (await this.fs.exists(this.fs.join(root, "src"))) {
      return [];
    }
    return await this.pm.listWorkspaces(root);
  }

  /**
   * The workspaces that are Alepha apps: those with an `alepha.config.ts`.
   *
   * @param options.lenient takes the defaults for an app whose config does
   *   not load, for a command that only looks around.
   */
  public async apps(
    root: string,
    options: { lenient?: boolean } = {},
  ): Promise<WorkspaceApp[]> {
    const apps: WorkspaceApp[] = [];
    for (const name of await this.workspaces(root)) {
      const app = this.fs.join(root, name);
      if (await this.fs.exists(this.fs.join(app, WorkspaceApps.CONFIG))) {
        const config = await this.readConfig(app).catch((error) => {
          if (options.lenient) return {};
          throw new CommandError(
            `${name}/${WorkspaceApps.CONFIG} does not load: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        });
        apps.push({ name, root: app, config });
      }
    }
    return apps;
  }

  /**
   * The values `defineConfig` was given, without applying them to this
   * process: `env` and the plugins of an app are not the root's.
   */
  public async readConfig(app: string): Promise<WorkspaceAppConfig> {
    const path = this.fs.resolve(app, WorkspaceApps.CONFIG);
    const { default: config } = await import(pathToFileURL(path).href);
    return config?.[Symbol.for("alepha.cli.config")] ?? {};
  }
}
