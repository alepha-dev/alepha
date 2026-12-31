import { Alepha, type State } from "alepha";
import { CliProvider } from "alepha/command";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  NodeFileSystemProvider,
  NodeShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { LintCommand } from "../commands/lint.ts";
import { AlephaCliUtils } from "../services/AlephaCliUtils.ts";
import { OxcConfigService } from "../services/OxcConfigService.ts";

class DeterministicOxcConfigService extends OxcConfigService {
  protected override tempConfigFileName(kind: "oxlint" | "oxfmt"): string {
    return `.alepha-${kind}.test.json`;
  }
}

describe("alepha lint", () => {
  const createTestEnv = (logLevel = "silent") => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: logLevel } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });

    return {
      alepha,
      fs: alepha.inject(MemoryFileSystemProvider),
      shell: alepha.inject(MemoryShellProvider),
      cli: alepha.inject(CliProvider),
      cmd: alepha.inject(LintCommand),
      logs: alepha.inject(MemoryDestinationProvider),
      oxcConfig: alepha.inject(OxcConfigService),
    };
  };

  it("should run oxlint first, then oxfmt, both with a config relative to the root and --disable-nested-config", async () => {
    const { fs, shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.lint, { root: "/project" });

    const [lint, format] = shell.calls;
    const lintMatch = lint.command.match(
      /oxlint.*--config "\.\/(\.alepha-oxlint\.[^"]+\.json)".*--disable-nested-config/,
    );
    const fmtMatch = format.command.match(
      /oxfmt.*--config "\.\/(\.alepha-oxfmt\.[^"]+\.json)".*--disable-nested-config/,
    );
    expect(lintMatch).not.toBeNull();
    expect(fmtMatch).not.toBeNull();

    // Temp config files are cleaned up after running, and no project oxc files
    // are scaffolded.
    expect(await fs.exists(`/project/${lintMatch![1]}`)).toBe(false);
    expect(await fs.exists(`/project/${fmtMatch![1]}`)).toBe(false);
    expect(fs.wasWritten("/project/.oxlintrc.json")).toBe(false);
    expect(fs.wasWritten("/project/.oxfmtrc.json")).toBe(false);
  });

  /**
   * The two halves of the toolchain disagree about `node_modules`: oxfmt skips
   * it unless asked not to, oxlint has no built-in exclusion and honours only
   * the ignore files it finds. So a project with no `.gitignore` on disk has
   * `oxlint --fix` walk into its dependencies and rewrite them.
   *
   * `alepha init` reaches exactly that state: it lints before `ensureGitRepo`
   * writes the `.gitignore`. A `--preset saas` scaffold
   * reported 258k errors from `node_modules` and edited 460 files across
   * drizzle-kit, react-dom and alepha's own installed `dist`.
   */
  it("should keep oxlint out of node_modules without relying on .gitignore", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.lint, { root: "/project" });

    expect(
      shell.wasCalledMatching(/oxlint.*--ignore-pattern node_modules/),
    ).toBe(true);
  });

  /**
   * Held rather than thrown, so a project with one unfixable lint error still
   * gets formatted instead of being left half-done.
   */
  it("should still format when oxlint fails, then report the failure", async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({
        provide: OxcConfigService,
        use: DeterministicOxcConfigService,
      });
    const fs = alepha.inject(MemoryFileSystemProvider);
    const shell = alepha.inject(MemoryShellProvider);
    const cli = alepha.inject(CliProvider);
    const cmd = alepha.inject(LintCommand);
    const oxlint = await alepha.inject(AlephaCliUtils).resolveToolBin("oxlint");
    shell.errors.set(
      `node "${oxlint}" --config "./.alepha-oxlint.test.json" --disable-nested-config --fix --ignore-pattern node_modules`,
      "one unfixable finding",
    );

    await expect(cli.run(cmd.lint, { root: "/project" })).rejects.toThrow();

    expect(shell.wasCalledMatching(/oxfmt/)).toBe(true);
    expect(await fs.exists("/project/.alepha-oxlint.test.json")).toBe(false);
    expect(await fs.exists("/project/.alepha-oxfmt.test.json")).toBe(false);
  });

  it("warns when leftover .oxlintrc.json or .oxfmtrc.json files exist and never deletes them", async () => {
    const { fs, cli, cmd, logs } = createTestEnv("warn");
    await fs.writeFile("/project/.oxlintrc.json", '{"rules":{}}');
    await fs.writeFile("/project/.oxfmtrc.json", '{"semi":false}');

    await cli.run(cmd.lint, { root: "/project" });

    expect(
      logs.logs.some(
        (entry) =>
          entry.level === "WARN" &&
          entry.message.includes(".oxlintrc.json") &&
          entry.message.includes(".oxfmtrc.json") &&
          entry.message.includes("alepha.config.ts"),
      ),
    ).toBe(true);
    expect(await fs.exists("/project/.oxlintrc.json")).toBe(true);
    expect(await fs.exists("/project/.oxfmtrc.json")).toBe(true);
  });

  describe("OxcConfigService merge semantics", () => {
    it("merges lint rules by key, unions plugins, and appends ignorePatterns and overrides", () => {
      const { alepha, oxcConfig } = createTestEnv();
      defineConfig({
        lint: {
          plugins: ["jsx-a11y", "react"],
          rules: {
            "no-console": "error",
            "vitest/no-alias-methods": "off",
          },
          ignorePatterns: ["generated/**"],
          overrides: [
            {
              files: ["src/legacy/**"],
              rules: { "no-console": "off" },
            },
          ],
        },
      })(alepha);

      const merged = oxcConfig.resolveLintConfig();

      expect(merged.categories).toEqual({ correctness: "error" });
      expect(merged.options).toEqual({ typeAware: true });
      expect(merged.plugins).toContain("typescript");
      expect(merged.plugins).toContain("jsx-a11y");
      expect(merged.plugins?.filter((p) => p === "react")).toHaveLength(1);
      expect(merged.rules?.["no-console"]).toBe("error");
      expect(merged.rules?.["vitest/no-alias-methods"]).toBe("off");
      expect(merged.rules?.["react/refs"]).toBe("off");
      expect(merged.ignorePatterns).toEqual([
        "node_modules",
        "dist",
        ".gen",
        "generated/**",
      ]);
      expect(merged.overrides).toHaveLength(2);
      expect(merged.overrides?.[1].files).toEqual(["src/legacy/**"]);
    });

    it("replaces fmt scalars and appends ignorePatterns and overrides", () => {
      const { alepha, oxcConfig } = createTestEnv();
      defineConfig({
        fmt: {
          printWidth: 100,
          singleQuote: true,
          ignorePatterns: ["generated/**"],
          overrides: [
            {
              files: ["src/legacy/**"],
              options: { semi: false },
            },
          ],
        },
      })(alepha);

      const merged = oxcConfig.resolveFmtConfig();

      expect(merged.printWidth).toBe(100);
      expect(merged.singleQuote).toBe(true);
      expect(merged.useTabs).toBe(false);
      expect(merged.tabWidth).toBe(2);
      expect(merged.ignorePatterns).toContain("dist");
      expect(merged.ignorePatterns).toContain("generated/**");
      expect(merged.overrides).toEqual([
        { files: ["src/legacy/**"], options: { semi: false } },
      ]);
    });

    it("automatically ignores ios and android when capacitor is configured", () => {
      const { alepha, oxcConfig } = createTestEnv();
      alepha.store.set(
        "alepha.capacitor.options" as keyof State,
        {
          appId: "dev.alepha.app",
          appName: "App",
        } as never,
      );

      expect(oxcConfig.resolveFmtConfig().ignorePatterns).toEqual(
        expect.arrayContaining(["ios", "android"]),
      );
      expect(oxcConfig.resolveLintConfig().ignorePatterns).toEqual(
        expect.arrayContaining(["ios", "android"]),
      );
    });
  });

  describe("real oxlint and oxfmt execution", () => {
    it("applies merged overrides, finds tsconfig for typeAware, ignores nested configs and dist", async () => {
      const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
        await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");

      const root = mkdtempSync(join(tmpdir(), "alepha-lint-real-"));
      try {
        mkdirSync(join(root, "src", "sub"), { recursive: true });
        mkdirSync(join(root, "dist"), { recursive: true });
        writeFileSync(
          join(root, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              strict: true,
              target: "ESNext",
              module: "ESNext",
            },
          }),
        );
        // Stale project configs with conflicting settings that must be ignored.
        writeFileSync(
          join(root, ".oxlintrc.json"),
          JSON.stringify({ rules: { "no-console": "error" } }),
        );
        writeFileSync(
          join(root, "src", "sub", ".oxlintrc.json"),
          JSON.stringify({ rules: { "no-console": "error" } }),
        );
        writeFileSync(
          join(root, ".oxfmtrc.json"),
          JSON.stringify({ singleQuote: true }),
        );
        writeFileSync(
          join(root, "src", "sub", ".oxfmtrc.json"),
          JSON.stringify({ singleQuote: true }),
        );

        // Source file: uses console.log (allowed by base, forbidden by stale
        // configs) and unformatted double quotes / semi.
        writeFileSync(
          join(root, "src", "sub", "app.ts"),
          "export const greeting = 'hello';\nconsole.log(greeting)\n",
        );
        // Ignored dist file with a lint error and bad formatting.
        writeFileSync(
          join(root, "dist", "ignored.ts"),
          "debugger;\nconst   x=1\n",
        );

        const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
          .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
          .with({ provide: ShellProvider, use: NodeShellProvider });
        defineConfig({
          fmt: { printWidth: 100 },
        })(alepha);

        const cli = alepha.inject(CliProvider);
        const cmd = alepha.inject(LintCommand);

        await cli.run(cmd.lint, { root });

        // Formatted with Alepha's base (double quotes, semicolons), ignoring
        // both root and nested `.oxfmtrc.json`.
        expect(readFileSync(join(root, "src", "sub", "app.ts"), "utf8")).toBe(
          'export const greeting = "hello";\nconsole.log(greeting);\n',
        );
        // dist/ stayed untouched by both oxlint and oxfmt.
        expect(readFileSync(join(root, "dist", "ignored.ts"), "utf8")).toBe(
          "debugger;\nconst   x=1\n",
        );

        // Now verify typeAware catches an unawaited floating promise.
        writeFileSync(
          join(root, "src", "sub", "floating.ts"),
          "export async function run() {\n  return 1;\n}\nrun();\n",
        );
        await expect(cli.run(cmd.lint, { root })).rejects.toThrow();

        // And turning the type-aware rule off via alepha.config.ts makes it pass.
        defineConfig({
          lint: { rules: { "typescript/no-floating-promises": "off" } },
        })(alepha);
        await expect(cli.run(cmd.lint, { root })).resolves.toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    /**
     * macOS's `tmpdir()` is under `/var`, a symlink to `/private/var` (#Q5822):
     * a root reached through a symlink still ignores `dist`. Reproduced on
     * any OS with a symlink of our own.
     */
    it("ignores dist when the root is reached through a symlink", async () => {
      const {
        mkdirSync,
        mkdtempSync,
        readFileSync,
        rmSync,
        symlinkSync,
        writeFileSync,
      } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");

      const base = mkdtempSync(join(tmpdir(), "alepha-lint-link-"));
      try {
        const real = join(base, "real");
        mkdirSync(join(real, "src"), { recursive: true });
        mkdirSync(join(real, "dist"), { recursive: true });
        writeFileSync(join(real, "tsconfig.json"), "{}");
        writeFileSync(join(real, "src", "app.ts"), "export const a = 'x'\n");
        writeFileSync(
          join(real, "dist", "ignored.ts"),
          "debugger;\nconst   x=1\n",
        );
        const root = join(base, "link");
        symlinkSync(real, root, "dir");

        const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
          .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
          .with({ provide: ShellProvider, use: NodeShellProvider });
        const cli = alepha.inject(CliProvider);
        const cmd = alepha.inject(LintCommand);

        await expect(cli.run(cmd.lint, { root })).resolves.toBeUndefined();
        expect(readFileSync(join(real, "src", "app.ts"), "utf8")).toBe(
          'export const a = "x";\n',
        );
        expect(readFileSync(join(real, "dist", "ignored.ts"), "utf8")).toBe(
          "debugger;\nconst   x=1\n",
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });
});
