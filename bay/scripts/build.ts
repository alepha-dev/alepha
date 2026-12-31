/**
 * Builds `dist/bay.js`, the one file `@alepha/bay` publishes, and refuses a
 * bundle that breaks one of its three promises:
 *
 * 1. **No server code.** Bay talks to Lore through `$client<T>` with
 *    `import type` only. An input under a Lore package's `src/api/` means a
 *    value import slipped in, and with it the server and its ORM.
 * 2. **No database driver or ORM.** Nothing on a machine needs one: Bay
 *    reads SQLite through `bun:sqlite`, which is Bun's, not a package.
 * 3. **Small.** Bay is about 1 MB; the budget is 3 MB unpacked. Past that,
 *    something heavy came in by accident.
 *
 * `--metafile <path>` also writes the metafile, to look at what is inside.
 * `--version <x.y.z>` builds a Bay that answers that version (the release
 * sets it in package.json on the runner instead), and `--outdir <dir>`
 * writes it elsewhere than `dist/`: the end-to-end suite builds several.
 */
import { chmod, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

const root = join(import.meta.dir, "..");
const flag = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const out = flag("--outdir") ?? join(root, "dist");
const version = flag("--version");
const BUDGET = 3 * 1024 * 1024;

/** Packages a machine never needs, matched on their node_modules name. */
export const FORBIDDEN_PACKAGES = [
  "drizzle-orm",
  "drizzle-kit",
  "postgres",
  "pg",
  "better-sqlite3",
  "@libsql/client",
  "mysql2",
  "@electric-sql/pglite",
  "@redis/client",
  "@cloudflare/workers-types",
  "miniflare",
  "wrangler",
  // Only the references our own code is compared with, in its specs.
  "cron-schedule",
  "re2js",
  // The reference of the specs: Bay has its own age code (#Q6383).
  "age-encryption",
];

/**
 * Why an input may not be in the bundle, or undefined when it may.
 */
export function forbiddenInput(input: string): string | undefined {
  const path = input.split(sep).join("/");
  if (/(^|\/)lore\/packages\/[^/]+(\/[^/]+)?\/src\/api\//.test(path)) {
    return "Lore server code (a value import from an api module; use import type)";
  }
  if (/(^|\/)framework\/packages\/alepha\/src\/orm\//.test(path)) {
    return "the Alepha ORM";
  }
  const modules = path.lastIndexOf("node_modules/");
  if (modules >= 0) {
    const rest = path.slice(modules + "node_modules/".length).split("/");
    const name = rest[0]?.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
    if (name && FORBIDDEN_PACKAGES.includes(name)) {
      return `the package ${name}`;
    }
  }
  return undefined;
}

/**
 * Leaves `import("@redis/client")` out of the bundle. `alepha/server` reaches
 * `alepha/redis` through its cache, and on Bun that module imports the package
 * when a first parameterized topic is subscribed to (#Q6736): Bay has none, so
 * the import never runs. A static import is not left out, and is refused below.
 */
export const lazyRedisClient: Bun.BunPlugin = {
  name: "bay-lazy-redis-client",
  setup(build) {
    build.onResolve({ filter: /^@redis\/client$/ }, (args) =>
      args.kind === "dynamic-import"
        ? { path: args.path, external: true }
        : undefined,
    );
  },
};

if (import.meta.main) {
  const metafileArg = process.argv.indexOf("--metafile");
  await rm(out, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(root, "src/bin/bay.ts")],
    target: "bun",
    outdir: out,
    naming: "bay.js",
    minify: { syntax: true, whitespace: true, identifiers: false },
    metafile: true,
    plugins: [
      lazyRedisClient,
      ...(version
        ? [
            {
              name: "bay-version",
              setup(build: Bun.PluginBuilder) {
                const manifest = join(root, "package.json");
                build.onLoad({ filter: /package\.json$/ }, async (args) => {
                  if (args.path !== manifest) return undefined;
                  const pkg = JSON.parse(await Bun.file(manifest).text());
                  return {
                    contents: JSON.stringify({ ...pkg, version }),
                    loader: "json" as const,
                  };
                });
              },
            },
          ]
        : []),
    ],
  });
  if (!result.success) {
    for (const log of result.logs) {
      console.error(log);
    }
    process.exit(1);
  }

  const metafile = result.metafile as { inputs: Record<string, unknown> };
  if (metafileArg > 0 && process.argv[metafileArg + 1]) {
    const target = process.argv[metafileArg + 1] as string;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(metafile, null, 2));
  }

  const refused = Object.keys(metafile.inputs)
    .map((input) => ({ input, why: forbiddenInput(input) }))
    .filter((it) => it.why);
  if (refused.length > 0) {
    console.error("dist/bay.js would bundle what a machine must never run:");
    for (const { input, why } of refused) {
      console.error(`  ${relative(root, input)}: ${why}`);
    }
    process.exit(1);
  }

  const file = join(out, "bay.js");
  const { size } = await stat(file);
  if (size > BUDGET) {
    console.error(
      `dist/bay.js is ${(size / 1024 / 1024).toFixed(2)} MB, over the 3 MB budget`,
    );
    process.exit(1);
  }
  await chmod(file, 0o755);
  console.log(
    `dist/bay.js ${(size / 1024).toFixed(0)} KB, ${Object.keys(metafile.inputs).length} inputs, none forbidden`,
  );
}
