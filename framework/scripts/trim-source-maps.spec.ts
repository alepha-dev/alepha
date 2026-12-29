import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, it } from "vitest";

import { trimSourceMaps } from "./trim-source-maps.ts";

/**
 * The published source maps (#Q6499), on a package of one module.
 */
describe("trimSourceMaps", () => {
  const roots: string[] = [];

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  const trim = async (map: object) => {
    const root = await mkdtemp(join(tmpdir(), "trim-source-maps-"));
    roots.push(root);
    const files: Record<string, string> = {
      "src/core/a.ts": "a",
      "src/core/b.ts": "b",
      "dist/core/index.js.map": JSON.stringify(map),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const trimmed = await trimSourceMaps(join(root, "dist"), join(root, "src"));
    const written = JSON.parse(
      await readFile(join(root, "dist/core/index.js.map"), "utf8"),
    );
    return { trimmed, written };
  };

  it("drops the text of the sources the package publishes", async ({
    expect,
  }) => {
    const { trimmed, written } = await trim({
      version: 3,
      sources: ["../../src/core/a.ts", "../../src/core/b.ts"],
      sourcesContent: ["a", "b"],
      mappings: "AAAA",
    });

    expect(trimmed).toBe(2);
    expect(written).toEqual({
      version: 3,
      sources: ["../../src/core/a.ts", "../../src/core/b.ts"],
      mappings: "AAAA",
    });
  });

  it("keeps the text of a bundled dependency, at its index", async ({
    expect,
  }) => {
    const { trimmed, written } = await trim({
      version: 3,
      sources: ["../../src/core/a.ts", "../../node_modules/dep/index.js"],
      sourcesContent: ["a", "dep"],
      mappings: "AAAA",
    });

    expect(trimmed).toBe(1);
    expect(written.sourcesContent).toEqual([null, "dep"]);
  });

  it("keeps the text of a source that is not on the disk", async ({
    expect,
  }) => {
    const { trimmed, written } = await trim({
      version: 3,
      sources: ["../../src/core/gone.ts"],
      sourcesContent: ["gone"],
      mappings: "AAAA",
    });

    expect(trimmed).toBe(0);
    expect(written.sourcesContent).toEqual(["gone"]);
  });
});
