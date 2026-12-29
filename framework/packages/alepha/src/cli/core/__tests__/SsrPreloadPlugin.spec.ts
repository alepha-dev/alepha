import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";

import { Alepha } from "alepha";
import { parseSync } from "vite";
import { describe, it } from "vitest";

import { ViteUtils } from "../services/ViteUtils.ts";

const ROOT = "/app";

/**
 * The files the fake resolver knows about, as Vite's own resolver would:
 * a source path resolves only if the file is really there, under the
 * extension it really has.
 */
const FILES = new Set([
  "/app/src/pages/Home.tsx",
  "/app/src/pages/Legacy.js",
  "/app/src/AppRouter.ts",
]);

/**
 * A stand-in for the slice of the Rollup/rolldown plugin context the preload
 * plugin uses: the same `parse` both Vite's dev container and rolldown expose,
 * and a `resolve` that answers from {@link FILES} instead of the filesystem.
 */
const context = () => ({
  parse: (code: string, options?: any) =>
    parseSync("file.tsx", code, options).program,
  resolve: async (source: string, importer: string) => {
    const base = resolve(dirname(importer), source);
    for (const candidate of [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      `${base}.jsx`,
      `${base}.js`,
    ]) {
      if (FILES.has(candidate)) return { id: candidate };
    }
    return null;
  },
  warn: () => {},
});

const keyOf = (relativePath: string) =>
  createHash("md5").update(relativePath).digest("hex").slice(0, 8);

const transform = async (
  code: string,
  id = "/app/src/AppRouter.ts",
  command: "serve" | "build" = "serve",
) => {
  const plugin = Alepha.create().inject(ViteUtils).createSsrPreloadPlugin();
  (plugin.configResolved as any)?.call(plugin, { root: ROOT, command });
  const handler: any = plugin.transform;
  return (await handler.call(context(), code, id)) as {
    code: string;
    map: unknown;
  } | null;
};

