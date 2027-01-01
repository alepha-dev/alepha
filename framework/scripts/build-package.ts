#! /usr/bin/env node
import { existsSync } from "node:fs";
import { access, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { $inject, AlephaError, run, z } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";
import type { InlineConfig } from "tsdown";

import { findUnresolvedNames, restoreKindImports } from "./check-dts.ts";
import { trimSourceMaps } from "./trim-source-maps.ts";

interface Module {
  name: string;
  dependencies: string[];
  native?: boolean;
  browser?: boolean;
  workerd?: boolean;
  bun?: boolean;
  node?: boolean;
}

/**
 * Modules that are built but kept out of the `exports` map.
 *
 * They still need a `dist/` output — they are just not something a consumer
 * should be able to `import`.
 */
const NOT_EXPORTED = new Set(["bin"]);

/**
 * The libraries `alepha` ships inside its own `dist` (#Q6163), with every
 * specifier its sources import, or another library of this list does.
 *
 * Each one is built once into `dist/vendor/<library>/`, and every entry of
 * `dist` imports it from there by relative path. Inlined by the bundler
 * instead, `jose` would be in `alepha/security`, in `alepha/server/auth` and
 * in `openid-client`, so three times in an app that signs its users in.
 *
 * They are devDependencies: the workspace runs on the npm packages, and only
 * the published `dist` differs. `from` names the library that brings one in
 * when `alepha` does not list it.
 *
 * `exports` is for a CommonJS library `alepha` imports names from: built as it
 * is, such an entry exports nothing but a default. `optional` lists the peers
 * it loads when an app installed them, and does without otherwise: they are
 * never bundled. `license` is the path, from the repository's `framework/`, of
 * the license text of a package published without one.
 */
const VENDORED: Array<{
  name: string;
  from?: string;
  specifiers: string[];
  exports?: string[];
  optional?: string[];
  license?: string;
}> = [
  {
    name: "@redis/client",
    specifiers: ["@redis/client"],
    exports: ["createClient", "RESP_TYPES"],
    optional: ["@node-rs/xxhash", "@opentelemetry/api"],
    license: "scripts/licenses/redis-client.txt",
  },
  {
    name: "dayjs",
    specifiers: [
      "dayjs",
      "dayjs/locale/ar.js",
      "dayjs/locale/es.js",
      "dayjs/locale/fr.js",
      "dayjs/plugin/duration.js",
      "dayjs/plugin/localizedFormat.js",
      "dayjs/plugin/relativeTime.js",
      "dayjs/plugin/timezone.js",
      "dayjs/plugin/utc.js",
    ],
  },
  {
    name: "jose",
    specifiers: ["jose", "jose/errors", "jose/jwe/compact/decrypt"],
  },
  {
    name: "oauth4webapi",
    from: "openid-client",
    specifiers: ["oauth4webapi"],
  },
  { name: "openid-client", specifiers: ["openid-client"] },
  { name: "s3mini", specifiers: ["s3mini"] },
  {
    name: "ws",
    specifiers: ["ws"],
    exports: ["WebSocketServer"],
    optional: ["bufferutil", "utf-8-validate"],
  },
];

class AlephaPackageBuilderCli {
  src = "src";
  dist = "dist";
  fs = $inject(FileSystemProvider);
  log = $logger();

  make = $command({
    root: true,
    flags: z.object({
      check: z
        .boolean()
        .describe(
          "Only analyze modules and refresh configs (package.json exports, tsconfig.json paths) without building",
        )
        .optional(),
      external: z
        .text({
          description:
            "Comma-separated additional external packages (e.g. --external=alepha,@alepha/ui/styles.css). Bare package names auto-expand to include all their subpath exports.",
        })
        .optional(),
    }),
    handler: async ({ run, root, flags }) => {
      const modules: Array<Module> = [];

      const pkgBuffer = await this.fs.readTextFile("package.json");
      const pkgData = JSON.parse(pkgBuffer);
      const packageName = pkgData.name as string;

      await run("analyze modules", async () => {
        modules.push(
          ...(await analyzeModules(this.fs.join(root, this.src), packageName)),
        );
      });

      pkgData.exports = {};
      const publishExports: Record<string, any> = {};

      for (const item of modules) {
        // Built, but not part of the public surface. `bin` is the CLI entry
        // point: it boots Alepha and runs a command as a side effect of being
        // loaded, so `import("alepha/bin")` launched the whole CLI — which any
        // tool that walks the `exports` map does by accident. It is reached
        // through the `bin` field, which resolves as a file path and does not
        // consult `exports`, so dropping it here costs nothing.
        if (NOT_EXPORTED.has(item.name)) {
          continue;
        }

        let m = `./${item.name.replace("core", "")}`;
        if (m.endsWith("/")) m = m.slice(0, -1);
        const path = m;

        // Dev shape: package.json points at src so the monorepo works
        // without a build step. Order matters for resolver compatibility.
        pkgData.exports[path] = {};
        pkgData.exports[path].types = `./src/${item.name}/index.ts`;
        if (item.native) {
          pkgData.exports[path]["react-native"] =
            `./src/${item.name}/index.native.ts`;
        } else if (item.browser) {
          pkgData.exports[path]["react-native"] =
            `./src/${item.name}/index.browser.ts`;
        }

        if (item.workerd) {
          pkgData.exports[path].workerd = `./src/${item.name}/index.workerd.ts`;
        }

        if (item.browser) {
          pkgData.exports[path].browser = `./src/${item.name}/index.browser.ts`;
        }

        if (item.bun) {
          pkgData.exports[path].bun = `./src/${item.name}/index.bun.ts`;
        }

        pkgData.exports[path].import = `./src/${item.name}/index.ts`;
        pkgData.exports[path].default = `./src/${item.name}/index.ts`;

        // Publish shape: same structure but pointing at dist. yarn/npm
        // applies publishConfig fields at publish time, so consumers
        // installing from the registry receive the dist-mapped package.json.
        publishExports[path] = {};
        publishExports[path].types = `./dist/${item.name}/index.d.ts`;
        if (item.native) {
          publishExports[path]["react-native"] =
            `./dist/${item.name}/index.native.js`;
        } else if (item.browser) {
          publishExports[path]["react-native"] =
            `./dist/${item.name}/index.browser.js`;
        }

        if (item.workerd) {
          publishExports[path].workerd = `./dist/${item.name}/index.workerd.js`;
        }

        if (item.browser) {
          publishExports[path].browser = `./dist/${item.name}/index.browser.js`;
        }

        if (item.bun) {
          publishExports[path].bun = `./dist/${item.name}/index.bun.js`;
        }

        publishExports[path].import = `./dist/${item.name}/index.js`;
        publishExports[path].default = `./dist/${item.name}/index.js`;
      }

      if (packageName === "alepha") {
        pkgData.exports["./tsconfig.base"] = "./tsconfig.base.json";
        pkgData.exports["./package.json"] = "./package.json";
        publishExports["./tsconfig.base"] = "./tsconfig.base.json";
        publishExports["./package.json"] = "./package.json";
      }

      // publishConfig is honored by yarn/npm at publish time and overrides
      // the matching top-level fields in the published package.json. The
      // dev package.json keeps src-pointing fields so the monorepo works
      // build-free; consumers installing from the registry get the dist
      // shape automatically.
      const toDistPath = (value: string) =>
        value
          .replace("/src/", "/dist/")
          .replace(/\.tsx?$/, value.includes("/index.") ? ".js" : ".js");
      const toDistTypes = (value: string) =>
        value.replace("/src/", "/dist/").replace(/\.tsx?$/, ".d.ts");
      const remapBin = (bin: unknown): unknown => {
        if (typeof bin === "string") return toDistPath(bin);
        if (bin && typeof bin === "object") {
          return Object.fromEntries(
            Object.entries(bin as Record<string, string>).map(([k, v]) => [
              k,
              toDistPath(v),
            ]),
          );
        }
        return bin;
      };

      if (pkgData.private === true) {
        delete pkgData.publishConfig;
      } else {
        pkgData.publishConfig = {
          ...pkgData.publishConfig,
          ...(pkgData.main ? { main: toDistPath(pkgData.main) } : {}),
          ...(pkgData.types ? { types: toDistTypes(pkgData.types) } : {}),
          ...(pkgData.bin ? { bin: remapBin(pkgData.bin) } : {}),
          exports: publishExports,
        };
      }

      await this.fs.writeFile(
        "package.json",
        `${JSON.stringify(pkgData, null, 2)}\n`,
      );

      if (flags.check) {
        this.log.info(`Checked ${modules.length} modules, configs refreshed`);
        return;
      }

      // Resolved from TypeScript's own `bin` field rather than a guessed path:
      // the binary is hoisted to the workspace root, so `<pkg>/node_modules/.bin`
      // does not exist here.
      const tscRequire = createRequire(import.meta.url);
      const tscPkg = tscRequire.resolve("typescript/package.json");
      const tscBin = this.fs.join(dirname(tscPkg), "bin/tsc");

      // tsdown is run the same way, never through `npx`: since npm 11.21 (Node
      // 26.14), `npx` on Windows resolves the `node_modules/.bin` link against
      // the package's folder, and looks for `<pkg>/../tsdown/dist/run.mjs`.
      const tsdownPkg = tscRequire.resolve("tsdown/package.json");
      const tsdownBin = this.fs.join(dirname(tsdownPkg), "dist/run.mjs");

      const tmpDir = this.fs.join(root, "node_modules/.alepha");
      await this.fs.mkdir(tmpDir, { recursive: true }).catch(() => {});

      await this.fs.writeFile(
        this.fs.join(tmpDir, "module-dependencies.json"),
        JSON.stringify(modules, null, 2),
      );

      const flagExternals = (flags.external ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const external: (string | RegExp)[] = [
        "bun",
        "bun:sqlite",
        // `cloudflare:workers` only exists inside a Cloudflare Workers isolate
        // at runtime (used by AlephaWebSocketDurableObject); it must never be
        // bundled/resolved by rolldown.
        "cloudflare:workers",
        // zod is a runtime dependency, never bundled. Its `v4/locales/*.d.cts`
        // type files use CommonJS dts syntax that rolldown-plugin-dts cannot
        // bundle, so it must be external for both the JS and the .d.ts builds.
        toExternalPattern("zod"),
        toExternalPattern(packageName),
        // `vite` bundles a copy of `postcss` whose .d.ts uses
        // `import { atRule, AtRule, ... }` (no `type` modifier), which
        // rolldown's dts bundler rejects with [MISSING_EXPORT].
        toExternalPattern("vite"),
        // The other build tools a declaration names. `alepha` links them into
        // the app instead of depending on them (#Q6498).
        toExternalPattern("vitest"),
        toExternalPattern("oxlint"),
        toExternalPattern("oxfmt"),
        toExternalPattern("@playwright/test"),
        // Types-only package: rolldown's dts bundler can't import its
        // interfaces (e.g. `R2Bucket`) as values.
        toExternalPattern("@cloudflare/workers-types"),
        ...flagExternals.map(toExternalPattern),
      ];

      await run.rm(this.dist);

      const vendored = packageName === "alepha" ? VENDORED : [];
      const neverBundle = [
        ...external,
        ...vendored.map((it) => toExternalPattern(it.name)),
      ];
      if (vendored.length > 0) {
        await run("vendored libraries", async () => {
          await this.buildVendored(root, tmpDir, tsdownBin, vendored, run);
        });
      }

      const build = async (item: Module) => {
        const entries: InlineConfig[] = [];
        const src = this.fs.join(root, this.src, item.name);
        const dest = this.fs.join(root, this.dist, item.name);
        const deps = { neverBundle };
        const outputOptions = {
          paths: vendoredPaths(vendored, dest, join(root, this.dist)),
        };

        entries.push({
          entry: this.fs.join(src, "index.ts"),
          outDir: dest,
          format: ["esm"],
          sourcemap: true,
          fixedExtension: false,
          platform: "node", // TODO: node must be enabled only if index.node.ts exists
          deps,
          outputOptions,
          // Declarations are emitted once by `tsc` after this loop, not per
          // module by rolldown-plugin-dts. Measured on this package: the dts
          // pass was ~105s of a ~115s build, because 76 isolated builds each
          // re-resolve the same shared type graph — `alepha/server`,
          // `alepha/orm` and the rest all pull `alepha/core`. One program that
          // sees it once does the same work in ~3s.
          dts: false,
        });

        if (item.workerd) {
          entries.push({
            entry: this.fs.join(src, "index.workerd.ts"),
            outDir: dest,
            platform: "neutral",
            sourcemap: true,
            dts: false,
            deps,
            outputOptions,
            inputOptions: {
              resolve: {
                // platform: "neutral" defaults mainFields to [], so packages
                // without an "exports" field (like worker-mailer) won't resolve.
                // We need to explicitly set mainFields to check module/main.
                mainFields: ["workerd", "module", "main"],
              },
            },
            fixedExtension: false,
          });
        }

        if (item.native) {
          entries.push({
            entry: this.fs.join(src, "index.native.ts"),
            outDir: dest,
            platform: "neutral",
            sourcemap: true,
            dts: false,
            deps,
            outputOptions,
          });
        }

        if (item.browser) {
          entries.push({
            entry: this.fs.join(src, "index.browser.ts"),
            outDir: dest,
            platform: "browser",
            sourcemap: true,
            dts: false,
            deps,
            outputOptions,
          });
        }

        if (item.bun) {
          entries.push({
            entry: this.fs.join(src, "index.bun.ts"),
            outDir: dest,
            platform: "node",
            sourcemap: true,
            fixedExtension: false,
            dts: false,
            deps,
            outputOptions,
          });
        }

        const config = this.fs.join(
          tmpDir,
          `tsdown-${item.name.replace("/", "-")}.config.js`,
        );
        await this.fs.writeFile(
          config,
          `export default ${stringify(entries)};`,
        );

        // /!\ Warning /!\
        // avoid to call tsdown programmatically, when we spawn 8 processes at once it 'JavaScript heap out of memory' :---)
        await run(`node ${tsdownBin} -c=${config}`);
      };

      // tsdown/rolldown already saturates all cores *within* a single build,
      // so process-level concurrency must stay LOW — it must not scale with
      // core count. `os.cpus().length / 2` (7 on a 14-core box) oversubscribes
      // the CPU with ~7 internally-threaded builds fighting over the same
      // cores plus memory pressure: every ~1s build balloons to ~25s and the
      // whole package takes ~4.6min. A small fixed cap keeps rolldown's own
      // threads fed while a couple of single-threaded startup/npx phases
      // overlap — ~1.2min for the same output (measured ~3.7x faster).
      const concurrency = Math.max(1, Math.min(3, os.cpus().length));
      const queue = modules.slice();
      const workers: Promise<void>[] = [];
      for (let i = 0; i < concurrency; i++) {
        const worker = (async () => {
          while (queue.length > 0) {
            const item = queue.shift();
            if (item) {
              await build(item);
            } else {
              await new Promise((r) => setTimeout(r, 100));
            }
          }
        })();
        workers.push(worker);
      }
      await Promise.all(workers);

      // Declarations, once, for every module at the same time.
      //
      // `--rootDir src` is what lands them at `dist/<module>/index.d.ts`, which
      // is exactly where `publishConfig.exports` already points — so this
      // changes how types are produced, not where consumers find them. What it
      // does change is their shape: one `.d.ts` per source file rather than 76
      // bundled ones. TypeScript resolves the `.ts` specifiers they carry to
      // the adjacent `.d.ts`, which is why the extensions can stay as written.
      //
      // `--noEmit false` is not optional: the base tsconfig sets `noEmit`, and
      // without this the command exits 0 having written nothing at all.
      await run("declarations", async () => {
        await run(
          [
            `node --max-old-space-size=4096 ${tscBin}`,
            `-p tsconfig.json`,
            `--noEmit false`,
            `--emitDeclarationOnly --declaration --declarationMap`,
            `--rootDir ${this.src} --outDir ${this.dist}`,
          ].join(" "),
        );
      });

      // `tsc -p tsconfig.json` declares every file under `src`, specs
      // included: 1,724 files and 6.7 MB of `alepha`'s `dist` were spec
      // declarations and their maps, which no export reaches and every
      // install downloaded. The tsconfig stays as it is, since typecheck
      // reads it too; the emitted spec files go instead.
      await run("drop spec declarations", async () => {
        await removeSpecDeclarations(this.fs.join(root, this.dist));
      });

      // A package that publishes `src` needs no second copy of it in its maps
      // (#Q6499).
      if (pkgData.files?.includes(this.src)) {
        await run("trim source maps", async () => {
          await trimSourceMaps(
            this.fs.join(root, this.dist),
            this.fs.join(root, this.src),
          );
        });
      }

      // `tsc` drops the import of `KIND` from every primitive's declaration,
      // which made `alepha.primitives($action)` a type error for everyone who
      // installs the package (#Q6090).
      await run("restore KIND imports", async () => {
        await restoreKindImports(this.fs.join(root, this.dist));
      });

      // A name a declaration does not import resolves to nothing for the
      // consumer, whose `skipLibCheck` hides it (#Q6090).
      await run("declaration names", async () => {
        const unresolved = await findUnresolvedNames(root);
        if (unresolved.length > 0) {
          throw new AlephaError(
            [
              `${unresolved.length} name(s) of ${packageName}'s declarations resolve to nothing:`,
              ...unresolved.map((line) => `  ${line}`),
            ].join("\n"),
          );
        }
      });

      // A devDependency is bundled into the JS, so a consumer never installs
      // it, and a declaration naming it does not resolve there: the type
      // silently becomes `any`, or fails under `skipLibCheck: false`
      // (#Q3093). Refused here, while the leak is one file to fix.
      await run("declaration imports", async () => {
        const leaks = await findUndeclaredTypeImports(
          this.fs.join(root, this.dist),
          pkgData,
          external,
        );
        if (leaks.length > 0) {
          throw new AlephaError(
            [
              `${leaks.length} declaration file(s) of ${packageName} import a package its consumers do not install:`,
              ...leaks.map((leak) => `  ${leak}`),
              "Type the member with a local interface, or make it private, so the declaration does not name the package.",
            ].join("\n"),
          );
        }
      });

      // The JS half of the same promise (#Q6163): an import of a vendored
      // library that kept its package name works here, where it is installed,
      // and fails in every app. A specifier {@link VENDORED} does not list is
      // how it happens.
      if (vendored.length > 0) {
        await run("vendored imports", async () => {
          const leaks = await findVendoredImports(
            this.fs.join(root, this.dist),
            vendored.map((it) => it.name),
          );
          if (leaks.length > 0) {
            throw new AlephaError(
              [
                `${leaks.length} import(s) of a vendored library name its package, which consumers do not install:`,
                ...leaks.map((leak) => `  ${leak}`),
                "Add the specifier to VENDORED in scripts/build-package.ts.",
              ].join("\n"),
            );
          }
        });
      }

      // Files a built module reaches through `new URL("<file>", import.meta.url)`
      // at runtime. The bundler never sees them, so they are copied next to
      // the entry that names them. `jsdomProject` points Vitest at
      // `setup.ts`, which Vitest transforms itself: the source file ships as
      // is, so the URL stays identical in `src` and `dist`.
      //
      // Only where the file exists: this script builds every package of the
      // workspace, and only `alepha` has a `testing/vitest`.
      const vitestSetup = this.fs.join(
        root,
        this.src,
        "testing/vitest/setup.ts",
      );
      if (await this.fs.exists(vitestSetup)) {
        await run("runtime files", async () => {
          await this.fs.cp(
            vitestSetup,
            this.fs.join(root, this.dist, "testing/vitest/setup.ts"),
          );
        });
      }

      // drizzle-kit is a devDependency (#Q3088): it ships in `dist/vendor`,
      // with a `vendor.json` naming the bin, so the CLI finds it the way it
      // finds any embedded package. Not a `package.json`: Yarn's
      // `packages/**/*` workspace glob would adopt it as a workspace named
      // `drizzle-kit`. Since rc.6 it is ESM only, its entries importing
      // shared `chunks/` (#Q4679): every `.js` file is copied with its
      // layout, about 7 MB, and alepha's `"type": "module"` loads them as the
      // ESM they are. They import `drizzle-orm`, which alepha depends on,
      // Node builtins, and database drivers only when a config names one.
      if (packageName === "alepha") {
        await run("vendored drizzle-kit", async () => {
          const require = createRequire(join(root, "package.json"));
          const source = (require.resolve.paths("drizzle-kit") ?? [])
            .map((dir) => join(dir, "drizzle-kit"))
            .find((dir) => existsSync(join(dir, "package.json")));
          if (!source) {
            throw new AlephaError("drizzle-kit is not installed");
          }
          const kit = JSON.parse(
            await readFile(join(source, "package.json"), "utf8"),
          );
          const dest = this.fs.join(root, this.dist, "vendor/drizzle-kit");
          await this.fs.mkdir(dest, { recursive: true });
          const files = (await readdir(source, { recursive: true })).filter(
            (file) => file.endsWith(".js") && !file.startsWith("node_modules"),
          );
          for (const file of files) {
            await this.fs.mkdir(dirname(join(dest, file)), { recursive: true });
            await this.fs.cp(join(source, file), join(dest, file));
          }
          const bin =
            typeof kit.bin === "string" ? kit.bin : kit.bin?.["drizzle-kit"];
          if (!bin || !files.includes(bin.replace(/^\.\//, ""))) {
            throw new AlephaError(`drizzle-kit's bin '${bin}' was not copied`);
          }
          await this.fs.writeFile(
            join(dest, "vendor.json"),
            JSON.stringify(
              {
                name: "drizzle-kit",
                version: kit.version,
                license: kit.license,
                homepage: kit.homepage,
                bin: { "drizzle-kit": bin },
              },
              null,
              2,
            ) + "\n",
          );
        });
      }
    },
  });

  /**
   * Build each library of {@link VENDORED} into `dist/vendor/<library>/`,
   * with its license text and a `vendor.json` naming the version. `alepha
   * build` reads that manifest to list the library in an app's SBOM; it is not
   * a `package.json` for the reason `drizzle-kit`'s is not.
   */
  protected async buildVendored(
    root: string,
    tmpDir: string,
    tsdownBin: string,
    libraries: typeof VENDORED,
    run: (command: string) => Promise<unknown>,
  ): Promise<void> {
    const vendorDir = join(root, this.dist, "vendor");
    const entries: InlineConfig[] = [];
    const manifests: Array<() => Promise<void>> = [];

    for (const library of libraries) {
      const owner = library.from
        ? join(packageDir(library.from, root), "package.json")
        : join(root, "package.json");
      const source = packageDir(library.name, dirname(owner));
      const require = createRequire(owner);
      const dest = join(vendorDir, library.name);

      let entry = Object.fromEntries(
        library.specifiers.map((it) => [
          vendoredFile(library.name, it),
          require.resolve(it),
        ]),
      );
      if (library.exports) {
        const names = library.exports.join(", ");
        const file = join(
          tmpDir,
          `vendor-${library.name.replace(/\W+/g, "-")}.js`,
        );
        await this.fs.writeFile(
          file,
          `export { ${names} } from ${JSON.stringify(entry.index)};\n`,
        );
        entry = { index: file };
      }

      entries.push({
        entry,
        outDir: dest,
        format: ["esm"],
        // CommonJS keeps its `require("events")` of a Node builtin, which only
        // the `node` platform gives a `require` to.
        platform: library.exports ? "node" : "neutral",
        fixedExtension: false,
        dts: false,
        // `neutral` reads no `main`, and dayjs has nothing else: its plugins
        // and locales would keep a `require("dayjs")` nobody can answer.
        inputOptions: { resolve: { mainFields: ["module", "main"] } },
        // An entry is all of the library's exports: the app's own bundler
        // is the one that drops what it does not use.
        deps: {
          neverBundle: [
            ...libraries.filter((it) => it !== library).map((it) => it.name),
            ...(library.optional ?? []),
          ].map(toExternalPattern),
        },
        outputOptions: {
          paths: vendoredPaths(
            libraries.filter((it) => it !== library),
            dest,
            join(root, this.dist),
          ),
        },
      });

      const pkg = JSON.parse(
        await readFile(join(source, "package.json"), "utf8"),
      );
      const shipped = (await readdir(source)).find((file) =>
        /^licen[cs]e/i.test(file),
      );
      const license = shipped
        ? join(source, shipped)
        : library.license && join(import.meta.dirname, "..", library.license);
      if (!license) {
        throw new AlephaError(`${library.name} ships no license text`);
      }
      // Written after the build, which empties the folder.
      manifests.push(async () => {
        await this.fs.cp(license, join(dest, "LICENSE"));
        await this.fs.writeFile(
          join(dest, "vendor.json"),
          `${JSON.stringify(
            {
              name: pkg.name,
              version: pkg.version,
              license: pkg.license,
              homepage: pkg.homepage,
            },
            null,
            2,
          )}\n`,
        );
      });
    }

    const config = join(tmpDir, "tsdown-vendor.config.js");
    await this.fs.writeFile(config, `export default ${stringify(entries)};`);
    await run(`node ${tsdownBin} -c=${config}`);
    for (const write of manifests) await write();
  }
}

// ---------------------------------------------------------------------------------------------------------------------

run(AlephaPackageBuilderCli, {
  env: {
    LOG_FORMAT: "raw",
    LOG_LEVEL: "alepha.command:info,warn",
  },
});

// ---------------------------------------------------------------------------
// Module analysis utilities
// ---------------------------------------------------------------------------

/**
 * Build a regex matching a package name and all its sub-paths
 * (e.g. `vite` matches `vite`, `vite/client`, `vite/dist/...`).
 */
function toExternalPattern(pkg: string): RegExp {
  return new RegExp(`^${pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|$)`);
}

/**
 * The installed folder of a package, looked for from another folder. Read from
 * the disk rather than through `require.resolve("<name>/package.json")`, which
 * a package's own `exports` may refuse.
 */
function packageDir(name: string, from: string): string {
  const require = createRequire(join(from, "package.json"));
  const dir = (require.resolve.paths(name) ?? [])
    .map((it) => join(it, name))
    .find((it) => existsSync(join(it, "package.json")));
  if (!dir) {
    throw new AlephaError(`${name} is not installed`);
  }
  return dir;
}

/**
 * The file of `dist/vendor/<library>/` a specifier is built to, without its
 * extension: `jose/errors` is `errors`, `jose` is `index`.
 */
function vendoredFile(library: string, specifier: string): string {
  return specifier === library
    ? "index"
    : specifier.slice(library.length + 1).replace(/\.js$/, "");
}

/**
 * Where the files of `outDir` find each vendored specifier, for rolldown's
 * `output.paths`: `{ "jose": "../vendor/jose/index.js" }`.
 */
function vendoredPaths(
  libraries: typeof VENDORED,
  outDir: string,
  distDir: string,
): Record<string, string> {
  return Object.fromEntries(
    libraries.flatMap((library) =>
      library.specifiers.map((specifier) => {
        const file = join(
          distDir,
          "vendor",
          library.name,
          `${vendoredFile(library.name, specifier)}.js`,
        );
        const path = relative(outDir, file).replaceAll("\\", "/");
        return [specifier, path.startsWith(".") ? path : `./${path}`];
      }),
    ),
  );
}

/**
 * Every `<file>: <specifier>` where the built JS still imports a vendored
 * library by its package name. `dist/vendor/drizzle-kit` is copied as it is
 * and imports none of them.
 */
async function findVendoredImports(
  distDir: string,
  libraries: string[],
): Promise<string[]> {
  const leaks = new Set<string>();
  const pattern = new RegExp(
    `^(?:import|export)\\b[^"'\\n]*["']((?:${libraries.join("|")})(?:/[^"']*)?)["']|\\b(?:import|require|__require)\\(\\s*["']((?:${libraries.join("|")})(?:/[^"']*)?)["']`,
    "gm",
  );
  for (const file of await readdir(distDir, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const content = await readFile(join(distDir, file), "utf8");
    for (const match of content.matchAll(pattern)) {
      leaks.add(`${file}: ${match[1] ?? match[2]}`);
    }
  }
  return [...leaks].sort();
}

/**
 * JSON.stringify with RegExp support — emits `new RegExp(...)` so
 * externalization patterns survive the round-trip through the config file
 * loaded by `tsdown -c=...`.
 */
function stringify(value: unknown): string {
  const TAG = "__REGEX__";
  const json = JSON.stringify(
    value,
    (_, v) =>
      v instanceof RegExp ? `${TAG}${v.source}${TAG}${v.flags}${TAG}` : v,
    2,
  );
  return json.replace(
    new RegExp(`"${TAG}(.*?)${TAG}(.*?)${TAG}"`, "g"),
    (_, source, flags) =>
      `new RegExp(${JSON.stringify(JSON.parse(`"${source}"`))}, ${JSON.stringify(flags)})`,
  );
}

/**
 * devDependencies a declaration may name, because the consumer installs them:
 * the module that names them is opt-in, and its guide or its error message
 * says to install the package.
 */
const CONSUMER_INSTALLED_TYPES = new Set([
  // Types only, installed by an app that targets Cloudflare Workers.
  "@cloudflare/workers-types",
  // `alepha/testing/react`: the testing guides have the user install them.
  "@testing-library/react",
  "@testing-library/dom",
]);

/**
 * Every `<file>: <package>` where a published declaration imports a package
 * the build bundles: a devDependency that is not also a dependency or a peer,
 * not kept external, and not one of {@link CONSUMER_INSTALLED_TYPES}. A
 * package the manifest does not list at all (`zod` in a package that gets it
 * through `alepha`) is not bundled, so it is not this check's concern.
 * `__tests__` folders are skipped: their declarations are not part of any
 * export. Comments are stripped first, since JSDoc prose quotes code.
 */
async function findUndeclaredTypeImports(
  distDir: string,
  pkg: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  },
  external: (string | RegExp)[],
): Promise<string[]> {
  const installed = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    ...CONSUMER_INSTALLED_TYPES,
  ]);
  const bundled = new Set(
    Object.keys(pkg.devDependencies ?? {}).filter(
      (name) =>
        !installed.has(name) &&
        !external.some((rule) =>
          typeof rule === "string" ? rule === name : rule.test(name),
        ),
    ),
  );
  const leaks: string[] = [];

  const scan = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") await scan(path);
        continue;
      }
      if (!entry.name.endsWith(".d.ts")) continue;
      const content = removeComments(await readFile(path, "utf8"));
      const specifiers = content.matchAll(
        /(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+)["']([^"']+)["']/gm,
      );
      for (const [, specifier] of specifiers) {
        const parts = specifier.split("/");
        const name = specifier.startsWith("@")
          ? parts.slice(0, 2).join("/")
          : parts[0];
        if (bundled.has(name)) {
          leaks.push(`${path.slice(distDir.length + 1)}: ${name}`);
        }
      }
    }
  };

  await scan(distDir);
  return [...new Set(leaks)].sort();
}

