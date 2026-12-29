import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { VerifyCommand } from "../commands/verify.ts";

class TestVerifyCommand extends VerifyCommand {
  public testHasTests = this.hasTests.bind(this);
}

describe("VerifyCommand", () => {
  const create = () => {
    const alepha = Alepha.create().with({
      provide: FileSystemProvider,
      use: MemoryFileSystemProvider,
    });
    return {
      verify: alepha.inject(TestVerifyCommand),
      fs: alepha.inject(MemoryFileSystemProvider),
    };
  };

  describe("hasTests", () => {
    it("should detect a test/ directory", async () => {
      const { verify, fs } = create();
      await fs.mkdir("/app/test", { recursive: true });

      expect(await verify.testHasTests("/app")).toBe(true);
    });

    it("should detect co-located specs under src/", async () => {
      // Gating on `test/` alone meant a project using the framework's own
      // co-located convention got a green `alepha verify` with zero tests
      // executed: the pipeline reported success without running anything.
      const { verify, fs } = create();
      await fs.mkdir("/app/src/users", { recursive: true });
      await fs.writeFile("/app/src/users/UserService.ts", "export {};");
      await fs.writeFile("/app/src/users/UserService.spec.ts", "export {};");

      expect(await verify.testHasTests("/app")).toBe(true);
    });

    it("should detect co-located browser specs", async () => {
      const { verify, fs } = create();
      await fs.mkdir("/app/src", { recursive: true });
      await fs.writeFile("/app/src/Button.browser.spec.tsx", "export {};");

      expect(await verify.testHasTests("/app")).toBe(true);
    });

    it("should report no tests when there are none", async () => {
      const { verify, fs } = create();
      await fs.mkdir("/app/src", { recursive: true });
      await fs.writeFile("/app/src/index.ts", "export {};");

      expect(await verify.testHasTests("/app")).toBe(false);
    });
  });

  describe("the check step", () => {
    const run = async (config?: Parameters<typeof defineConfig>[0]) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider });
      if (config) {
        defineConfig(config)(alepha);
      }
      await alepha.inject(MemoryFileSystemProvider).mkdir("/app/src", {
        recursive: true,
      });
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(VerifyCommand).verify, { root: "/app" });
      return alepha
        .inject(MemoryShellProvider)
        .calls.map((call) => call.command)
        .filter((command) => /alepha (lint|check|typecheck)$/.test(command));
    };

    it("runs alepha check between lint and typecheck, with no check key", async () => {
      expect(await run()).toEqual([
        "alepha lint",
        "alepha check",
        "alepha typecheck",
      ]);
    });

    it("runs it when the config tunes the rules", async () => {
      expect(
        await run({ check: { rules: { "no-module-code": "off" } } }),
      ).toContain("alepha check");
    });

    it("skips it with check: false", async () => {
      expect(await run({ check: false })).toEqual([
        "alepha lint",
        "alepha typecheck",
      ]);
    });
  });

  it("reports the whole sequence before the first step runs", async () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", ALEPHA_PROGRESS_FILE: "/tmp/p.ndjson" },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.mkdir("/app/src", { recursive: true });
    await alepha
      .inject(CliProvider)
      .run(alepha.inject(VerifyCommand).verify, { root: "/app" });

    const [first] = (await fs.readTextFile("/tmp/p.ndjson")).split("\n");
    expect(
      JSON.parse(first).steps.map((step: { name: string }) => step.name),
    ).toEqual([
      "alepha clean",
      "alepha lint",
      "alepha check",
      "alepha typecheck",
      "alepha db migrations check",
      "alepha build",
      "alepha clean",
    ]);
  });

  describe("verify config overrides", () => {
    const runAll = async (
      config?: Parameters<typeof defineConfig>[0],
      files: Record<string, string> = {},
    ) => {
      const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider });
      if (config) {
        defineConfig(config)(alepha);
      }
      await alepha.inject(MemoryFileSystemProvider).mkdir("/app/src", {
        recursive: true,
      });
      for (const [path, content] of Object.entries(files)) {
        await alepha.inject(MemoryFileSystemProvider).writeFile(path, content);
      }
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(VerifyCommand).verify, { root: "/app" });
      return alepha.inject(MemoryShellProvider).calls.map((c) => c.command);
    };

    it("runs before and after tasks around the built-in steps", async () => {
      const commands = await runAll({
        verify: {
          before: ["alepha boundaries"],
          after: [{ name: "Smoke", run: "node smoke.ts" }],
        },
      });
      expect(commands[0]).toBe("alepha boundaries");
      expect(commands[commands.length - 1]).toBe("node smoke.ts");
      expect(commands).toContain("alepha lint");
      expect(commands).toContain("alepha build");
    });

    it("honors per-step boolean toggles", async () => {
      const commands = await runAll({
        verify: {
          clean: false,
          check: false,
          migrations: false,
          build: false,
        },
      });
      expect(commands).toEqual(["alepha lint", "alepha typecheck"]);
    });

    it("runs the browser tests on the build, when the app has some", async () => {
      const files = {
        "/app/e2e/home.spec.ts": 'import { test } from "@playwright/test";',
      };
      const commands = await runAll(undefined, files);
      expect(commands.slice(-3)).toEqual([
        "alepha build",
        "alepha e2e",
        "alepha clean",
      ]);

      expect(await runAll()).not.toContain("alepha e2e");
      expect(await runAll({ verify: { e2e: false } }, files)).not.toContain(
        "alepha e2e",
      );
    });

    it("replaces the entire sequence when verify.steps is set", async () => {
      const commands = await runAll({
        verify: {
          steps: [
            { name: "Lint", run: "yarn lint" },
            "yarn test",
            { name: "Build", run: "yarn build" },
          ],
        },
      });
      expect(commands).toEqual(["yarn lint", "yarn test", "yarn build"]);
    });
  });
});
