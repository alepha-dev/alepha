import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { LintCommand } from "../commands/lint.ts";
import { TypecheckCommand } from "../commands/typecheck.ts";
import { DbMigrationService } from "../services/DbMigrationService.ts";
import { OxcConfigService } from "../services/OxcConfigService.ts";
import { SharedTools } from "../services/SharedTools.ts";

class FakeTools extends SharedTools {
  public override async bun(): Promise<string> {
    return "/tools/my bun";
  }
}

describe('lint and typecheck on toolchain "bun"', () => {
  const create = (toolchain: "node" | "bun") => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", ALEPHA_TOOLCHAIN: toolchain },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: SharedTools, use: FakeTools });
    return {
      alepha,
      cli: alepha.inject(CliProvider),
      shell: alepha.inject(MemoryShellProvider),
      oxc: alepha.inject(OxcConfigService),
    };
  };

  it("runs bun lint, then bun fmt, never the app's scripts of those names", async ({
    expect,
  }) => {
    const { alepha, cli, shell } = create("bun");
    await cli.run(alepha.inject(LintCommand).lint, { root: "/project" });

    expect(shell.calls.map((it) => it.command)).toEqual([
      expect.stringMatching(
        /^"\/tools\/my bun" lint --no-script --config "\.\/\.alepha-oxlint\.[^"]+\.json" --disable-nested-config --fix --ignore-pattern node_modules$/,
      ),
      // `oxfmt` in the file's name is what makes Bun read it as oxfmt's config,
      // `ignorePatterns` and `sortTailwindcss` included.
      expect.stringMatching(
        /^"\/tools\/my bun" fmt --no-script --config "\.\/\.alepha-oxfmt\.[^"]+\.json" --disable-nested-config$/,
      ),
    ]);
  });

  it("type checks through bun lint, with the flags oxlint gets", async ({
    expect,
  }) => {
    const flags: string[] = [];
    for (const toolchain of ["node", "bun"] as const) {
      const { alepha, cli, shell } = create(toolchain);
      await cli.run(alepha.inject(TypecheckCommand).typecheck, {
        root: "/project",
      });
      const { command } = shell.calls.at(-1)!;
      expect(command).toMatch(
        toolchain === "bun"
          ? /^"\/tools\/my bun" lint --no-script --config/
          : /^node "[^"]+oxlint[^"]*" --config/,
      );
      flags.push(command.slice(command.indexOf("--config")));
    }
    expect(flags[0]).toContain("--type-aware --type-check");
    expect(flags[1]).toBe(flags[0]);
  });

  it("formats generated migrations with bun fmt", async ({ expect }) => {
    const { alepha, shell } = create("bun");
    await alepha
      .inject(DbMigrationService)
      .formatGeneratedMigrations("/app", "/app/migrations/sqlite", ["0001_a"]);

    expect(shell.calls.at(-1)!.command).toMatch(
      /^"\/tools\/my bun" fmt --no-script --config "\/app\/\.alepha-oxfmt\.[^"]+" --disable-nested-config '?\/app\/migrations\/sqlite\/0001_a'?$/,
    );
  });

  it("turns two rules off in tests, on bun only, and changes nothing else", ({
    expect,
  }) => {
    const { alepha, oxc } = create("bun");
    defineConfig({ lint: { rules: { "no-console": "error" } } })(alepha);

    const node = oxc.resolveLintConfig(undefined, [], "node");
    const bun = oxc.resolveLintConfig(undefined, [], "bun");

    expect(bun.overrides?.[0]).toEqual({
      files: node.overrides?.[0].files,
      rules: {
        ...node.overrides?.[0].rules,
        "react/globals": "off",
        "react/immutability": "off",
      },
    });
    expect({ ...bun, overrides: undefined }).toEqual({
      ...node,
      overrides: undefined,
    });
  });
});
