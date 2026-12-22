/**
 * Prototype: an Alepha app built with Bun.build alone (no Vite, no Rolldown).
 * usage: bun bunbuild.ts <appDir> <outDir> [--runtime bun|workerd]
 */
import { mkdir, rm, cp, exists } from "node:fs/promises";
import { join, resolve, relative, dirname } from "node:path";

import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import type { BunPlugin } from "bun";

const app = resolve(process.argv[2]!);
const out = resolve(process.argv[3]!);
const i = process.argv.indexOf("--runtime");
const runtime = i > 0 ? process.argv[i + 1]! : "bun";
const t0 = performance.now();
const times: Record<string, number> = {};
const lap = async <T>(n: string, f: () => Promise<T>) => {
  const s = performance.now();
  const r = await f();
  times[n] = Math.round(performance.now() - s);
  return r;
};

/** Tailwind v4 through its official node + oxide packages. */
const tailwind: BunPlugin = {
  name: "alepha-tailwind",
  setup(b) {
    b.onLoad({ filter: /\.css$/ }, async ({ path }) => {
      const css = await Bun.file(path).text();
      if (
        !/@import\s+["']tailwindcss|@tailwind|@apply|@theme|@source|@utility|@custom-variant|@plugin/.test(
          css,
        )
      )
        return undefined;
      const c = await compile(css, {
        base: dirname(path),
        from: path,
        onDependency() {},
        shouldRewriteUrls: true,
      } as any);
      const sources = [
        ...(c.root === "none"
          ? []
          : c.root === null
            ? [{ base: app, pattern: "**/*", negated: false }]
            : [{ ...c.root, negated: false }]),
        ...c.sources,
      ];
      const candidates = new Scanner({ sources }).scan();
      let code = optimize(c.build(candidates), { minify: true }).code;
      // Bun's CSS bundler inlines small url() files as base64: emit them as files instead.
      for (const [whole, ref] of [
        ...code.matchAll(
          /url\(["']?(\.{1,2}\/[^"')?#]+\.(?:woff2?|ttf|otf|png|jpe?g|webp|avif|svg))["']?\)/g,
        ),
      ]) {
        const src = Bun.file(resolve(dirname(path), ref!));
        const bytes = await src.bytes();
        const name = `/asset.${Bun.hash(bytes).toString(36)}.${ref!.split(".").pop()}`;
        await Bun.write(join(out, "public", name), bytes);
        code = code.replaceAll(whole!, `url(${name})`);
      }
      return { contents: code, loader: "css" };
    });
  },
};
/** `*.client.*` modules are empty on the server. */
const clientStub: BunPlugin = {
  name: "alepha-client-modules",
  setup(b) {
    b.onLoad({ filter: /\.client\.[cm]?[jt]sx?$/ }, () => ({
      contents: "export default function ClientModule() { return null; }",
      loader: "js",
    }));
  },
};
/** CSS is the client's: a server import of one is nothing. */
const cssStub: BunPlugin = {
  name: "alepha-css-stub",
  setup(b) {
    b.onLoad({ filter: /\.css$/ }, () => ({
      contents: "export default {}",
      loader: "js",
    }));
  },
};
const fail = (r: Awaited<ReturnType<typeof Bun.build>>) => {
  if (!r.success) {
    for (const l of r.logs) console.error(String(l));
    process.exit(1);
  }
  return r;
};

process.chdir(app);
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "public"), { recursive: true });
const has = (f: string) => exists(join(app, f));
const first = async (...f: string[]) => {
  for (const x of f) if (await has(x)) return x;
};
const server = (await first("src/main.server.ts", "src/main.ts"))!;
const browser = (await first("src/main.browser.ts", "src/main.ts"))!;
const style = await first("src/main.css");
const define = {
  "process.env.NODE_ENV": '"production"',
  "import.meta.env.PROD": "true",
  "import.meta.env.BASE_URL": '"/"',
};

