#! /usr/bin/env node
/**
 * Write `packages/alepha/assets/tools.json` and `tools-lock.json`: the exact
 * versions of the build tools `alepha` installs once per machine, and the npm
 * lockfile that install follows (#Q6498).
 *
 * The versions are the ones installed in this repository, so what an app gets
 * is what the framework was tested with. Run it after upgrading one of the
 * tools; `SharedTools.spec.ts` fails until it has been.
 *
 * Neither file is named `package.json` or `package-lock.json`: Yarn would
 * adopt the first as a workspace.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOOLS = [
  "@playwright/test",
  "@tailwindcss/vite",
  "@vitejs/plugin-react",
  "@vitest/coverage-v8",
  "oxfmt",
  "oxlint",
  "tsrs",
  "vite",
  "vitest",
];

const framework = join(import.meta.dirname, "..");
const assets = join(framework, "packages/alepha/assets");
const require = createRequire(join(framework, "package.json"));

const installedVersion = (name: string): string => {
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

const manifest = {
  name: "alepha-tools",
  private: true,
  dependencies: Object.fromEntries(
    TOOLS.map((name) => [name, installedVersion(name)]),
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
  writeFileSync(join(assets, "tools.json"), content);
  writeFileSync(
    join(assets, "tools-lock.json"),
    readFileSync(join(dir, "package-lock.json"), "utf8"),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
