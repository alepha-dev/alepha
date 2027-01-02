import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { basename, dirname, extname, join, resolve } from "node:path";

import { $inject, $store, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import { bunOptions } from "../atoms/bunOptions.ts";
import { viteOptions } from "../atoms/viteOptions.ts";
import { McpViewPlugin } from "../services/McpViewPlugin.ts";
import { ViteUtils } from "../services/ViteUtils.ts";
import { BunAssets } from "./BunAssets.ts";
import { BunParser } from "./BunParser.ts";
import { BunTailwind } from "./BunTailwind.ts";

/**
 * `Bun.build`, with what an Alepha app expects of its bundler: Tailwind, file
 * URLs, `*.client.*` modules kept off the server, page preload keys, workers
 * and MCP views.
 */
export class BunBundler {
  protected readonly log = $logger();
  protected readonly viteUtils = $inject(ViteUtils);
  protected readonly mcpViewPlugin = $inject(McpViewPlugin);
  protected readonly assets = $inject(BunAssets);
  protected readonly parser = $inject(BunParser);
  protected readonly tailwind = $inject(BunTailwind);
  protected readonly options = $store(bunOptions);
  protected readonly vite = $store(viteOptions);
  protected readonly warned = new Set<string>();

  /**
   * Bundle, and throw Bun's own report, source frames included, when it fails.
   */
  public async build(opts: BunBundleOptions): Promise<BunBundle> {
    // Bun's `bun` and `browser` targets read `module` by themselves.
    if (opts.target !== "node") {
      return await this.bundle(opts);
    }
    const required = new Set<string>();
    for (;;) {
      const copies: PackageCopies = {
        imported: new Set(),
        required: new Set(),
        commonjs: required,
      };
      const bundle = await this.bundle(opts, copies);
      const twice = [...copies.imported].filter((it) =>
        copies.required.has(it),
      );
      if (twice.length === 0) {
        return bundle;
      }
      this.log.debug(
        `Bundling again: ${twice.length} packages are both imported and required`,
        { packages: twice },
      );
      for (const it of twice) {
        required.add(it);
      }
      // Named after their content: the next pass would not overwrite them.
      if (opts.outDir) {
        await Promise.all(
          bundle.outputs.map((it) => rm(it.path, { force: true })),
        );
      }
    }
  }

  protected async bundle(
    opts: BunBundleOptions,
    copies?: PackageCopies,
  ): Promise<BunBundle> {
    await this.parser.load();
    this.warnIgnoredConfig(opts.root);

    const production = opts.mode === "production";
    const server = opts.side === "server";
    const emitted = new Map<string, Uint8Array>();
    const preloads = new Map<string, string>();
    const styles = new Set<string>();
    const base = opts.publicPath ?? "/";

    const config: Bun.BuildConfig = {
      entrypoints: opts.entrypoints,
      files: opts.files,
      root: opts.root,
      outdir: opts.outDir,
      format: opts.format ?? "esm",
      target: opts.target ?? "browser",
      conditions: opts.conditions,
      splitting: opts.splitting ?? true,
      // Chunk imports are absolute in the browser, and relative on a server.
      publicPath: server ? undefined : base,
      naming: opts.naming,
      external: opts.external,
      define: {
        "process.env.NODE_ENV": JSON.stringify(opts.mode),
        "import.meta.env": JSON.stringify(
          this.importMetaEnv(opts.mode, server),
        ),
        ...opts.define,
      },
      env: "disable",
      sourcemap: opts.sourcemap ?? "none",
      minify: production
        ? {
            whitespace: true,
            syntax: true,
            identifiers: true,
            // A service is named after its class in a log, a span and a key.
            keepNames: server,
          }
        : false,
      metafile: true,
      absPaths: ["metafile"],
      throw: false,
      plugins: [
        ...(this.options.plugins ?? []),
        this.urls(),
        this.stylesheets({
          ...opts,
          base,
          emitted,
          styles,
          minify: production,
        }),
        this.files({ ...opts, base, emitted }),
        this.sources({ ...opts, base, emitted, preloads }),
        server ? this.drizzlePostgres() : this.nodeBuiltins(),
        ...(copies ? [this.esModules(copies, opts.external ?? [])] : []),
      ],
    };
    if (!server && (opts.splitting ?? true)) {
      config.minChunkSize = BunBundler.MIN_CHUNK_SIZE;
    }

    let result: Bun.BuildOutput;
    try {
      result = await Bun.build(config);
    } catch (error) {
      throw new AlephaError(this.report([error]), { cause: error });
    }
    if (!result.success) {
      throw new AlephaError(this.report(result.logs));
    }
    for (const log of result.logs) {
      this.log.debug(log.message);
    }
    return {
      outputs: result.outputs,
      metafile: result.metafile as Bun.BuildMetafile,
      emitted,
      preloads,
      inputs: new Set([
        ...Object.keys(result.metafile?.inputs ?? {}),
        ...styles,
      ]),
    };
  }

  /**
   * Below this size a chunk is not worth its request.
   */
  protected static readonly MIN_CHUNK_SIZE = 16_384;

  /**
   * The folder served as it is, absolute, when there is one.
   */
  public publicDir(root: string): string | undefined {
    const { publicDir = "public" } = this.options;
    if (publicDir === false) {
      return undefined;
    }
    const path = resolve(root, publicDir);
    return existsSync(path) ? path : undefined;
  }

  /**
   * The packages a server bundle leaves to `node_modules`.
   */
  public externals(): string[] {
    return [...(this.options.external ?? [])];
  }

  /**
   * The `import.meta.env` of Vite, which the framework and apps read.
   */
  public importMetaEnv(mode: string, server: boolean): Record<string, unknown> {
    const env: Record<string, unknown> = {
      MODE: mode,
      PROD: mode === "production",
      DEV: mode !== "production",
      SSR: server,
      BASE_URL: "/",
    };
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith("VITE_")) {
        env[key] = value;
      }
    }
    return env;
  }

  /**
   * Say once what the app configured for Vite and this bundler does not read.
   */
  protected warnIgnoredConfig(root: string): void {
    if (this.warned.has(root)) {
      return;
    }
    this.warned.add(root);
    const file = ["ts", "mts", "js", "mjs"]
      .map((ext) => `vite.config.${ext}`)
      .find((it) => existsSync(join(root, it)));
    if (file) {
      this.log.warn(
        `${file} is not read on toolchain "bun": move its publicDir and plugins under \`bun\` in alepha.config.ts`,
      );
    }
    if (this.vite.plugins?.length) {
      this.log.warn(
        '`vite.plugins` is not read on toolchain "bun": use `bun.plugins`',
      );
    }
  }

  protected report(errors: unknown[]): string {
    return errors
      .flatMap((it) => (it instanceof AggregateError ? it.errors : [it]))
      .map((it) => Bun.inspect(it, { colors: false }))
      .join("\n\n");
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Plugins
  // ---------------------------------------------------------------------------------------------------------------

  /**
   * For the `node` target, Bun reads a package's `main` before its `module`,
   * and has no option for it. A package with both and no `exports` came in as
   * CommonJS, from which nothing unused is dropped.
   *
   * Only an `import` is sent to the ES module. A package something also
   * requires is left to Bun in the next pass (`copies.commonjs`), as its other
   * targets do: two copies would be two states.
   */
  protected esModules(
    copies: PackageCopies,
    external: string[],
  ): Bun.BunPlugin {
    return {
      name: "alepha:es-modules",
      setup: (build) => {
        const known = new Map<string, ReturnType<typeof this.esModuleOf>>();
        build.onResolve({ filter: /^[^./#\\][^:]*$/ }, async (args) => {
          if (
            args.pluginData === BunBundler.RESOLVING ||
            external.some(
              (it) => args.path === it || args.path.startsWith(`${it}/`),
            )
          ) {
            return undefined;
          }
          const key = `${args.resolveDir}\0${args.path}`;
          const found = known.has(key)
            ? known.get(key)
            : this.esModuleOf(args.path, args.resolveDir);
          known.set(key, found);
          if (!found || copies.commonjs.has(found.folder)) {
            return undefined;
          }
          if (args.kind.startsWith("require")) {
            copies.required.add(found.folder);
            return undefined;
          }
          copies.imported.add(found.folder);
          // Through Bun, which reads the package's `sideEffects`.
          const resolved = await build.resolve(found.path, {
            importer: args.importer,
            resolveDir: args.resolveDir,
            kind: args.kind,
            pluginData: BunBundler.RESOLVING,
          });
          return { path: found.path, sideEffects: resolved.sideEffects };
        });
      },
    };
  }

  /**
   * The `module` file of the package a bare name leads to, when Bun would take
   * its `main` instead: it has both, and no `exports`.
   */
  protected esModuleOf(
    name: string,
    from: string,
  ): { folder: string; path: string } | undefined {
    for (let dir = from; ; dir = dirname(dir)) {
      const folder = join(dir, "node_modules", name);
      const manifest = join(folder, "package.json");
      if (existsSync(manifest)) {
        const { main, module, exports } = JSON.parse(
          readFileSync(manifest, "utf8"),
        );
        if (!main || typeof module !== "string" || exports) {
          return undefined;
        }
        const path = [module, `${module}.js`, join(module, "index.js")]
          .map((it) => join(folder, it))
          .find((it) => statSync(it, { throwIfNoEntry: false })?.isFile());
        return path
          ? { folder: realpathSync(folder), path: realpathSync(path) }
          : undefined;
      }
      if (dir === dirname(dir)) {
        return undefined;
      }
    }
  }

  /**
   * A Node module is empty in the browser, as Vite has it. Bun ships a polyfill
   * of it otherwise: 58 KB compressed for `node:crypto` and `node:buffer`, which
   * an isomorphic module imports behind a check that is false there.
   *
   * A package of the same name (`buffer`, `events`) is that package.
   */
  protected nodeBuiltins(): Bun.BunPlugin {
    return {
      name: "alepha:node-builtins",
      setup: (build) => {
        build.onResolve({ filter: /^(node:)?[a-z_0-9/]+$/ }, (args) => {
          if (!isBuiltin(args.path)) {
            return undefined;
          }
          // The trailing slash names the package, never the Node module.
          const installed = args.path.startsWith("node:")
            ? undefined
            : this.parser.resolve(`${args.path}/`, dirname(args.importer));
          return installed
            ? { path: installed }
            : { path: args.path, namespace: "node-builtin" };
        });
        build.onLoad({ filter: /.*/, namespace: "node-builtin" }, () => ({
          // CommonJS, so a named import is `undefined` and not an error.
          contents: "module.exports = {};",
          loader: "js",
        }));
      },
    };
  }

  /**
   * An absolute `url(/x.woff2)` names a file of the public folder, or one this
   * bundler already emitted: never a file to look up on the disk.
   */
  protected urls(): Bun.BunPlugin {
    return {
      name: "alepha:urls",
      setup: (build) => {
        build.onResolve({ filter: /^\// }, (args) =>
          args.kind === "url-token"
            ? { path: args.path, external: true }
            : undefined,
        );
      },
    };
  }

  protected stylesheets(opts: {
    root: string;
    side: "client" | "server";
    base: string;
    emitted: Map<string, Uint8Array>;
    styles: Set<string>;
    minify: boolean;
    inlineAssets?: boolean;
    styleSources?: string[];
  }): Bun.BunPlugin {
    return {
      name: "alepha:stylesheets",
      setup: (build) => {
        build.onLoad({ filter: /\.css$/ }, async (args) => {
          // A CSS module is a list of names a component reads, on both sides.
          const named = args.path.endsWith(".module.css");
          if (opts.side === "server" && !named && !args.suffix) {
            return { contents: "", loader: "js" };
          }
          const source = await Bun.file(args.path).text();
          if (named) {
            return undefined;
          }
          const css = this.assets.rewriteUrls({
            css: await this.tailwind.compile({
              root: opts.root,
              path: args.path,
              css:
                source +
                this.mcpViewPlugin.sourceRule(
                  args.path,
                  this.isTailwindRoot(source) ? (opts.styleSources ?? []) : [],
                ),
              minify: opts.minify,
              onDependency: (path) => opts.styles.add(path),
            }),
            path: args.path,
            base: opts.base,
            emitted: opts.emitted,
            inline: opts.inlineAssets,
          });
          if (args.suffix === "?inline" || args.suffix === "?raw") {
            return {
              contents: `export default ${JSON.stringify(css)};`,
              loader: "js",
            };
          }
          return { contents: css, loader: "css" };
        });
      },
    };
  }

  /**
   * Whether `@source` lines mean something at the end of a stylesheet.
   */
  protected isTailwindRoot(css: string): boolean {
    return /@import\s|@tailwind\b/.test(css);
  }

  /**
   * `import logo from "./logo.png"` is a URL, and `?raw` the file's text.
   */
  protected files(opts: {
    base: string;
    emitted: Map<string, Uint8Array>;
    inlineAssets?: boolean;
  }): Bun.BunPlugin {
    const text = (contents: string) => ({
      contents: `export default ${JSON.stringify(contents)};`,
      loader: "js" as const,
    });
    return {
      name: "alepha:files",
      setup: (build) => {
        // Bun's bundler finds no file under these names. Its runtime does.
        build.onResolve(
          { filter: /^\.\.?\/.*\?(raw|inline|url)$/ },
          ({ path, importer }) => {
            const at = path.lastIndexOf("?");
            return {
              path: resolve(dirname(importer), path.slice(0, at)),
              // Missing from `bun-types`.
              suffix: path.slice(at),
            } as Bun.OnResolveResult;
          },
        );
        build.onLoad({ filter: /\.[a-z0-9]+$/i }, async (args) => {
          if (args.suffix === "?raw") {
            return text(await Bun.file(args.path).text());
          }
          if (args.suffix !== "?url" && !BunAssets.FILTER.test(args.path)) {
            return undefined;
          }
          if (args.with?.type === "text") {
            return undefined;
          }
          if (opts.inlineAssets || args.suffix === "?inline") {
            return text(BunAssets.inline(args.path));
          }
          return text(
            `${opts.base}${this.assets.add(args.path, opts.emitted)}`,
          );
        });
      },
    };
  }

  /**
   * Every transform of a script, in one callback: Bun gives a file to the first
   * that answers, and a page may hold a preload key and a worker at once.
   */
  protected sources(
    opts: BunBundleOptions & {
      base: string;
      emitted: Map<string, Uint8Array>;
      preloads: Map<string, string>;
    },
  ): Bun.BunPlugin {
    const views = opts.mcpViews?.size
      ? (this.mcpViewPlugin.embed(opts.mcpViews).transform as (
          this: unknown,
          code: string,
          id: string,
        ) => Promise<{ code: string } | null>)
      : undefined;

    return {
      name: "alepha:sources",
      setup: (build) => {
        if (opts.side === "server") {
          build.onLoad({ filter: /\.client\.[cm]?[jt]sx?$/ }, (args) =>
            this.viteUtils.isClientModule(args.path)
              ? { contents: this.viteUtils.clientModuleStub, loader: "js" }
              : undefined,
          );
        }
        // Not a dependency: nothing in one is the app's page, view or worker.
        build.onLoad(
          { filter: /^(?!.*[\\/]node_modules[\\/]).*\.[cm]?[jt]sx?$/ },
          async (args) => {
            if (opts.files?.[args.path] !== undefined) {
              return undefined;
            }
            const source = await Bun.file(args.path).text();
            let code = source;
            const pages = await this.viteUtils.injectPreloadKeys(
              this.parser.context,
              code,
              args.path,
              opts.root,
              opts.preloads,
              opts.mode === "production",
            );
            code = pages?.code ?? code;
            if (views) {
              const embedded = await views.call(
                this.parser.context,
                code,
                args.path,
              );
              code = embedded?.code ?? code;
            }
            if (opts.side === "client") {
              code = await this.bundleUrls(code, args.path, opts);
            }
            return code === source
              ? undefined
              : { contents: code, loader: args.loader };
          },
        );
      },
    };
  }

  /**
   * `drizzle-orm` says it has no side effects, and registers its Postgres
   * transport by one: see `BuildServerTask.drizzlePostgresSideEffectsPlugin`.
   */
  protected drizzlePostgres(): Bun.BunPlugin {
    return {
      name: "alepha:drizzle-postgres-side-effects",
      setup: (build) => {
        build.onResolve(
          { filter: /(^drizzle-orm|^\.\.?)\/.*client/ },
          async (args) => {
            if (
              args.pluginData === BunBundler.RESOLVING ||
              !/drizzle-orm/.test(`${args.path} ${args.importer}`)
            ) {
              return undefined;
            }
            const resolved = await build.resolve(args.path, {
              importer: args.importer,
              resolveDir: args.resolveDir,
              kind: args.kind,
              pluginData: BunBundler.RESOLVING,
            });
            return /[\\/]postgres[\\/]client[\\/]dist[\\/](?:index|node|cf|deno)\.js$/.test(
              resolved.path ?? "",
            )
              ? { path: resolved.path, sideEffects: true }
              : undefined;
          },
        );
      },
    };
  }

  /**
   * Marks a resolution this class asked for, so its own callback skips it.
   */
  protected static readonly RESOLVING = "alepha:resolving";

  /**
   * `new URL("./x", import.meta.url)`, in the browser: a worker's script is
   * bundled on its own, anything else is a file to emit.
   */
  protected async bundleUrls(
    code: string,
    path: string,
    opts: BunBundleOptions & {
      base: string;
      emitted: Map<string, Uint8Array>;
    },
  ): Promise<string> {
    if (!code.includes("import.meta.url") || !code.includes("new URL(")) {
      return code;
    }
    const lang = extname(path).slice(1).replace(/^[cm]/, "");
    let ast: any;
    try {
      ast = this.parser.parse(code, {
        lang,
        astType: lang.startsWith("ts") ? "ts" : "js",
      });
    } catch {
      // Bun reports it a moment later, with its source frame.
      return code;
    }

    const sites: Array<{ start: number; end: number; source: string }> = [];
    this.walk(ast, (node) => {
      const [source, from] = node.arguments ?? [];
      if (
        node.type === "NewExpression" &&
        node.callee?.name === "URL" &&
        typeof source?.value === "string" &&
        /^\.{1,2}\//.test(source.value) &&
        from?.type === "MemberExpression" &&
        from.object?.type === "MetaProperty" &&
        from.property?.name === "url"
      ) {
        sites.push({
          start: source.start,
          end: source.end,
          source: source.value,
        });
      }
    });

    let out = code;
    for (const site of sites.toReversed()) {
      const file = resolve(dirname(path), site.source);
      if (!existsSync(file)) {
        continue;
      }
      const name = /\.[cm]?[jt]sx?$/.test(file)
        ? await this.bundleWorker(file, opts)
        : this.assets.add(file, opts.emitted);
      out = `${out.slice(0, site.start)}${JSON.stringify(`${opts.base}${name}`)}${out.slice(site.end)}`;
    }
    return out;
  }

  /**
   * One script with everything it imports: it loads as a classic worker and as
   * a module one.
   *
   * ⚠️ In a process of its own: a `Bun.build` started from another one's plugin
   * never ends. So a worker gets none of the plugins above.
   */
  protected async bundleWorker(
    file: string,
    opts: BunBundleOptions & { emitted: Map<string, Uint8Array> },
  ): Promise<string> {
    const define = {
      "process.env.NODE_ENV": JSON.stringify(opts.mode),
      "import.meta.env": JSON.stringify(this.importMetaEnv(opts.mode, false)),
      ...opts.define,
    };
    const child = Bun.spawn(
      [
        process.execPath,
        "build",
        file,
        "--target=browser",
        "--format=iife",
        "--env=disable",
        ...(opts.mode === "production" ? ["--minify"] : []),
        ...Object.entries(define).map(
          ([key, value]) => `--define=${key}=${value}`,
        ),
      ],
      {
        cwd: opts.root,
        // Its flags would come ahead of `build`, which is then a script's name.
        env: { ...process.env, BUN_OPTIONS: undefined },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, errors, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exit !== 0) {
      throw new AlephaError(`The worker ${file} does not bundle:\n${errors}`);
    }
    const name = BunAssets.nameOf(code, ".js");
    opts.emitted.set(name, new TextEncoder().encode(code));
    return name;
  }

  /**
   * A self-contained classic script, as a service worker imports it.
   */
  public async script(opts: {
    root: string;
    entry: string;
    mode: "production" | "development";
  }): Promise<string> {
    const bundle = await this.build({
      root: opts.root,
      side: "client",
      mode: opts.mode,
      entrypoints: [opts.entry],
      format: "iife",
      splitting: false,
    });
    const chunk = bundle.outputs.find((it) => it.kind === "entry-point");
    if (!chunk) {
      throw new AlephaError(`${basename(opts.entry)} was bundled to nothing`);
    }
    return await chunk.text();
  }

  protected walk(node: any, visit: (node: any) => void): void {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        this.walk(child, visit);
      }
      return;
    }
    if (typeof node.type === "string") {
      visit(node);
    }
    for (const key in node) {
      if (key !== "type" && key !== "start" && key !== "end") {
        this.walk(node[key], visit);
      }
    }
  }
}

export interface BunBundleOptions {
  root: string;
  side: "client" | "server";
  mode: "production" | "development";
  entrypoints: string[];
  /**
   * Modules that exist in memory only, by path.
   */
  files?: Record<string, string>;
  /**
   * Written there, or kept in memory.
   */
  outDir?: string;
  format?: "esm" | "iife";
  target?: "browser" | "node" | "bun";
  conditions?: string[];
  splitting?: boolean;
  naming?: { entry: string; chunk: string; asset: string };
  publicPath?: string;
  external?: string[];
  define?: Record<string, string>;
  sourcemap?: "none" | "linked";
  /**
   * The built MCP Apps views to embed, by source file.
   */
  mcpViews?: Map<string, string>;
  /**
   * Write a file's content in place of its URL.
   */
  inlineAssets?: boolean;
  /**
   * More files for Tailwind to scan.
   */
  styleSources?: string[];
}

/**
 * The packages with a CommonJS and an ES module copy, by folder.
 */
export interface PackageCopies {
  imported: Set<string>;
  required: Set<string>;
  /**
   * Left to Bun, which takes their CommonJS copy.
   */
  commonjs: Set<string>;
}

export interface BunBundle {
  outputs: Bun.BuildArtifact[];
  metafile: Bun.BuildMetafile;
  /**
   * The files the bundle points at, by name: the caller writes them.
   */
  emitted: Map<string, Uint8Array>;
  /**
   * Preload key to source path, for each lazily loaded page.
   */
  preloads: Map<string, string>;
  /**
   * Every file the bundle was made from.
   */
  inputs: Set<string>;
}