const client = await lap("client", async () =>
  fail(
    await Bun.build({
      entrypoints: [join(app, browser), ...(style ? [join(app, style)] : [])],
      root: app,
      loader: {
        ".woff2": "file",
        ".woff": "file",
        ".svg": "file",
        ".png": "file",
      },
      target: "browser",
      conditions: ["browser", "module", "import"],
      splitting: true,
      format: "esm",
      outdir: join(out, "public"),
      naming: {
        entry: "entry.[hash].[ext]",
        chunk: "chunk.[hash].[ext]",
        asset: "asset.[hash].[ext]",
      },
      publicPath: "/",
      external: ["/asset.*"],
      minify: {
        whitespace: true,
        syntax: true,
        identifiers: true,
        keepNames: true,
      },
      define,
      metafile: true,
      plugins: [tailwind],
      throw: false,
    } as any),
  ),
);
if (await has("migrations"))
  await cp(join(app, "migrations"), join(out, "migrations"), {
    recursive: true,
  });
if (await has("public"))
  await cp(join(app, "public"), join(out, "public"), { recursive: true });

const rel = (p: string) => "/" + relative(join(out, "public"), resolve(p));
const js = client.outputs.find(
  (o) => o.kind === "entry-point" && o.path.endsWith(".js"),
)!;
const css = client.outputs
  .filter((o) => o.path.endsWith(".css"))
  .map((o) => rel(o.path));
const files = [rel(js.path), ...css];
const manifest = {
  preload: {
    files,
    keys: {},
    entry: { js: 0, css: css.map((_, n) => n + 1), graph: [] },
  },
};

const conditions =
  runtime === "workerd"
    ? ["workerd", "worker", "node", "import", "module", "default"]
    : ["bun", "node", "import", "module", "default"];
const srv = await lap("server", async () =>
  fail(
    await Bun.build({
      entrypoints: [join(app, server)],
      root: app,
      target: runtime === "workerd" ? "node" : "bun",
      conditions,
      splitting: true,
      format: "esm",
      outdir: join(out, "server", runtime),
      naming: {
        entry: "main.[hash].js",
        chunk: "[hash].js",
        asset: "asset.[hash].[ext]",
      },
      minify: {
        whitespace: true,
        syntax: true,
        identifiers: true,
        keepNames: true,
      },
      sourcemap: "linked",
      define,
      external: ["bun", "bun:*", "cloudflare:*"],
      metafile: true,
      plugins: [clientStub, cssStub],
      throw: false,
    } as any),
  ),
);
const entry = srv.outputs.find((o) => o.kind === "entry-point")!;
await Bun.write(
  join(out, runtime === "workerd" ? "index.workerd.js" : "index.js"),
  `import "./${relative(out, entry.path)}";\n__alepha.set("alepha.react.ssr.manifest", ${JSON.stringify(manifest)});\n`,
);
await Bun.write(
  join(out, "package.json"),
  '{"type":"module","main":"index.js"}',
);
const sum = (o: any[], re: RegExp) =>
  o.filter((x) => re.test(x.path)).reduce((a, x) => a + x.size, 0);
const gz = async (o: any[], re: RegExp) => {
  let n = 0;
  for (const x of o.filter((x) => re.test(x.path)))
    n += Bun.gzipSync(await x.arrayBuffer()).length;
  return n;
};
console.log(
  JSON.stringify(
    {
      app: relative(process.env.HOME!, app),
      runtime,
      times,
      totalMs: Math.round(performance.now() - t0),
      clientJs: sum(client.outputs, /\.js$/),
      clientJsGzip: await gz(client.outputs, /\.js$/),
      clientChunks: client.outputs.filter((o) => o.path.endsWith(".js")).length,
      clientCss: sum(client.outputs, /\.css$/),
      entryJsGzip: Bun.gzipSync(await js.arrayBuffer()).length,
      serverJs: sum(srv.outputs, /\.js$/),
      serverChunks: srv.outputs.filter((o) => o.path.endsWith(".js")).length,
      rssMB: Math.round(process.memoryUsage.rss() / 1048576),
    },
    null,
    1,
  ),
);
