import { Alepha, type State } from "alepha";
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
import {
  type WorkspaceAppConfig,
  WorkspaceApps,
} from "../services/WorkspaceApps.ts";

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

  describe("the check that lint rewrote nothing", () => {
    const run = async (
      env: Record<string, string>,
      verify?: NonNullable<Parameters<typeof defineConfig>[0]>["verify"],
    ) => {
      const alepha = Alepha.create({
        env: { LOG_LEVEL: "silent", LORE_CI: "", ...env },
      })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider });
      defineConfig({ verify })(alepha);
      await alepha
        .inject(MemoryFileSystemProvider)
        .mkdir("/app/src", { recursive: true });
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(VerifyCommand).verify, { root: "/app" });
      return alepha
        .inject(MemoryShellProvider)
        .calls.map((call) => call.command);
    };
    const check = "git diff --exit-code -- .";

    it("follows lint in Lore CI", async () => {
      const commands = await run({ LORE_CI: "1" });
      expect(commands[commands.indexOf("alepha lint") + 1]).toBe(check);
    });

    it("does not run where the tree may hold work in progress, an agent's job included", async () => {
      expect(await run({})).not.toContain(check);
      expect(await run({ CI: "1" })).not.toContain(check);
    });

    it("goes with the lint step", async () => {
      expect(await run({ LORE_CI: "1" }, { lint: false })).not.toContain(check);
      expect(
        await run({ LORE_CI: "1" }, { steps: ["alepha lint"] }),
      ).not.toContain(check);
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

  describe("at the root of a workspace", () => {
    const seed = {
      "/repo/package.json": '{ "workspaces": ["apps/*", "packages/*"] }',
      "/repo/apps/api/package.json": "{}",
      "/repo/apps/api/alepha.config.ts": "",
      "/repo/apps/web/package.json": "{}",
      "/repo/apps/web/alepha.config.ts": "",
    };

    const runAt = async (
      files: Record<string, string>,
      options: {
        config?: Parameters<typeof defineConfig>[0];
        apps?: Record<string, WorkspaceAppConfig>;
        vendorDir?: string;
      } = {},
    ) => {
      // The files are in memory, so a config cannot be imported.
      class TestWorkspaceApps extends WorkspaceApps {
        public override async readConfig(
          app: string,
        ): Promise<WorkspaceAppConfig> {
          return options.apps?.[app] ?? {};
        }
      }
      const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
        .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider })
        .with({ provide: WorkspaceApps, use: TestWorkspaceApps });
      if (options.config) {
        defineConfig(options.config)(alepha);
      }
      if (options.vendorDir) {
        // What `vendor({ dir })` sets, by its atom's key as verify reads it.
        alepha.store.set(
          "alepha.cli.vendor.options" as keyof State,
          {
            dir: options.vendorDir,
          } as never,
        );
      }
      const fs = alepha.inject(MemoryFileSystemProvider);
      for (const [path, content] of Object.entries(files)) {
        await fs.writeFile(path, content);
      }
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(VerifyCommand).verify, { root: "/repo" });
      return alepha
        .inject(MemoryShellProvider)
        .calls.map((it) =>
          [it.options.root?.replace("/repo/", ""), it.command]
            .filter(Boolean)
            .join(" > "),
        );
    };

    it("runs lint, check and the tests once, and the rest in each app", async () => {
      expect(
        await runAt({
          ...seed,
          "/repo/apps/api/test/users.spec.ts": "",
          "/repo/apps/web/e2e/home.spec.ts":
            'import { test } from "@playwright/test";',
        }),
      ).toEqual([
        "apps/api > alepha clean",
        "apps/web > alepha clean",
        "alepha lint",
        "alepha check",
        "apps/api > alepha typecheck",
        "apps/web > alepha typecheck",
        "alepha test",
        "apps/api > alepha db migrations check",
        "apps/web > alepha db migrations check",
        "apps/api > alepha build",
        "apps/web > alepha build",
        "apps/web > alepha e2e",
        "apps/api > alepha clean",
        "apps/web > alepha clean",
      ]);
    });

    it("runs the tests of a package that is no app", async () => {
      const files = {
        ...seed,
        "/repo/packages/shared/package.json": "{}",
        "/repo/packages/shared/src/sum.ts": "",
      };
      expect(await runAt(files)).not.toContain("alepha test");
      expect(
        await runAt({ ...files, "/repo/packages/shared/src/sum.spec.ts": "" }),
      ).toContain("alepha test");
    });

    it("type checks a package that is no app, when it has a tsconfig.json", async () => {
      const commands = await runAt({
        ...seed,
        "/repo/packages/shared/package.json": "{}",
        "/repo/packages/shared/tsconfig.json": "{}",
        "/repo/packages/assets/package.json": "{}",
      });
      expect(commands.filter((it) => it.includes("packages/"))).toEqual([
        "packages/shared > alepha typecheck",
      ]);
    });

    it("runs no step in a vendored package", async () => {
      const vendored = {
        ...seed,
        "/repo/package.json":
          '{ "workspaces": ["apps/*", ".vendor/alepha", ".vendor/@alepha/*"] }',
        "/repo/.vendor/alepha/package.json": "{}",
        "/repo/.vendor/alepha/tsconfig.json": "{}",
        "/repo/.vendor/alepha/src/sum.spec.ts": "",
        "/repo/.vendor/@alepha/ui/package.json": "{}",
        "/repo/.vendor/@alepha/ui/tsconfig.json": "{}",
      };
      const commands = await runAt(vendored);
      expect(commands.filter((it) => it.includes(".vendor"))).toEqual([]);
      expect(commands).not.toContain("alepha test");

      const elsewhere = await runAt(
        {
          ...vendored,
          "/repo/package.json":
            '{ "workspaces": ["apps/*", "third_party/alepha"] }',
          "/repo/third_party/alepha/package.json": "{}",
          "/repo/third_party/alepha/tsconfig.json": "{}",
          "/repo/third_party/alepha/src/sum.spec.ts": "",
        },
        { vendorDir: "./third_party/" },
      );
      expect(elsewhere.filter((it) => it.includes("third_party"))).toEqual([]);
      expect(elsewhere).toContain("apps/api > alepha typecheck");
    });

    it("builds no Expo app", async () => {
      const commands = await runAt({
        ...seed,
        "/repo/apps/web/package.json": '{ "dependencies": { "expo": "*" } }',
      });
      expect(commands).toContain("apps/api > alepha build");
      expect(commands).not.toContain("apps/web > alepha build");
      expect(commands).toContain("apps/web > alepha typecheck");
    });

    it("turns a step off everywhere from the root, and in one app from its own config", async () => {
      const commands = await runAt(seed, {
        config: { verify: { build: false, clean: false } },
        apps: { "/repo/apps/web": { verify: { migrations: false } } },
      });
      expect(commands).toEqual([
        "alepha lint",
        "alepha check",
        "apps/api > alepha typecheck",
        "apps/web > alepha typecheck",
        "apps/api > alepha db migrations check",
      ]);
    });

    it("finds the browser tests in the folder the app's config names", async () => {
      expect(
        await runAt(
          {
            ...seed,
            "/repo/apps/web/browser/home.spec.ts":
              'import { test } from "@playwright/test";',
          },
          { apps: { "/repo/apps/web": { e2e: { dir: "browser" } } } },
        ),
      ).toContain("apps/web > alepha e2e");
    });

    it("keeps verify.steps", async () => {
      expect(
        await runAt(seed, { config: { verify: { steps: ["yarn test"] } } }),
      ).toEqual(["yarn test"]);
    });

    it("is one app when the root has a src/", async () => {
      expect(await runAt({ ...seed, "/repo/src/main.server.ts": "" })).toEqual([
        "alepha clean",
        "alepha lint",
        "alepha check",
        "alepha typecheck",
        "alepha db migrations check",
        "alepha build",
        "alepha clean",
      ]);
    });

    it("runs the tests of workspaces with no Alepha app among them", async () => {
      const commands = await runAt({
        "/repo/package.json": '{ "workspaces": ["packages/*"] }',
        "/repo/packages/shared/package.json": "{}",
        "/repo/packages/shared/test/sum.spec.ts": "",
      });
      expect(commands).toContain("alepha test");
      expect(commands).toContain("alepha typecheck");
    });
  });
});
