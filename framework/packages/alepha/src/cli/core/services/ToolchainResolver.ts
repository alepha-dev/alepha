import { $inject, Alepha } from "alepha";
import { CommandError } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { type Toolchain, toolchainSchema } from "../schemas/toolchainSchema.ts";
import { PackageManagerUtils } from "./PackageManagerUtils.ts";
import { WorkspaceApps } from "./WorkspaceApps.ts";

/**
 * Which toolchain a folder's commands run: `node` (the default) or `bun`.
 *
 * 1. `ALEPHA_TOOLCHAIN`, for one command and the commands it starts.
 * 2. `toolchain` in the folder's `alepha.config.ts`.
 * 3. The one of its workspace root. `alepha verify` lints and tests there, once
 *    for every app, and type checks each app in its own folder: an app that
 *    sets another value than its root would be checked with half of each, so it
 *    is refused.
 *
 * It reads the config file rather than an atom, because it answers for folders
 * other than the one the command was typed in.
 */
export class ToolchainResolver {
  protected static readonly CONFIG = "alepha.config.ts";
  protected static readonly VARIABLE = "ALEPHA_TOOLCHAIN";
  protected static readonly DEFAULT: Toolchain = "node";

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly pm = $inject(PackageManagerUtils);
  protected readonly workspace = $inject(WorkspaceApps);
  protected readonly resolved = new Map<string, Promise<Toolchain>>();

  public async resolve(root = process.cwd()): Promise<Toolchain> {
    const override = this.override();
    if (override) {
      return override;
    }

    const folder = this.fs.resolve(root);
    let toolchain = this.resolved.get(folder);
    if (!toolchain) {
      toolchain = this.resolveFolder(folder);
      this.resolved.set(folder, toolchain);
    }
    return await toolchain;
  }

  protected override(): Toolchain | undefined {
    const name = ToolchainResolver.VARIABLE;
    const value = this.alepha.env[name] ?? process.env[name];
    if (!value) {
      return undefined;
    }
    const { success, data } = toolchainSchema.safeParse(value);
    if (!success) {
      throw new CommandError(
        `${name} is "${String(value)}": expected ${this.choices()}.`,
      );
    }
    return data;
  }

  protected async resolveFolder(folder: string): Promise<Toolchain> {
    const own = await this.configured(folder);
    const { workspaceRoot } = await this.pm.getWorkspaceContext(folder);
    if (!workspaceRoot) {
      return own ?? ToolchainResolver.DEFAULT;
    }

    const root = this.fs.resolve(workspaceRoot);
    const shared = await this.resolve(root);
    if (own && own !== shared) {
      const config = (it: string) => this.fs.join(it, ToolchainResolver.CONFIG);
      throw new CommandError(
        `${config(folder)} sets toolchain: "${own}", and its workspace root runs on "${shared}" (${config(root)}). A workspace has one toolchain: set it at the root only.`,
      );
    }
    return shared;
  }

  /**
   * The value a folder's own config sets.
   */
  protected async configured(folder: string): Promise<Toolchain | undefined> {
    const path = this.fs.join(folder, ToolchainResolver.CONFIG);
    if (!(await this.fs.exists(path))) {
      return undefined;
    }
    try {
      return (await this.workspace.readConfig(folder)).toolchain;
    } catch (error) {
      // An app never needed its root's config to load. It does only once that
      // config has something to say about the toolchain.
      // A comment does not count: the scaffolded file shows the option in one.
      const source = await this.fs.readTextFile(path);
      if (/^(?!\s*(?:\/\/|\*)).*\btoolchain\b/m.test(source)) {
        throw new CommandError(
          `${path} does not load, so its toolchain is unknown: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      this.log.debug(`${path} does not load, and names no toolchain`, error);
      return undefined;
    }
  }

  protected choices(): string {
    return toolchainSchema.options.map((it) => `"${it}"`).join(" or ");
  }
}
