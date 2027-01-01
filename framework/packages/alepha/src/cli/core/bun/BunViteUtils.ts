import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { $inject, AlephaError } from "alepha";
import type { PluginOption } from "vite";

import type { AppEntry } from "../providers/AppEntryProvider.ts";
import { ViteUtils } from "../services/ViteUtils.ts";
import { BunParser } from "./BunParser.ts";
import { BunRuntimePlugin } from "./BunRuntimePlugin.ts";

/**
 * {@link ViteUtils} on toolchain `bun`: the app is loaded by Bun itself, which
 * reads TypeScript, JSX and the `paths` of `tsconfig.json`, and Vite is never
 * imported.
 */
export class BunViteUtils extends ViteUtils {
  protected readonly parser = $inject(BunParser);
  protected readonly runtimePlugin = $inject(BunRuntimePlugin);
  protected appRoot?: string;

  public override async importVite(): Promise<typeof import("vite")> {
    throw new AlephaError(
      'This needs Vite, which toolchain "bun" does not load. Run it with ALEPHA_TOOLCHAIN=node.',
    );
  }

  public override async importViteReact(): Promise<any> {
    return undefined;
  }

  public override async resolveProjectVitePlugins(): Promise<PluginOption[]> {
    return [];
  }

  /**
   * ⚠️ One app per process: Bun caches a module for good, so a second load
   * answers the first container. No command of this toolchain loads twice.
   */
  protected override async loadApp(opts: { entry: AppEntry }): Promise<void> {
    const root = resolve(opts.entry.root ?? process.cwd());
    this.appRoot = root;

    await this.parser.load();
    this.annotateViews();

    const dir = resolve(root, "node_modules/.alepha");
    const preload = resolve(dir, "bun-preload.mjs");
    await mkdir(dir, { recursive: true });
    await writeFile(preload, this.runtimePlugin.source("/"));
    await import(pathToFileURL(preload).href);

    await import(pathToFileURL(resolve(root, opts.entry.server)).href);
  }

  /**
   * Write each MCP Apps view's source file on its tool, which is how `alepha
   * build` finds the views to build.
   */
  protected annotateViews(): void {
    const transform = this.mcpViewPlugin.annotate().transform as (
      this: unknown,
      code: string,
      id: string,
    ) => Promise<{ code: string } | null>;
    Bun.plugin({
      name: "alepha:mcp-view-annotate",
      setup: (build) => {
        build.onLoad(
          { filter: /^(?!.*[\\/]node_modules[\\/]).*\.[cm]?[jt]sx?$/ },
          async (args) => {
            if (this.isClientModule(args.path)) {
              return { contents: this.clientModuleStub, loader: "js" };
            }
            const code = await Bun.file(args.path).text();
            if (!code.includes("$tool")) {
              return undefined as never;
            }
            const annotated = await transform.call(
              this.parser.context,
              code,
              args.path,
            );
            return annotated
              ? { contents: annotated.code, loader: args.loader }
              : (undefined as never);
          },
        );
      },
    });
  }

  public override async importFromAppGraph<T = any>(
    specifier: string,
  ): Promise<T> {
    if (!this.appRoot) {
      throw new AlephaError(
        `Cannot import '${specifier}': the app has not been loaded yet.`,
      );
    }
    return await import(Bun.resolveSync(specifier, this.appRoot));
  }

  public override async close(): Promise<void> {}
}
