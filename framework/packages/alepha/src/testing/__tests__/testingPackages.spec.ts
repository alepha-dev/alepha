import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The build bundles a package `alepha` only lists in its devDependencies. For
 * the helpers of `alepha/testing` that is a second copy of the app's own test
 * library: `renderWithAlepha` once held a React Testing Library of its own,
 * and the app's `cleanup()` removed nothing it had rendered (#Q6614).
 */
describe("alepha/testing", () => {
  const root = join(import.meta.dirname, "..", "..", "..");

  const importedPackages = async (): Promise<string[]> => {
    const folder = join(root, "src", "testing");
    const files = (await readdir(folder, { recursive: true })).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes("__tests__"),
    );
    const names = new Set<string>();
    for (const file of files) {
      const source = (await readFile(join(folder, file), "utf-8")).replace(
        /\/\*[\s\S]*?\*\//g,
        "",
      );
      const imports = source.matchAll(
        /(?:^(?:import|export)\s(?!type\s)[^;]*?from\s*|import\()"([^".][^"]*)"/gm,
      );
      for (const [, specifier] of imports) {
        const parts = specifier.split("/");
        names.add(parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/"));
      }
    }
    return [...names].filter((name) => !name.startsWith("node:"));
  };

  it("imports only packages an app installs, so the build bundles none", async () => {
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf-8"));
    const installed = new Set([
      "alepha",
      // Linked into the app by the CLI, and kept external by the build.
      "vitest",
      // Vendored on purpose: `VENDORED` in scripts/build-package.ts.
      "jose",
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ]);

    const imported = await importedPackages();
    expect(imported).toContain("@testing-library/react");
    expect(imported.filter((name) => !installed.has(name))).toEqual([]);
  });
});
