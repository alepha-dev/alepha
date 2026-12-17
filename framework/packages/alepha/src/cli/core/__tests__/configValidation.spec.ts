import { Alepha, AlephaError, z } from "alepha";
import { describe, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { StrictConfigSchema } from "../../config/StrictConfigSchema.ts";
import { buildOptions } from "../atoms/buildOptions.ts";
import { checkOptions } from "../atoms/checkOptions.ts";
import { configuredDialects, dbOptions } from "../atoms/dbOptions.ts";
import { fmtOptions } from "../atoms/fmtOptions.ts";
import { imageOptions } from "../atoms/imageOptions.ts";
import { lintOptions } from "../atoms/lintOptions.ts";
import { testOptions } from "../atoms/testOptions.ts";
import { viteOptions } from "../atoms/viteOptions.ts";
import { AlephaCliExtensionProvider } from "../providers/AlephaCliExtensionProvider.ts";

class TestExtensionProvider extends AlephaCliExtensionProvider {
  public apply = (value: unknown) =>
    this.applyExtension(value, "alepha.config.ts");
}

describe("CLI config validation", () => {
  for (const [input, path] of [
    [{ typo: true }, "typo"],
    [{ build: { output: { dockr: true } } }, "build.output.dockr"],
    [{ image: { labels: { src: "url" } } }, "image.labels.src"],
    [{ desktop: { window: { widht: 800 } } }, "desktop.window.widht"],
  ] as const) {
    it(`refuses an unknown key before applying config: ${path}`, ({
      expect,
    }) => {
      expect(() => defineConfig(input as never)).toThrow(AlephaError);
      expect(() => defineConfig(input as never)).toThrow(path);
    });
  }

  for (const [input, path, replacement] of [
    [{ build: { docker: {} } }, "build.docker", "top-level image"],
    [{ build: { target: "node" } }, "build.target", "alepha build --runtime"],
    [{ image: { image: { tag: "app" } } }, "image.image", "flat image"],
    [{ services: [] }, "services", "plugins"],
    [{ build: { runtimes: ["node"] } }, "build.runtimes", "build.runtime"],
  ] as const) {
    it(`names the replacement for retired ${path}`, ({ expect }) => {
      expect(() => defineConfig(input as never)).toThrow(
        `${path} was removed; use ${replacement}`,
      );
    });
  }

  it("accepts current config, service factories, and open Cloudflare config", ({
    expect,
  }) => {
    class Plugin {}
    const configure = defineConfig({
      plugins: [Plugin, () => new Plugin()],
      build: {
        runtime: ["node", "workerd"],
        output: { dist: "release" },
        cloudflare: { config: { assets: { not_found_handling: "404-page" } } },
      },
      image: {
        tag: "app",
        args: ["--build-arg", "TITLE=My app"],
        labels: { title: "App" },
      },
    });
    expect(typeof configure).toBe("function");
    const alepha = Alepha.create();
    defineConfig({ build: { output: { dist: "release" } } })(alepha);
    expect(alepha.get(buildOptions).output?.dist).toBe("release");
    // Programmatic atom use keeps its existing unknown-key stripping.
    expect(buildOptions.schema.safeParse({ unknown: true }).success).toBe(true);
  });

  it("preserves validation through arrays, unions, optional fields and defaults", ({
    expect,
  }) => {
    const schema = StrictConfigSchema.from(
      z.object({
        entries: z
          .array(
            z.union([
              z.object({ name: z.string().default("entry") }),
              z.string(),
            ]),
          )
          .optional(),
      }),
    );
    expect(schema.parse({ entries: [{}] })).toEqual({
      entries: [{ name: "entry" }],
    });
    expect(schema.safeParse({ entries: [{ unknown: true }] }).success).toBe(
      false,
    );
  });

  describe("check", () => {
    for (const [input, path] of [
      [{ check: { rule: {} } }, "check.rule"],
      [{ check: { rules: { "no-date-now": "warn" } } }, "check.rules"],
      [{ check: true }, "check"],
      [{ check: { ignore: "src/legacy/**" } }, "check.ignore"],
    ] as const) {
      it(`refuses a wrong shape: ${JSON.stringify(input)}`, ({ expect }) => {
        expect(() => defineConfig(input as never)).toThrow(path);
      });
    }

    it("writes rules and ignore to the atom, and check: false disables the verify step", ({
      expect,
    }) => {
      const on = Alepha.create();
      defineConfig({
        check: { rules: { "no-date-now": "off" }, ignore: ["src/legacy/**"] },
      })(on);
      expect(on.get(checkOptions)).toEqual({
        enabled: true,
        rules: { "no-date-now": "off" },
        ignore: ["src/legacy/**"],
      });

      const off = Alepha.create();
      defineConfig({ check: false })(off);
      expect(off.get(checkOptions).enabled).toBe(false);

      // An unknown rule id is the runner's to refuse: the config cannot see
      // the registry.
      expect(() =>
        defineConfig({ check: { rules: { "no-such-rule": "off" } } }),
      ).not.toThrow();
    });
  });

  describe("lint and fmt", () => {
    for (const [input, path] of [
      [{ lint: "strict" }, "lint"],
      [{ lint: [] }, "lint"],
      [{ fmt: 100 }, "fmt"],
      [{ fmt: [] }, "fmt"],
    ] as const) {
      it(`refuses a non-object value: ${JSON.stringify(input)}`, ({
        expect,
      }) => {
        expect(() => defineConfig(input as never)).toThrow(path);
      });
    }

    it("stores lint and fmt overrides in their atoms", ({ expect }) => {
      const alepha = Alepha.create();
      defineConfig({
        lint: { rules: { "no-console": "error" } },
        fmt: { printWidth: 100 },
      })(alepha);

      expect(alepha.get(lintOptions)).toEqual({
        rules: { "no-console": "error" },
      });
      expect(alepha.get(fmtOptions)).toEqual({ printWidth: 100 });
    });
  });

  describe("db", () => {
    for (const [input, path] of [
      [{ db: { dialects: [] } }, "db.dialects"],
      [{ db: { dialects: ["mysql"] } }, "db.dialects"],
      [{ db: { dialect: ["sqlite"] } }, "db.dialect"],
    ] as const) {
      it(`refuses a wrong shape: ${JSON.stringify(input)}`, ({ expect }) => {
        expect(() => defineConfig(input as never)).toThrow(path);
      });
    }

    it("stores db.dialects, and keeps both when it is absent", ({ expect }) => {
      const declared = Alepha.create();
      defineConfig({ db: { dialects: ["postgres", "postgres"] } })(declared);
      expect(configuredDialects(declared.get(dbOptions))).toEqual(["postgres"]);

      const silent = Alepha.create();
      defineConfig({})(silent);
      expect(configuredDialects(silent.get(dbOptions))).toEqual([
        "sqlite",
        "postgres",
      ]);
    });
  });

  describe("vite and test", () => {
    for (const [input, path] of [
      [{ vite: { unknown: true } }, "vite.unknown"],
      [{ vite: { plugins: "not-an-array" } }, "vite.plugins"],
      [{ test: "bad" }, "test"],
      [{ test: [] }, "test"],
    ] as const) {
      it(`refuses a wrong shape: ${JSON.stringify(input)}`, ({ expect }) => {
        expect(() => defineConfig(input as never)).toThrow(path);
      });
    }

    it("stores vite.plugins and test in their atoms and attaches the validated config symbol", ({
      expect,
    }) => {
      const plugin = { name: "custom" };
      const configure = defineConfig({
        vite: { plugins: [plugin] },
        test: { globals: true, env: { FOO: "bar" } },
      });

      const attached = (configure as any)[Symbol.for("alepha.cli.config")];
      expect(attached.vite).toEqual({ plugins: [plugin] });
      expect(attached.test).toEqual({ globals: true, env: { FOO: "bar" } });

      const alepha = Alepha.create();
      configure(alepha);
      expect(alepha.get(viteOptions)).toEqual({ plugins: [plugin] });
      expect(alepha.get(testOptions)).toEqual({
        globals: true,
        env: { FOO: "bar" },
      });
    });
  });

  describe("image.run", () => {
    it("accepts non-empty command strings and stores them in imageOptions", ({
      expect,
    }) => {
      const alepha = Alepha.create();
      defineConfig({
        image: { run: ["apk add --no-cache git", "apk add --no-cache curl"] },
      })(alepha);
      expect(alepha.get(imageOptions).run).toEqual([
        "apk add --no-cache git",
        "apk add --no-cache curl",
      ]);
    });

    it("refuses empty, whitespace-only, multiline, or non-array values", ({
      expect,
    }) => {
      expect(() => defineConfig({ image: { run: [""] } })).toThrow(AlephaError);
      expect(() => defineConfig({ image: { run: ["   "] } })).toThrow(
        AlephaError,
      );
      expect(() =>
        defineConfig({ image: { run: ["apk add git\nRUN echo oops"] } }),
      ).toThrow(AlephaError);
      expect(() =>
        defineConfig({ image: { run: "apk add git" } as never }),
      ).toThrow("image.run");
    });
  });

  it("refuses a non-function default export and names defineConfig", ({
    expect,
  }) => {
    const provider = Alepha.create().inject(TestExtensionProvider);
    expect(() => provider.apply({ build: {} })).toThrow("defineConfig");
    expect(() => provider.apply(undefined)).toThrow(AlephaError);
    expect(() => provider.apply(() => ({}))).not.toThrow();
  });
});
