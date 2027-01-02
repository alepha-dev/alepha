import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Alepha } from "alepha";
import { afterEach, describe, expect, it } from "vitest";

import { type BunBundleOptions, BunBundler } from "../bun/BunBundler.ts";
import { BunRuntimePlugin } from "../bun/BunRuntimePlugin.ts";

const repository = fileURLToPath(
  new URL("../../../../../../..", import.meta.url),
);

/**
 * `Bun.build` exists on Bun only, and nothing else runs these classes.
 */
describe.skipIf(!process.versions.bun)("BunBundler", () => {
  const folders: string[] = [];

  afterEach(async () => {
    await Promise.all(
      folders.splice(0).map((it) => rm(it, { recursive: true, force: true })),
    );
  });

  const project = async (files: Record<string, string>) => {
    const root = await mkdtemp(join(tmpdir(), "bun-bundler-"));
    folders.push(root);
    await symlink(join(repository, "node_modules"), join(root, "node_modules"));
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), content);
    }
    return root;
  };

  const build = async (
    root: string,
    entrypoints: string[],
    options: Partial<BunBundleOptions> = {},
  ) => {
    const bundle = await Alepha.create()
      .inject(BunBundler)
      .build({
        root,
        side: "client",
        mode: "development",
        entrypoints: entrypoints.map((it) => join(root, it)),
        outDir: join(root, "out"),
        publicPath: "/",
        naming: {
          entry: "[name].[ext]",
          chunk: "chunk.[hash].[ext]",
          asset: "asset.[hash].[ext]",
        },
        ...options,
      });
    const read = (name: string) => Bun.file(join(root, "out", name)).text();
    return { bundle, read, files: await readdir(join(root, "out")) };
  };

  const run = async (root: string, args: string[]) => {
    const child = Bun.spawn([process.execPath, ...args], {
      cwd: root,
      stdout: "pipe",
    });
    await child.exited;
    return new Response(child.stdout).text();
  };

  it("compiles Tailwind, with @source, @plugin and @utility", async () => {
    const root = await project({
      "src/main.css": [
        '@import "tailwindcss" source(none);',
        '@source "./used";',
        '@plugin "./plugin.js";',
        "@utility tab-four { tab-size: 4; }",
      ].join("\n"),
      "src/plugin.js":
        "export default ({ addUtilities }) => addUtilities({ '.from-plugin': { color: 'red' } });",
      "src/used/a.ts": 'export const a = "pt-[13px] tab-four from-plugin";',
      "src/ignored.ts": 'export const b = "pt-[17px]";',
    });
    const { read } = await build(root, ["src/main.css"]);
    const css = await read("main.css");

    expect(css).toContain("13px");
    expect(css).toContain("tab-size: 4");
    expect(css).toContain(".from-plugin");
    expect(css).not.toContain("17px");
  });

  it("gives an asset the same value as the app run from its sources", async () => {
    // The server renders what the browser renders again: a difference is a
    // hydration mismatch.
    const root = await project({
      "src/logo.svg": '<svg a="b">#x</svg>',
      "src/main.ts": `
        import url from "./logo.svg";
        import asked from "./logo.svg?url";
        import raw from "./logo.svg?raw";
        import inline from "./logo.svg?inline";
        const all = (glob) => Object.values(glob)[0];
        console.log(JSON.stringify([url, asked, raw, inline,
          all(import.meta.glob("./*.svg", { eager: true, import: "default", query: "?inline" })),
          all(import.meta.glob("./*.svg", { eager: true, import: "default", query: "?raw" })),
        ]));`,
    });
    await writeFile(
      join(root, "preload.mjs"),
      new BunRuntimePlugin().source("/"),
    );
    const { bundle } = await build(root, ["src/main.ts"]);
    const bundled = await run(root, [join(root, "out/main.js")]);
    const sources = await run(root, [
      "--preload",
      "./preload.mjs",
      "src/main.ts",
    ]);

    expect(bundled).toBe(sources);
    const [url, asked, raw, inline] = JSON.parse(bundled);
    expect(url).toMatch(/^\/asset\.[0-9a-f]{8}\.svg$/);
    expect(asked).toBe(url);
    expect(raw).toBe('<svg a="b">#x</svg>');
    // Text, which compresses, and exact once decoded.
    expect(inline).toMatch(/^data:image\/svg\+xml,%3C/);
    expect(decodeURIComponent(inline.split(",")[1])).toBe(raw);
    expect([...bundle.emitted.keys()]).toContain(url.slice(1));
  });

  it("bundles a worker, which a nested Bun.build never finished", async () => {
    const root = await project({
      "src/shared.ts": 'export const word = "from the worker";',
      "src/it.worker.ts":
        'import { word } from "./shared.ts"; postMessage(word);',
      "src/main.ts":
        'new Worker(new URL("./it.worker.ts", import.meta.url), { type: "module" });',
    });
    const { bundle, read } = await build(root, ["src/main.ts"]);
    const [[name, bytes]] = [...bundle.emitted];

    expect(name).toMatch(/^asset\.[0-9a-f]{8}\.js$/);
    expect(new TextDecoder().decode(bytes)).toContain("from the worker");
    expect(await read("main.js")).toContain(name);
  });

  it("leaves Node modules empty in the browser, and keeps a package of the same name", async () => {
    const root = await project({
      "src/package.json": '{ "type": "module" }',
      "src/node_modules/events/package.json":
        '{ "name": "events", "type": "module", "main": "index.js" }',
      "src/node_modules/events/index.js": 'export const from = "the package";',
      "src/main.ts": `
        import { createHash } from "node:crypto";
        import { Buffer } from "node:buffer";
        import { from } from "events";
        console.log(typeof createHash, typeof Buffer, from);`,
    });
    const { read } = await build(root, ["src/main.ts"]);

    expect(await run(root, [join(root, "out/main.js")])).toBe(
      "undefined undefined the package\n",
    );
    expect((await read("main.js")).length).toBeLessThan(5_000);
  });

  describe("a package with a CommonJS and an ES module copy, and no exports", () => {
    const files = {
      "src/package.json": '{ "type": "module" }',
      "src/node_modules/dual/package.json":
        '{ "name": "dual", "main": "lib/index.js", "module": "es/index.js", "sideEffects": false }',
      // As a compiler writes it, where Bun cannot tell what is unused.
      "src/node_modules/dual/lib/index.js": `
        Object.defineProperty(exports, "__esModule", { value: true });
        Object.defineProperty(exports, "used", { enumerable: true, get: () => parts.used });
        Object.defineProperty(exports, "unused", { enumerable: true, get: () => parts.unused });
        const parts = require("./parts.js");`,
      "src/node_modules/dual/lib/parts.js": `
        exports.used = () => "used, CommonJS";
        exports.unused = () => "unused, CommonJS";`,
      "src/node_modules/dual/es/index.js":
        'export { used } from "./used.js"; export { unused } from "./unused.js";',
      "src/node_modules/dual/es/used.js":
        'globalThis.copies = (globalThis.copies ?? 0) + 1; export const used = () => "used, ES module";',
      "src/node_modules/dual/es/unused.js":
        'export const unused = () => "unused, ES module";',
      "src/node_modules/old/package.json":
        '{ "name": "old", "main": "index.js" }',
      "src/node_modules/old/index.js":
        'module.exports = () => require("dual").used();',
      "src/main.ts": 'import { used } from "dual"; console.log(used());',
    };
    const server = (root: string, options: Partial<BunBundleOptions> = {}) =>
      build(root, ["src/main.ts"], {
        side: "server",
        target: "node",
        conditions: ["workerd", "worker", "module"],
        publicPath: undefined,
        ...options,
      });

    it("comes in as its ES module copy on the node target, without what is unused", async () => {
      const root = await project(files);
      const { read } = await server(root);

      expect(await run(root, [join(root, "out/main.js")])).toBe(
        "used, ES module\n",
      );
      expect(await read("main.js")).not.toContain("unused,");
    });

    it("comes in once, as CommonJS, when another package requires it", async () => {
      const root = await project({
        ...files,
        "src/main.ts":
          'import { used } from "dual"; import old from "old"; console.log(used(), old());',
      });
      const { bundle } = await server(root);

      expect(await run(root, [join(root, "out/main.js")])).toBe(
        "used, CommonJS used, CommonJS\n",
      );
      expect(
        Object.keys(bundle.metafile.inputs).filter((it) =>
          it.includes("/dual/es/"),
        ),
      ).toEqual([]);
      // Nothing is left of the pass that had both copies.
      expect(await readdir(join(root, "out"))).toEqual(["main.js"]);
    });

    it("stays out of the bundle when it is external", async () => {
      const root = await project(files);
      const { read } = await server(root, { external: ["dual"] });

      expect(await read("main.js")).toContain('from "dual"');
    });
  });

  it("names the file and the line of a syntax error", async () => {
    const root = await project({ "src/main.ts": "const = 1;" });

    await expect(build(root, ["src/main.ts"])).rejects.toThrow(/main\.ts:1:7/);
  });
});
