import { createHash } from "node:crypto";

import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";
import type * as vite from "vite";

import { ViteUtils } from "../services/ViteUtils.ts";
import { BuildClientTask } from "./BuildClientTask.ts";
import { BuildTask, type BuildTaskContext } from "./BuildTask.ts";

/**
 * Bundle the TypeScript entries of `$serviceWorker({ importScripts })` into
 * the public files the worker loads.
 *
 * An entry ending in `.ts` or `.mts` is a source file under the project root.
 * Each one becomes a single classic script, an IIFE with everything it
 * imports inlined and no code splitting, since the worker loads it with
 * `self.importScripts(...)`. It is written to `dist/public` as
 * `asset.<hash>.js`, the prefix `BuildHeadersTask` serves as immutable, so a
 * change of its code is a new URL.
 *
 * The map from entry to file lands on `ctx.serviceWorkerScripts` for
 * `BuildServerTask`, which bakes it into the server bundle (the live
 * `GET /sw.js`), and in the loaded app's store under
 * {@link BuildServiceWorkerScriptsTask.STATE_KEY} for the prerendered one.
 */
export class BuildServiceWorkerScriptsTask extends BuildTask {
  /**
   * Where the prerender's container reads the map: `ServiceWorkerPrimitive`
   * declares the same key (the CLI is not a dependency of the router).
   */
  public static readonly STATE_KEY = "alepha.react.offline.importScripts";

  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly viteUtils = $inject(ViteUtils);

  async run(ctx: BuildTaskContext): Promise<void> {
    if (ctx.flags?.prebuilt || !ctx.alepha) {
      return;
    }
    const entries = this.entriesOf(ctx);
    if (entries.length === 0) {
      return;
    }
    await ctx.run({
      name: `build service worker scripts (${entries.length})`,
      handler: async () => {
        const distDir = ctx.options.output?.dist ?? "dist";
        const publicDir = ctx.options.output?.public ?? "public";
        const outDir = this.fs.join(ctx.root, distDir, publicDir);
        await this.fs.mkdir(outDir, { recursive: true });

        const scripts: Record<string, string> = {};
        for (const entry of entries) {
          const code = await this.bundle(ctx.root, entry);
          const file = `${BuildClientTask.HASHED_PREFIXES.asset}${this.hash(code)}.js`;
          await this.fs.writeFile(this.fs.join(outDir, file), code);
          scripts[entry] = file;
        }

        ctx.serviceWorkerScripts = scripts;
        ctx.alepha.store.set(
          BuildServiceWorkerScriptsTask.STATE_KEY as never,
          scripts as never,
        );
      },
    });
  }

  /**
   * Whether an `importScripts` entry is a TypeScript source to bundle, rather
   * than a file of `public/` or a URL.
   */
  public static isSourceEntry(entry: string): boolean {
    return /\.m?ts$/.test(entry) && !/^https?:/.test(entry);
  }

  /**
   * The TypeScript entries every `$serviceWorker` declares, once each.
   */
  public entriesOf(ctx: BuildTaskContext): string[] {
    const entries = new Set<string>();
    for (const worker of ctx.alepha.primitives("serviceWorker") as any[]) {
      for (const entry of worker.options?.importScripts ?? []) {
        if (BuildServiceWorkerScriptsTask.isSourceEntry(entry)) {
          entries.add(entry);
        }
      }
    }
    return [...entries];
  }

  /**
   * One entry, bundled into a self-contained classic script.
   */
  public async bundle(root: string, entry: string): Promise<string> {
    if (entry.split(/[\\/]/).includes("..")) {
      throw new AlephaError(
        `$serviceWorker importScripts names '${entry}', outside the project root: a .ts or .mts entry is a source file under it (${root}).`,
      );
    }
    const path = this.fs.join(root, entry.replace(/^\/+/, ""));
    if (!(await this.fs.exists(path))) {
      throw new AlephaError(
        `$serviceWorker importScripts names '${entry}', which does not exist: a .ts or .mts entry is a source file under the project root (${root}).`,
      );
    }

    return await this.link(root, path);
  }

  /**
   * Link one script with everything it imports.
   */
  protected async link(root: string, path: string): Promise<string> {
    const { build } = await this.viteUtils.importVite();
    const logger = this.viteUtils.createBufferedLogger();
    let result: vite.Rollup.RollupOutput | vite.Rollup.RollupOutput[];
    try {
      result = (await build({
        root,
        configFile: false,
        mode: "production",
        logLevel: "silent",
        customLogger: logger,
        publicDir: false,
        define: { "process.env.NODE_ENV": '"production"' },
        plugins: [this.viteUtils.createTsconfigPathsPlugin()],
        build: {
          write: false,
          minify: true,
          copyPublicDir: false,
          modulePreload: false,
          emptyOutDir: false,
          rolldownOptions: {
            input: path,
            // `exports: "none"`: the worker reads nothing back from the
            // script, and an entry that also exports (a constant the app
            // shares) would otherwise need a global name to assign them to.
            output: { format: "iife", codeSplitting: false, exports: "none" },
          },
        },
      } as vite.InlineConfig)) as
        | vite.Rollup.RollupOutput
        | vite.Rollup.RollupOutput[];
    } catch (error) {
      logger.flush();
      throw error;
    }

    const chunks = (Array.isArray(result) ? result : [result])
      .flatMap((it) => it.output)
      .filter((it): it is vite.Rollup.OutputChunk => it.type === "chunk");
    return chunks.map((it) => it.code).join("\n");
  }

  /**
   * The content hash in the file name: eight hex characters, as stable as
   * the code.
   */
  protected hash(code: string): string {
    return createHash("sha256").update(code).digest("hex").slice(0, 8);
  }
}
