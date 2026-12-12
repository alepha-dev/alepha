import { Alepha } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { describe, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { ViteUtils } from "../services/ViteUtils.ts";
import { BuildClientTask } from "../tasks/BuildClientTask.ts";
import type { BuildTaskContext } from "../tasks/BuildTask.ts";

/**
 * Stands in for the real Vite so the task can be driven end-to-end without
 * running a bundler.
 */
class FakeViteUtils extends ViteUtils {
  public configs: any[] = [];

  public async importVite(): Promise<any> {
    return {
      build: async (config: any) => {
        this.configs.push(config);
      },
    };
  }

  public async importViteReact(): Promise<any> {
    return undefined;
  }

  public createTsconfigPathsPlugin(): any {
    return {};
  }

  public createSsrPreloadPlugin(): any {
    return {};
  }

  public generateIndexHtml(): string {
    return "<html></html>";
  }
}

describe("BuildClientTask", () => {
  const setup = () => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ViteUtils, use: FakeViteUtils });

    return {
      alepha,
      task: alepha.inject(BuildClientTask),
      fs: alepha.inject(MemoryFileSystemProvider),
      vite: alepha.inject(FakeViteUtils),
    };
  };

  const createContext = (
    output: { dist?: string; public?: string } | undefined,
  ): BuildTaskContext =>
    ({
      alepha: Alepha.create(),
      options: { output },
      run: (task: any) => task.handler(),
      root: "/project",
      entry: {},
      hasClient: true,
      flags: {},
    }) as unknown as BuildTaskContext;

  it("should clean up the index.html inside the configured output directory", async ({
    expect,
  }) => {
    // The cleanup was called with no argument and defaulted to a hardcoded
    // "dist/public", so any customised `output.dist` / `output.public` made
    // the whole build fail on a manifest that isn't there.
    const { task, fs } = setup();

    await fs.mkdir("build/static/node_modules/.alepha", { recursive: true });
    await fs.writeFile(
      "build/static/.vite/manifest.json",
      JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
    );
    await fs.writeFile(
      "build/static/node_modules/.alepha/index.html",
      "<html></html>",
    );

    await task.run(createContext({ dist: "build", public: "static" }));

    // The manifest names the entry where it ends up, not where Vite read it.
    expect(
      JSON.parse(fs.getFileContent("build/static/.vite/manifest.json") ?? "{}"),
    ).toEqual({ "index.html": { file: "e.js" } });
    expect(await fs.exists("build/static/index.html")).toBe(true);
  });

  it("should still default to dist/public when output is not configured", async ({
    expect,
  }) => {
    const { task, fs } = setup();

    await fs.mkdir("dist/public/node_modules/.alepha", { recursive: true });
    await fs.writeFile(
      "dist/public/.vite/manifest.json",
      JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
    );
    await fs.writeFile(
      "dist/public/node_modules/.alepha/index.html",
      "<html></html>",
    );

    await task.run(createContext(undefined));

    expect(await fs.exists("dist/public/index.html")).toBe(true);
  });

  it("should not force Vite's static-asset `publicDir` on the inline config, so the app's own vite.config.ts publicDir survives Vite's own file+inline merge", async ({
    expect,
  }) => {
    // Regression: this option used to be hardcoded to the literal "public"
    // on the inline config handed to Vite's `build()`. Vite merges the
    // caller's inline config OVER whatever it auto-loads from the app's own
    // vite.config.ts, so a hardcoded scalar here silently discarded an
    // app-configured `publicDir` (e.g. a monorepo app whose static assets
    // live in a sibling package) every single build. Leaving the key unset
    // lets Vite's real merge/default behavior decide: the app's configured
    // `publicDir` wins, and Vite's own "public" default applies only when
    // the app never configured one.
    const { task, fs, vite } = setup();

    await fs.mkdir("dist/public/node_modules/.alepha", { recursive: true });
    await fs.writeFile(
      "dist/public/.vite/manifest.json",
      JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
    );
    await fs.writeFile(
      "dist/public/node_modules/.alepha/index.html",
      "<html></html>",
    );

    await task.run(createContext(undefined));

    expect(vite.configs[0].publicDir).toBeUndefined();
  });

  describe("caller constants", () => {
    const seed = async (fs: MemoryFileSystemProvider) => {
      await fs.mkdir("dist/public/node_modules/.alepha", { recursive: true });
      await fs.writeFile(
        "dist/public/.vite/manifest.json",
        JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
      );
      await fs.writeFile(
        "dist/public/node_modules/.alepha/index.html",
        "<html></html>",
      );
    };

    it("adds the caller's constants to the client bundle's define", async ({
      expect,
    }) => {
      // The only channel from a build into browser code: `alepha.env` is
      // empty in the browser. `@alepha/capacitor` passes its public config
      // through here.
      const { task, fs, vite } = setup();
      await seed(fs);

      await task.run({
        ...createContext(undefined),
        define: { __APP_CONFIG__: '{"apiUrl":"https://api.test"}' },
      });

      expect(vite.configs[0].define.__APP_CONFIG__).toBe(
        '{"apiUrl":"https://api.test"}',
      );
    });

    it("hands Vite the same define as before when the caller adds none", async ({
      expect,
    }) => {
      // The same inline config is what keeps a plain `alepha build` producing
      // the bundle it always produced.
      const { task, fs, vite } = setup();
      await seed(fs);

      await task.run(createContext(undefined));

      expect(vite.configs[0].define).toEqual({
        "process.env.NODE_ENV": '"production"',
      });
    });
  });

  describe("Tailwind and vite.plugins from alepha.config.ts", () => {
    it("wires @tailwindcss/vite by default and includes extra vite.plugins", async ({
      expect,
    }) => {
      const { alepha, task, fs, vite } = setup();
      await fs.mkdir("dist/public/node_modules/.alepha", { recursive: true });
      await fs.writeFile(
        "dist/public/.vite/manifest.json",
        JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
      );
      await fs.writeFile(
        "dist/public/node_modules/.alepha/index.html",
        "<html></html>",
      );

      defineConfig({
        vite: { plugins: [{ name: "my-extra-plugin" }] },
      })(alepha);

      await task.run(createContext(undefined));

      const names = (vite.configs[0].plugins ?? []).map((p: any) => p?.name);
      expect(names).toContain("my-extra-plugin");
      expect(
        names.some((n: string) => n?.startsWith("@tailwindcss/vite")),
      ).toBe(true);
    });

    it("does not duplicate @tailwindcss/vite when alepha.config.ts already registers it", async ({
      expect,
    }) => {
      const { alepha, task, fs, vite } = setup();
      await fs.mkdir("dist/public/node_modules/.alepha", { recursive: true });
      await fs.writeFile(
        "dist/public/.vite/manifest.json",
        JSON.stringify({ "node_modules/.alepha/index.html": { file: "e.js" } }),
      );
      await fs.writeFile(
        "dist/public/node_modules/.alepha/index.html",
        "<html></html>",
      );

      defineConfig({
        vite: { plugins: [{ name: "@tailwindcss/vite:scan" }] },
      })(alepha);

      await task.run(createContext(undefined));

      const twPlugins = (vite.configs[0].plugins ?? []).filter((p: any) =>
        p?.name?.startsWith("@tailwindcss/vite"),
      );
      expect(twPlugins).toHaveLength(1);
    });

    it("does not duplicate @tailwindcss/vite when a project's own vite.config.ts already registers it", async ({
      expect,
    }) => {
      const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");

      const root = mkdtempSync(join(tmpdir(), "alepha-vite-dedup-"));
      try {
        writeFileSync(
          join(root, "package.json"),
          JSON.stringify({ name: "vite-dedup", type: "module" }),
        );
        writeFileSync(
          join(root, "vite.config.ts"),
          `export default { plugins: [{ name: "@tailwindcss/vite:scan" }] };\n`,
        );
        const alepha = Alepha.create();
        const viteUtils = alepha.inject(ViteUtils);
        const plugins = await viteUtils.resolveProjectVitePlugins({
          root,
          command: "build",
          mode: "production",
        });

        expect(
          plugins.some(
            (p: any) =>
              typeof p === "object" && p?.name?.startsWith("@tailwindcss/vite"),
          ),
        ).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
