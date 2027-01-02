import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";

import { $inject, AlephaError } from "alepha";

import {
  type BuildServerOptions,
  BuildServerTask,
  type ServerSliceBuild,
} from "../tasks/BuildServerTask.ts";
import { type BunBundle, BunBundler } from "./BunBundler.ts";
import { BunParser } from "./BunParser.ts";

/**
 * The server slices on `Bun.build`, one link per runtime.
 */
export class BunBuildServerTask extends BuildServerTask {
  protected readonly bundler = $inject(BunBundler);
  protected readonly parser = $inject(BunParser);

  protected override async resolveBase(): Promise<string> {
    return "/";
  }

  protected override importParseAst(): (code: string) => any {
    return this.parser.parse;
  }

  protected override async buildServer(
    opts: BuildServerOptions,
  ): Promise<ServerSliceBuild> {
    const { runtime } = opts;
    const workerd = runtime === "workerd";
    if (process.env.ALEPHA_LAZY_CHUNKS === "true") {
      this.log.warn('ALEPHA_LAZY_CHUNKS is ignored on toolchain "bun"');
    }

    this.hosts = workerd ? this.hostCollection.collect(opts.alepha) : [];
    const root = realpathSync(opts.root);
    const entry = await this.resolveEntry(opts);
    const entryPath = resolve(root, entry);
    const outDir = resolve(root, opts.distDir, this.slices.serverDir(runtime));
    const externals = this.bundler.externals();

    await this.fs.rm(outDir, { recursive: true, force: true });
    const bundle = await this.bundler.build({
      root,
      side: "server",
      mode: "production",
      entrypoints: [entryPath],
      outDir,
      target: runtime === "bun" ? "bun" : "node",
      conditions: workerd
        ? ["workerd", "worker", "module"]
        : runtime === "bun"
          ? ["bun", "module"]
          : ["module"],
      // Named after their content alone: a slice has its own folder.
      naming: {
        entry: "[hash].[ext]",
        chunk: "[hash].[ext]",
        asset: "asset.[hash].[ext]",
      },
      external: ["bun", "bun:*", "cloudflare:*", ...externals],
      sourcemap: "linked",
      define: this.defines(opts),
      mcpViews: opts.mcpViews,
    });
    if (opts.sbom) {
      this.sbom.record(bundle.inputs);
    }

    const entryFile = this.entryOf(bundle, entryPath);
    for (const output of bundle.outputs) {
      if (!output.path.endsWith(".js")) {
        continue;
      }
      const code = await output.text();
      const file = basename(output.path);
      if (workerd) {
        const rewritten = this.stubWorkerdImportMetaUrl(
          this.neutralizeWorkerdCreateRequire(code),
          file,
        );
        if (rewritten !== code) {
          await this.fs.writeFile(output.path, rewritten);
        }
      }
      if (file === entryFile) {
        this.assertEntryChunkNotEmpty(entryFile, code);
      }
    }

    return await this.finishSlice(opts, {
      entry,
      entryFile,
      externals,
      base: "/",
    });
  }

  protected entryOf(bundle: BunBundle, entryPath: string): string {
    const found = Object.entries(bundle.metafile.outputs).find(
      ([path, output]) =>
        path.endsWith(".js") && output.entryPoint === entryPath,
    );
    if (!found) {
      throw new AlephaError(
        `Could not find the entry file "${entryPath}" in the build output. Please check your entry file and try again.`,
      );
    }
    return basename(found[0]);
  }
}
