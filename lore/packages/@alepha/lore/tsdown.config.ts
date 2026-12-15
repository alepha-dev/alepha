import { defineConfig } from "tsdown";

/**
 * `@alepha/lore` is the one package with two independent halves, so it builds
 * from its own config instead of the shared root one.
 *
 * The root config knows a single shape: `src/index.ts`, plus `src/index.browser.ts`
 * when it exists. This package publishes `./sigil` and `./cli`, which no host
 * ever installs for the same reason: a browser app pulls the reporter, a CI
 * runner pulls the command. Each subpath therefore gets its own build, and the
 * output mirrors `src/` so `dist/sigil/index.js` and `dist/cli/index.js` line
 * up with what `publishConfig.exports` promises.
 *
 * ⚠️ `package.json` builds it with `tsdown --concurrency 2`. tsdown builds every
 * entry of this array at once, and each entry with `dts` runs its own `tsc`
 * for the declarations, about 2 GB each: eight of them beside `apps/lore`'s
 * build peaked at 16.7 GB, the whole memory of a CI runner, which froze it
 * until the job's timeout with no log (#Q4789). Two at a time peak at 4.6 GB
 * and take as long.
 *
 * `fixedExtension: false` on every entry: the exports map names `.js`, and a
 * `.mjs` output resolves to nothing.
 */

// zod is a runtime dependency, never bundled. Its `v4/locales/*.d.cts` type
// files use CommonJS dts syntax that rolldown-plugin-dts cannot bundle, so it
// must be external for both the JS bundle (`neverBundle`) and the .d.ts bundle
// (`dts.neverBundle`, which tsdown externalizes separately).
const zod = /^zod(\/|$)/;
const deps = { neverBundle: [zod], dts: { neverBundle: [zod] } };

export default defineConfig([
  {
    entry: "src/sigil/index.ts",
    format: ["esm"],
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/sigil",
    dts: true,
    deps,
  },
  {
    entry: "src/sigil/index.browser.ts",
    platform: "browser",
    sourcemap: true,
    fixedExtension: false,
    dts: false,
    outDir: "dist/sigil",
  },
  // Persona sign-in (#E186): a server entry with its route, and a browser
  // entry with the shared schemas only, like `./sigil`.
  {
    entry: "src/personas/index.ts",
    format: ["esm"],
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/personas",
    dts: true,
    deps,
  },
  {
    entry: "src/personas/index.browser.ts",
    platform: "browser",
    sourcemap: true,
    fixedExtension: false,
    dts: false,
    outDir: "dist/personas",
  },
  // The login page cards (#Q4600): their own subpath, the one that imports
  // `@alepha/ui`, an optional peer.
  {
    entry: "src/personas/cards/index.ts",
    format: ["esm"],
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/personas/cards",
    dts: true,
    deps,
  },
  {
    entry: "src/personas/cards/index.browser.ts",
    platform: "browser",
    sourcemap: true,
    fixedExtension: false,
    dts: false,
    outDir: "dist/personas/cards",
  },
  {
    entry: "src/cli/index.ts",
    format: ["esm"],
    platform: "node",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/cli",
    dts: true,
    deps,
  },
  // The programmatic client. ⚠️ `platform: "neutral"`, not `"node"`: it holds
  // no filesystem, no token store and no `node:` import, so a Cloudflare
  // Worker can import it - which is where an app that provisions a copy per
  // tenant is most likely to run. Building it for node would let the first
  // node-only import in slip past this config into somebody's Worker bundle.
  {
    entry: "src/client/index.ts",
    format: ["esm"],
    platform: "neutral",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/client",
    dts: true,
    deps,
  },
  // CSV in and out of a table folio, shared by Lore and the CLI. Imports
  // nothing, so it runs in a browser, Node and a Worker alike.
  {
    entry: "src/csv/index.ts",
    format: ["esm"],
    platform: "neutral",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/csv",
    dts: true,
    deps,
  },
  // What an agent's local session log says it cost (#E212), shared by the
  // CLI and Bay. Imports nothing, like `./csv`.
  {
    entry: "src/usage/index.ts",
    format: ["esm"],
    platform: "neutral",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/usage",
    dts: true,
    deps,
  },
  // The Playwright reporter (#E153): plain `fetch`, Playwright's types only.
  {
    entry: "src/playwright/index.ts",
    format: ["esm"],
    platform: "node",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/playwright",
    dts: true,
    deps: {
      neverBundle: [zod, /^@playwright\//],
      dts: { neverBundle: [zod, /^@playwright\//] },
    },
  },
  // The `loginAs` fixture (#Q4602): its own entry, since it imports
  // `@playwright/test` at run time where the reporter needs its types alone.
  {
    entry: "src/playwright/fixtures/index.ts",
    format: ["esm"],
    platform: "node",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/playwright/fixtures",
    dts: true,
    deps: {
      neverBundle: [zod, /^@playwright\//],
      dts: { neverBundle: [zod, /^@playwright\//] },
    },
  },
  // The `lore` binary. `dts: false` is load-bearing rather than an
  // optimisation: a bin has no consumers, so its types are dead weight, and
  // emitting them hands `scripts/check-dts.ts` a new `.d.ts` to walk for the
  // private `@lore/*` packages it exists to keep out of `dist`.
  //
  // ⚠️ It INLINES `alepha` (and zod with it), unlike every other entry. The
  // subpaths above run inside a host app and must use its `alepha`, so it is
  // an optional peer; a global install has no host, so the bin carries its own
  // and runs whatever `alepha` the machine has, or none. `scripts/check-bin.ts`
  // refuses a build whose bin imports anything but `node:` builtins.
  {
    entry: "src/bin/index.ts",
    format: ["esm"],
    platform: "node",
    sourcemap: true,
    fixedExtension: false,
    outDir: "dist/bin",
    dts: false,
    deps: { alwaysBundle: [/^alepha(\/|$)/, zod, /^@alepha\/lore(\/|$)/] },
  },
]);