/**
 * Delete what `tsc` declared for the specs: every `__tests__` folder, and
 * every co-located `*.spec.d.ts` with its map. The JS bundle never contained
 * them; only the declaration emit, which walks all of `src`, did.
 */
async function removeSpecDeclarations(distDir: string): Promise<void> {
  const scan = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__") {
          await rm(path, { recursive: true, force: true });
        } else {
          await scan(path);
        }
        continue;
      }
      if (/\.spec\.d\.ts(\.map)?$/.test(entry.name)) {
        await rm(path, { force: true });
      }
    }
  };

  await scan(distDir);
}

async function getAllFiles(dir: string): Promise<string[]> {
  const files: string[] = [];

  async function scan(currentDir: string) {
    const entries = await readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);

      if (entry.isDirectory()) {
        await scan(fullPath);
      } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
        files.push(fullPath);
      }
    }
  }

  await scan(dir);
  return files;
}

function removeComments(content: string): string {
  // Remove single-line comments
  let cleaned = content.replace(/\/\/.*$/gm, "");

  // Remove multi-line comments
  cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, "");

  // Remove template literal (`)
  cleaned = cleaned.replace(/`[\s\S]*?`/g, (match) => {
    return match.replace(/from\s+["'][^"']+["'];/g, "");
  });

  return cleaned;
}

