#! /usr/bin/env node
/**
 * Write the tools `alepha` installs once per machine, one set per `toolchain`:
 * `packages/alepha/assets/tools.json` and `tools-lock.json` for `node`,
 * `tools-bun.json` and `tools-bun-lock.json` for `bun`. The first of each pair
 * holds the exact versions, the second is the npm lockfile that install follows
 * (#Q6498, #Q6714).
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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const SETS: Record<string, { file: string; tools: string[] }> = {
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
  bun: { file: "tools-bun", tools: [...SHARED, "bun"] },
};

const framework = join(import.meta.dirname, "..");
const assets = join(framework, "packages/alepha/assets");
const require = createRequire(join(framework, "package.json"));

const versionOf = (name: string): string => {
  if (name === "bun") {
    return BUN;
  }
  for (const dir of require.resolve.paths(name) ?? []) {
    try {
      return JSON.parse(readFileSync(join(dir, name, "package.json"), "utf8"))
        .version;
    } catch {
      // not in this node_modules
    }
  }
  throw new Error(`${name} is not installed`);
};

const lock = ({ file, tools }: { file: string; tools: string[] }): void => {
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
