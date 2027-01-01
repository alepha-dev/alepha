#! /usr/bin/env node
/**
 * Write the tools `alepha` installs once per machine, one set per `toolchain`:
 * `packages/alepha/assets/tools.json` and `tools-lock.json` for `node`,
 * `tools-bun.json` and `tools-bun-lock.json` for `bun`. The first of each pair
 * holds the exact versions, the second is the npm lockfile that install follows
 * (#Q6498, #Q6714). `bun` also gets the declarations of oxlint and oxfmt, in
 * `packages/alepha/assets/types`.
 *
 * The versions are the ones installed in this repository, so what an app gets
 * is what the framework was tested with, except Bun's: see `BUN`. Run it after
 * upgrading one of the tools; `SharedTools.spec.ts` fails until it has been.
 *
 *     node scripts/lock-tools.ts        # both sets
 *     node scripts/lock-tools.ts bun    # one of them
 *
 * No file is named `package.json` or `package-lock.json`: Yarn would
 * adopt the first as a workspace.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The Bun of `toolchain: "bun"`. Not read from this repository, which does not
 * depend on it: a `bun` in `node_modules/.bin` would come ahead of the version
 * Bay is pinned to.
 */
const BUN = "1.5.0";

const SHARED = [
  "@playwright/test",
  "@tailwindcss/vite",
  "@vitejs/plugin-react",
  "vite",
];

/**
 * One set of tools.
 */
interface ToolSet {
  file: string;
  tools: string[];
  /**
   * Packages whose types an app needs and whose code it does not: their
   * declarations are copied into `assets/types`, at the version of this
   * repository (#Q6716).
   */
  types?: string[];
}

const SETS: Record<string, ToolSet> = {
  node: {
    file: "tools",
    tools: [
      ...SHARED,
      "@vitest/coverage-v8",
      "oxfmt",
      "oxlint",
      "tsrs",
      "vitest",
    ],
  },
  bun: {
    file: "tools-bun",
    // `bun-types` declares what `"vitest"` exports under `bun test`.
    // `oxc-parser` reads what Bun's bundler exposes no syntax tree of.
    tools: [...SHARED, "bun", "bun-types", "oxc-parser"],
    types: ["oxfmt", "oxlint"],
  },
};

const framework = join(import.meta.dirname, "..");
const assets = join(framework, "packages/alepha/assets");
const require = createRequire(join(framework, "package.json"));

const packageOf = (name: string): { dir: string; version: string } => {
  for (const it of require.resolve.paths(name) ?? []) {
    const dir = join(it, name);
    try {
      const { version } = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf8"),
      );
      return { dir, version };
    } catch {
      // not in this node_modules
    }
  }
  throw new Error(`${name} is not installed`);
};

const versionOf = (name: string): string =>
  name === "bun" || name === "bun-types" ? BUN : packageOf(name).version;

/**
 * Copied byte for byte, licence included: `alepha.config.ts` names the types of
 * their main entry, which imports nothing.
 */
const copyTypes = (name: string): void => {
  const { dir } = packageOf(name);
  const to = join(assets, "types", name);
  mkdirSync(to, { recursive: true });
  copyFileSync(join(dir, "dist/index.d.ts"), join(to, "index.d.ts"));
  copyFileSync(join(dir, "LICENSE"), join(to, "LICENSE"));
};

const lock = ({ file, tools, types = [] }: ToolSet): void => {
  for (const name of types) {
    copyTypes(name);
  }

  const manifest = {
    name: "alepha-tools",
    private: true,
    dependencies: Object.fromEntries(
      [...tools].sort().map((name) => [name, versionOf(name)]),
    ),
  };

  const dir = mkdtempSync(join(tmpdir(), "alepha-tools-"));
  try {
    const content = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(join(dir, "package.json"), content);
    execFileSync(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit"],
      { cwd: dir, stdio: "inherit" },
    );
    writeFileSync(join(assets, `${file}.json`), content);
    writeFileSync(
      join(assets, `${file}-lock.json`),
      readFileSync(join(dir, "package-lock.json"), "utf8"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const names = process.argv.length > 2 ? process.argv.slice(2) : ["node", "bun"];
for (const name of names) {
  if (!SETS[name]) {
    throw new Error(`Unknown toolchain "${name}": node or bun`);
  }
  lock(SETS[name]);
}
