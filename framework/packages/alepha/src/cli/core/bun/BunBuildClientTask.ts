import { realpathSync } from "node:fs";
import { basename, relative, resolve } from "node:path";

import { $inject } from "alepha";

import { BuildClientTask } from "../tasks/BuildClientTask.ts";
import type { BuildTaskContext } from "../tasks/BuildTask.ts";
import { type BunBundle, BunBundler } from "./BunBundler.ts";

/**
 * The client build on `Bun.build`.
 *
 * It writes the manifests Vite writes, in Vite's shape: the server build turns
 * them into the preload table and the integrity hashes, and reads the same
 * thing from either bundler.
 */
export class BunBuildClientTask extends BuildClientTask {
  protected readonly bundler = $inject(BunBundler);

  public override async run(ctx: BuildTaskContext): Promise<void> {
    if (ctx.flags?.prebuilt || !ctx.hasClient) {
      return;
    }
    const distDir = ctx.options.output?.dist ?? "dist";
    const publicDir = ctx.options.output?.public ?? "public";

    await ctx.run({
      name: "build client",
      handler: async () => {
        // The real path: it is what the bundler names every module by.
        const root = realpathSync(ctx.root);
        const outDir = resolve(root, distDir, publicDir);
        const { style } = ctx.entry;
        const browser = ctx.entry.browser ?? ctx.entry.server;

        await this.fs.rm(outDir, { recursive: true, force: true });
        await this.fs.mkdir(outDir, { recursive: true });
        this.publicDir = this.bundler.publicDir(root);
        if (this.publicDir) {
          await this.fs.cp(this.publicDir, outDir);
        }

        const { entry, chunk, asset } = BuildClientTask.HASHED_PREFIXES;
        const bundle = await this.bundler.build({
          root,
          side: "client",
          mode: "production",
          entrypoints: [browser, ...(style ? [style] : [])].map((it) =>
            resolve(root, it),
          ),
          outDir,
          naming: {
            entry: `${entry}[hash].[ext]`,
            chunk: `${chunk}[hash].[ext]`,
            asset: `${asset}[hash].[ext]`,
          },
          define: {
            ...(ctx.meta ? this.metaResolver.define(ctx.meta) : {}),
            ...ctx.define,
          },
        });

        await Promise.all(
          [...bundle.emitted].map(([name, bytes]) =>
            this.fs.writeFile(resolve(outDir, name), Buffer.from(bytes)),
          ),
        );
        if (ctx.options.sbom) {
          this.sbom.record(bundle.inputs);
        }
        await this.writeManifests({ root, outDir, browser, style, bundle });
      },
    });
  }

  protected async writeManifests(opts: {
    root: string;
    outDir: string;
    browser: string;
    style?: string;
    bundle: BunBundle;
  }): Promise<void> {
    const { root, outDir, bundle } = opts;
    const entry = resolve(root, opts.browser);
    const style = opts.style && resolve(root, opts.style);
    const rel = (path: string) => relative(root, path).replaceAll("\\", "/");
    const outputs = Object.entries(bundle.metafile.outputs).map(
      ([path, output]) => ({ file: basename(path), output }),
    );
    const scripts = outputs.filter((it) => it.file.endsWith(".js"));

    // The page is the entry, as in a Vite build, so a chunk importing the entry
    // script back preloads nothing twice.
    const keys = new Map(
      scripts.map(({ file, output }) => [
        file,
        output.entryPoint === entry
          ? "index.html"
          : output.entryPoint
            ? rel(output.entryPoint)
            : `_${file}`,
      ]),
    );

    // The entry's own stylesheet holds the CSS of every lazy chunk too, which
    // `Bun.build` also writes one by one: nothing links those.
    const css: string[] = [];
    const main = scripts.find((it) => it.output.entryPoint === entry);
    for (const { file, output } of outputs) {
      if (!file.endsWith(".css")) {
        continue;
      }
      if (
        (style && output.entryPoint === style) ||
        (main?.output.cssBundle && basename(main.output.cssBundle) === file)
      ) {
        css.push(file);
      } else {
        await this.fs.rm(resolve(outDir, file), { force: true });
      }
    }

    const manifest: Record<string, unknown> = {};
    const modules: Record<string, string[]> = {};
    for (const { file, output } of scripts) {
      const key = keys.get(file)!;
      const isEntry = key === "index.html";
      const link = (kind: string) =>
        output.imports
          .filter((it) => it.kind === kind)
          .flatMap((it) => keys.get(basename(it.path)) ?? []);
      manifest[key] = {
        file,
        ...(isEntry ? { isEntry, css } : {}),
        ...(output.entryPoint && !isEntry ? { isDynamicEntry: true } : {}),
        imports: link("import-statement"),
        dynamicImports: link("dynamic-import"),
      };
      for (const input of Object.keys(output.inputs)) {
        (modules[rel(input)] ??= []).push(`/${file}`);
      }
    }

    const viteDir = resolve(outDir, ".vite");
    const json = (name: string, value: unknown) =>
      this.fs.writeFile(resolve(viteDir, name), JSON.stringify(value, null, 2));
    await this.fs.mkdir(viteDir, { recursive: true });
    await json("manifest.json", manifest);
    await json("ssr-manifest.json", modules);
    await json("preload-manifest.json", Object.fromEntries(bundle.preloads));

    await this.fs.writeFile(
      resolve(outDir, "index.html"),
      [
        "<!DOCTYPE html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="UTF-8" />',
        "<title>App</title>",
        '<meta name="viewport" content="width=device-width, initial-scale=1"/>',
        ...css.map((it) => `<link rel="stylesheet" href="/${it}" />`),
        `<script type="module" src="/${main?.file}"></script>`,
        "</head>",
        '<body><div id="root"></div></body>',
        "</html>",
      ].join("\n"),
    );
  }
}