function extractAlephaDependencies(
  content: string,
  packageName: string,
): string[] {
  const deps = new Set<string>();
  const cleanedContent = removeComments(content);

  // Match: from "alepha/xxx" or from 'alepha/xxx'
  const importRegex = new RegExp(
    `from "${packageName}/([a-zA-Z0-9_/]+)";`,
    "g",
  );

  const matches = cleanedContent.matchAll(importRegex);
  for (const match of matches) {
    deps.add(match[1]);
  }

  return Array.from(deps);
}

/**
 * Detect relative imports that escape the module boundary.
 *
 * For example, a file in `cli/` importing `../../core/xxx` is invalid —
 * it must use `"alepha"` or `"alepha/core"` instead. Cross-module relative
 * imports cause tsdown to inline the dependency, creating duplicate classes,
 * symbols, and module-scoped state that breaks at runtime.
 */
function detectEscapingImports(
  content: string,
  filePath: string,
  modulePath: string,
  moduleName: string,
): void {
  // Skip test files — they are never bundled by tsdown
  if (/\.spec\.(ts|tsx)$/.test(filePath)) return;

  const cleanedContent = removeComments(content);

  const importRegex = /from\s+["'](\.\.?\/[^"']+)["']/g;
  const fileDir = dirname(filePath);

  for (const match of cleanedContent.matchAll(importRegex)) {
    const importPath = match[1];
    const resolved = resolve(fileDir, importPath);

    if (!resolved.startsWith(modulePath)) {
      const relative = importPath.replace(/\.(ts|tsx)$/, "");
      throw new AlephaError(
        `Cross-module relative import '${relative}' in module '${moduleName}' (${filePath}). ` +
          `Relative imports must stay within the module boundary. Use a package import instead (e.g., "alepha" or "alepha/xxx").`,
      );
    }
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function detectCircularDependencies(modules: Module[]): void {
  const moduleMap = new Map(modules.map((m) => [m.name, m.dependencies]));

  function hasCycle(
    moduleName: string,
    visited: Set<string> = new Set(),
    path: string[] = [],
  ): string[] | null {
    if (visited.has(moduleName)) {
      const cycleStart = path.indexOf(moduleName);
      return [...path.slice(cycleStart), moduleName];
    }

    const deps = moduleMap.get(moduleName);
    if (!deps) return null;

    visited.add(moduleName);
    path.push(moduleName);

    for (const dep of deps) {
      const cycle = hasCycle(dep, new Set(visited), [...path]);
      if (cycle) return cycle;
    }

    return null;
  }

  for (const module of modules) {
    const cycle = hasCycle(module.name);
    if (cycle) {
      throw new AlephaError(
        `Circular dependency detected: ${cycle.join(" -> ")}`,
      );
    }
  }
}

export async function analyzeModules(
  srcDir: string,
  packageName: string,
): Promise<Module[]> {
  const modules: Module[] = [];

  async function scanDirectory(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const moduleName = prefix ? `${prefix}/${entry.name}` : entry.name;
        const modulePath = join(dir, entry.name);

        // Check if this directory has an index.ts (is a module)
        const hasIndex = await fileExists(join(modulePath, "index.ts"));

        if (hasIndex) {
          // This is a module
          const dependencies = new Set<string>();

          // Check for browser/node/bun entry points
          const hasBrowser = await fileExists(
            join(modulePath, "index.browser.ts"),
          );
          const hasNative = await fileExists(
            join(modulePath, "index.native.ts"),
          );
          const hasBun = await fileExists(join(modulePath, "index.bun.ts"));
          const hasNode = await fileExists(join(modulePath, "index.node.ts"));
          const hasEdge = await fileExists(
            join(modulePath, "index.workerd.ts"),
          );

          // Get all .ts/.tsx files in this module
          const files = await getAllFiles(modulePath);

          for (const file of files) {
            // Test-only imports are not part of a published module graph.
            // Either separator: a Windows path has `\` (#Q3727).
            if (
              /\.spec\.(ts|tsx)$/.test(file) ||
              /[\\/]__tests__[\\/]/.test(file)
            )
              continue;
            const content = await readFile(file, "utf-8");
            detectEscapingImports(content, file, modulePath, moduleName);
            const deps = extractAlephaDependencies(content, packageName);
            for (const dep of deps) {
              if (dep.endsWith(".ts")) {
                throw new Error(
                  `Invalid dependency '${dep}' in module '${moduleName}'. Do not include file extensions in Alepha module imports.`,
                );
              }
              if (dep.includes("-")) {
                throw new Error(
                  `Invalid dependency '${dep}' in module '${moduleName}'. Use '/' instead of '-' in Alepha module imports.`,
                );
              }
              dependencies.add(dep);
            }
          }

          const module: Module = {
            name: moduleName,
            dependencies: Array.from(dependencies),
          };

          if (hasNative) module.native = true;
          if (hasEdge) module.workerd = true;
          if (hasBrowser) module.browser = true;
          if (hasBun) module.bun = true;
          if (hasNode) module.node = true;

          modules.push(module);
        } else {
          // No index.ts, check subdirectories for modules
          await scanDirectory(modulePath, moduleName);
        }
      }
    }
  }

  await scanDirectory(srcDir, "");

  // Check for circular dependencies
  detectCircularDependencies(modules);

  return modules;
}