describe("SsrPreloadPlugin", () => {
  it("should inject the preload key of the resolved lazy import", async ({
    expect,
  }) => {
    const result = await transform(`
      const route = $page({
        path: "/",
        lazy: () => import("./pages/Home.tsx"),
      });
    `);

    expect(result).not.toBeNull();
    expect(result?.code).toContain(
      `[Symbol.for("alepha.page.preload")]: "${keyOf("src/pages/Home.tsx")}"`,
    );
  });

  // The plugin returns no sourcemap: it is right without one only as long as
  // no line moves.
  it("should keep every line in place", async ({ expect }) => {
    const source = `
      const first = $page({
        path: "/",
        lazy: () => import("./pages/Home.tsx"),
      });
      const second = $page({ lazy: () => import("./pages/Legacy.js") });
      const after = 1;
    `;
    const result = await transform(source);

    expect(result?.map).toBeNull();
    const before = source.split("\n");
    const after = result!.code.split("\n");
    expect(after).toHaveLength(before.length);
    // Only the two lines that received a key differ.
    expect(
      before.flatMap((line, index) => (line === after[index] ? [] : [index])),
    ).toEqual([3, 5]);
  });

  it("should ignore a $page written inside a JSDoc example", async ({
    expect,
  }) => {
    const result = await transform(`
      /**
       * @example
       * \`\`\`ts
       * $page({
       *   lazy: () => import("./pages/Ghost.tsx"),
       * });
       * \`\`\`
       */
      export const doc = 1;
    `);

    expect(result).toBeNull();
  });

  it("should not move the injection point when a string literal holds a brace", async ({
    expect,
  }) => {
    const result = await transform(`
      const route = $page({
        path: "/",
        meta: { title: "a } brace" },
        lazy: () => import("./pages/Home.tsx"),
      });
    `);

    const injected = `[Symbol.for("alepha.page.preload")]: "${keyOf("src/pages/Home.tsx")}"`;
    expect(result?.code).toContain(injected);
    // The key belongs to the $page object, not to the nested `meta` object.
    expect(result?.code).toContain(`a } brace" },`);
    expect(result?.code.indexOf(injected)).toBeGreaterThan(
      result!.code.indexOf(`import("./pages/Home.tsx")`),
    );
  });

  it("should keep the real extension of a lazily imported .js page", async ({
    expect,
  }) => {
    const result = await transform(`
      const route = $page({ lazy: () => import("./pages/Legacy.js") });
    `);

    expect(result?.code).toContain(`"${keyOf("src/pages/Legacy.js")}"`);
    expect(result?.code).not.toContain(`"${keyOf("src/pages/Legacy.ts")}"`);
  });

  it("should skip a lazy import that resolves to nothing", async ({
    expect,
  }) => {
    const result = await transform(`
      const route = $page({ lazy: () => import("./pages/Missing.tsx") });
    `);

    expect(result).toBeNull();
  });

  describe("a devOnly page", () => {
    const source = `
      const styleGuide = $page({
        path: "/style-guide",
        devOnly: true,
        lazy: () => import("./pages/Home.tsx"),
        loading: Spinner,
        overlay,
      });
    `;

    it("is stripped in a build, with no preload key", async ({ expect }) => {
      const result = await transform(source, undefined, "build");

      expect(result).not.toBeNull();
      const code = result?.code ?? "";
      expect(code).not.toContain("import(");
      expect(code).not.toContain("alepha.page.preload");
      expect(code).toContain("lazy: undefined");
      expect(code).toContain("loading: undefined");
      expect(code).toContain("overlay: undefined");
      expect(code).toContain('path: "/style-guide"');
      // Marked, so a built server run outside production drops it too.
      expect(code).toContain('[Symbol.for("alepha.page.stripped")]: true');
      // Still valid JavaScript.
      expect(() => parseSync("file.ts", code)).not.toThrow();
      expect(parseSync("file.ts", code).errors).toEqual([]);
    });

    it("is left untouched by alepha dev", async ({ expect }) => {
      const result = await transform(source);

      expect(result?.code).toContain('import("./pages/Home.tsx")');
      expect(result?.code).toContain(
        `[Symbol.for("alepha.page.preload")]: "${keyOf("src/pages/Home.tsx")}"`,
      );
    });

    it("strips a page with a component and no lazy", async ({ expect }) => {
      const result = await transform(
        `const p = $page({ devOnly: true, component: StyleGuide });`,
        undefined,
        "build",
      );

      expect(result?.code).toContain("component: undefined");
      expect(result?.code).not.toContain("StyleGuide");
    });

    it("keeps every line in place when a stripped property spans several", async ({
      expect,
    }) => {
      const multiline = `
        const styleGuide = $page({
          devOnly: true,
          loading: () => {
            return Spinner;
          },
          path: "/style-guide",
          lazy: () =>
            import(
              "./pages/Home.tsx"
            ),
        });
        const after = 1;
      `;
      const result = await transform(multiline, undefined, "build");

      const code = result?.code ?? "";
      expect(parseSync("file.ts", code).errors).toEqual([]);
      expect(code).not.toContain("import(");
      expect(code).not.toContain("Spinner");
      const lineOf = (text: string, needle: string) =>
        text.split("\n").findIndex((line) => line.includes(needle));
      for (const needle of ['path: "/style-guide"', "const after"]) {
        expect(lineOf(code, needle)).toBe(lineOf(multiline, needle));
      }
    });

    it("strips a property holding another $page", async ({ expect }) => {
      const result = await transform(
        `const p = $page({
          devOnly: true,
          component: wrap($page({ lazy: () => import("./pages/Home.tsx") })),
          path: "/style-guide",
        });`,
        undefined,
        "build",
      );

      const code = result?.code ?? "";
      expect(parseSync("file.ts", code).errors).toEqual([]);
      expect(code).toContain("component: undefined,");
      expect(code).toContain('path: "/style-guide"');
      expect(code).not.toContain("import(");
    });

    it("keeps the code of a computed devOnly", async ({ expect }) => {
      const result = await transform(
        `const p = $page({ devOnly: isDev, lazy: () => import("./pages/Home.tsx") });`,
        undefined,
        "build",
      );

      expect(result?.code).toContain('import("./pages/Home.tsx")');
      expect(result?.code).toContain("alepha.page.preload");
    });
  });
});
