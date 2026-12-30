import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, it } from "vitest";

import { findUnresolvedNames, restoreKindImports } from "./check-dts.ts";

/**
 * The published declarations' check (#Q6090), on a package of two files.
 */
describe("check-dts", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  const pack = async (files: Record<string, string>): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "check-dts-"));
    roots.push(root);
    const all: Record<string, string> = {
      "package.json": JSON.stringify({
        name: "alepha",
        publishConfig: {
          exports: { "./internal": { types: "./dist/internal/index.d.ts" } },
        },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution: "bundler",
          target: "esnext",
          strict: true,
          allowImportingTsExtensions: true,
          types: [],
        },
      }),
      "dist/internal/index.d.ts": "export declare const KIND: unique symbol;\n",
      ...files,
    };
    for (const [path, content] of Object.entries(all)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    return root;
  };

  // What TypeScript 7 emits for `$action[KIND] = ActionPrimitive`.
  const action = [
    "export declare const $action: {",
    "    (): void;",
    "    [KIND]: typeof ActionPrimitive;",
    "};",
    "export declare class ActionPrimitive {",
    "}",
    "//# sourceMappingURL=$action.d.ts.map",
  ].join("\n");

  it("finds the name a declaration does not import", async ({ expect }) => {
    const root = await pack({ "dist/$action.d.ts": action });
    const unresolved = await findUnresolvedNames(root);
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]).toContain("$action.d.ts(3,6)");
    expect(unresolved[0]).toContain("'KIND'");
  });

  it("restores the import of KIND, once, and keeps the lines above it", async ({
    expect,
  }) => {
    const root = await pack({ "dist/$action.d.ts": action });
    const dist = join(root, "dist");
    expect(await restoreKindImports(dist)).toBe(1);
    expect(await restoreKindImports(dist)).toBe(0);
    const lines = (await readFile(join(dist, "$action.d.ts"), "utf8")).split(
      "\n",
    );
    expect(lines.slice(0, 6)).toEqual(action.split("\n").slice(0, 6));
    expect(lines.slice(6)).toEqual([
      'import { KIND } from "alepha/internal";',
      "//# sourceMappingURL=$action.d.ts.map",
    ]);
    expect(await findUnresolvedNames(root)).toEqual([]);
  });

  it("finds an import of a name its module does not export", async ({
    expect,
  }) => {
    const root = await pack({
      "dist/a.d.ts":
        'import type { Gone } from "alepha/internal";\nexport type A = Gone;\n',
    });
    expect((await findUnresolvedNames(root))[0]).toContain("'Gone'");
  });

  // What the declaration bundler writes for `React.JSX.Element` when it bundles
  // React's types instead of leaving them external (#Q6611).
  it("finds a declaration that is not valid TypeScript", async ({ expect }) => {
    const root = await pack({
      "dist/a.d.ts": "export declare const A: () => (void 0).Element;\n",
    });
    expect((await findUnresolvedNames(root))[0]).toContain("a.d.ts(1,");
  });

  it("refuses a package with nothing built", async ({ expect }) => {
    const root = await pack({});
    await rm(join(root, "dist"), { recursive: true });
    await expect(findUnresolvedNames(root)).rejects.toThrow("Build first");
  });
});
