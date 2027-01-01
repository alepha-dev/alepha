import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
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
import { TestCommand } from "../commands/test.ts";
import { WorkspaceApps } from "../services/WorkspaceApps.ts";

describe("alepha test", () => {
  const createTestEnv = () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });

    return {
      alepha,
      fs: alepha.inject(MemoryFileSystemProvider),
      shell: alepha.inject(MemoryShellProvider),
      cli: alepha.inject(CliProvider),
      cmd: alepha.inject(TestCommand),
    };
  };

  it("should not pass --project when the flag is absent", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, { root: "/project" });

    expect(shell.calls[0].command).not.toMatch(/--project/);
  });

  it("should leave the browser tests of every app out at the root of a workspace", async () => {
    // On disk: an app's config is imported.
    const root = await mkdtemp(join(tmpdir(), "alepha-workspace-"));
    try {
      const files = {
        "package.json": '{ "workspaces": ["apps/*"] }',
        "apps/api/package.json": "{}",
        "apps/api/alepha.config.ts": "export default () => ({});",
        "apps/api/e2e/home.spec.ts": 'import "@playwright/test";',
        "apps/web/package.json": "{}",
        "apps/web/alepha.config.ts":
          'export default Object.assign(() => ({}), { [Symbol.for("alepha.cli.config")]: { e2e: { dir: "browser" } } });',
        "apps/web/browser/home.spec.ts": 'import "@playwright/test";',
        // One that needs a variable of its own `.env` stops no test.
        "apps/worker/package.json": "{}",
        "apps/worker/alepha.config.ts": 'throw new Error("TOKEN is not set");',
        "apps/worker/e2e/home.spec.ts": 'import "@playwright/test";',
      };
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), content);
      }
      const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
        .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
        .with({ provide: ShellProvider, use: MemoryShellProvider });

      await alepha
        .inject(CliProvider)
        .run(alepha.inject(TestCommand).test, { root });

      const { command } = alepha.inject(MemoryShellProvider).calls[0];
      expect(command).toContain('--exclude "apps/api/e2e/**"');
      expect(command).toContain('--exclude "apps/web/browser/**"');
      expect(command).toContain('--exclude "apps/worker/e2e/**"');
      await expect(alepha.inject(WorkspaceApps).apps(root)).rejects.toThrow(
        "apps/worker/alepha.config.ts does not load: TOKEN is not set",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should generate a vitest config under node_modules/.alepha when no vite/vitest config exists", async () => {
    const { fs, shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, { root: "/project" });

    const generated = "/project/node_modules/.alepha/vitest.config.mjs";
    expect(fs.wasWritten(generated)).toBe(true);
    expect(shell.calls[0].command).toContain(`--config="${generated}"`);
  });

  it("should let Vitest load an existing vitest.config.ts or vite.config.ts directly when alepha.config.ts sets no test or vite plugins", async () => {
    for (const file of ["vitest.config.ts", "vite.config.ts"]) {
      const { fs, shell, cli, cmd } = createTestEnv();
      await fs.writeFile(`/project/${file}`, "export default {};");

      await cli.run(cmd.test, { root: "/project" });

      expect(shell.calls[0].command).not.toMatch(/--config/);
      expect(
        fs.wasWritten("/project/node_modules/.alepha/vitest.config.mjs"),
      ).toBe(false);
    }
  });

  it("should report the run through the project's own config when a progress file is named", async () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", ALEPHA_PROGRESS_FILE: "/tmp/p.ndjson" },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile("/project/vitest.config.ts", "export default {};");

    await alepha
      .inject(CliProvider)
      .run(alepha.inject(TestCommand).test, { root: "/project" });

    const generated =
      "/project/node_modules/.alepha/vitest.progress.config.mjs";
    const { command } = alepha.inject(MemoryShellProvider).calls[0];
    expect(command).toContain(`--config="${generated}"`);
    expect(command).not.toContain("--reporter");
    const content = await fs.readTextFile(generated);
    expect(content).toContain("/project/vitest.config.ts");
    expect(content).toContain("progressPlugin()");
  });

  it("should generate a merged config when alepha.config.ts declares test options alongside an existing vite.config.ts", async () => {
    const { alepha, fs, shell, cli, cmd } = createTestEnv();
    await fs.writeFile("/project/vite.config.ts", "export default {};");
    await fs.writeFile("/project/alepha.config.ts", "export default {};");
    defineConfig({ test: { env: { FOO: "bar" } } })(alepha);

    await cli.run(cmd.test, { root: "/project" });

    const generated = "/project/node_modules/.alepha/vitest.config.mjs";
    expect(fs.wasWritten(generated)).toBe(true);
    expect(shell.calls[0].command).toContain(`--config="${generated}"`);
    const content = await fs.readTextFile(generated);
    expect(content).toContain("/project/vite.config.ts");
    expect(content).toContain("../../alepha.config.ts");
  });

  describe("the defaults of the generated config", () => {
    /**
     * The `test` options Vitest is given, for an app that sets `own`. On disk:
     * the generated config imports Vite and `alepha.config.ts`.
     */
    const resolve = async (own?: string, loreCi = "") => {
      const root = await mkdtemp(join(tmpdir(), "alepha-test-defaults-"));
      try {
        await writeFile(join(root, "package.json"), '{ "type": "module" }');
        await writeFile(
          join(root, "alepha.config.ts"),
          `export default Object.assign(() => ({}), { [Symbol.for("alepha.cli.config")]: { test: ${own} } });`,
        );
        const alepha = Alepha.create({
          env: { LOG_LEVEL: "silent", LORE_CI: loreCi },
        })
          .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
          .with({ provide: ShellProvider, use: MemoryShellProvider });
        await alepha
          .inject(CliProvider)
          .run(alepha.inject(TestCommand).test, { root });

        const { command } = alepha.inject(MemoryShellProvider).calls[0];
        const path = /--config="([^"]+)"/.exec(command)![1];
        const { default: config } = await import(pathToFileURL(path).href);
        const { test } = await config({ command: "serve", mode: "test" });
        return test;
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    };

    it("leaves dot-folders out, gives a test 20 s and inlines @alepha/ui", async () => {
      const test = await resolve();

      expect(test).toMatchObject({
        globals: true,
        testTimeout: 20_000,
        exclude: ["**/node_modules/**", "**/.*/**"],
        server: { deps: { inline: ["@alepha/ui"] } },
      });
      expect(test.maxWorkers).toBeUndefined();
      expect(test.retry).toBeUndefined();
    });

    it("limits the workers and retries in Lore CI", async () => {
      const test = await resolve(undefined, "1");

      expect(test.retry).toBe(2);
      expect(test.maxWorkers).toBeGreaterThan(0);
      expect(test.maxWorkers).toBeLessThanOrEqual(4);
    });

    it("lets alepha.config.ts replace each of them, and add to the lists", async () => {
      const test = await resolve(
        `{ testTimeout: 1000, retry: 0, maxWorkers: "50%", exclude: ["old/**"], server: { deps: { inline: ["look"] } } }`,
        "1",
      );

      expect(test).toMatchObject({
        testTimeout: 1000,
        retry: 0,
        maxWorkers: "50%",
        exclude: ["**/node_modules/**", "**/.*/**", "old/**"],
        server: { deps: { inline: ["@alepha/ui", "look"] } },
      });
    });

    it("keeps `inline: true`, which Vitest reads as every package", async () => {
      const test = await resolve("{ server: { deps: { inline: true } } }");

      expect(test.server.deps.inline).toBe(true);
    });
  });

  it("should honour an explicit --config flag without generating one", async () => {
    const { fs, shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, {
      argv: "-c vitest.custom.ts",
      root: "/project",
    });

    expect(shell.calls[0].command).toContain('--config="vitest.custom.ts"');
    expect(
      fs.wasWritten("/project/node_modules/.alepha/vitest.config.mjs"),
    ).toBe(false);
  });

  /**
   * Project names are package names, and this repo's own AGENTS.md spells a
   * workspace selection `--project '<name>*'`. `--project` does not declare
   * `atFile`, so a leading `@` is a literal: reading it as a file would look
   * for `alepha/ui*` and refuse a command the docs tell people to type.
   */
  it("should forward a scoped package project with its leading @ as typed", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, {
      argv: ["--project", "@alepha/ui*"],
      root: "/project",
    });

    expect(shell.calls[0].command).toMatch(/--project @alepha\/ui\*/);
  });

  it("forwards every file name to vitest", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, { argv: ["user", "auth"], root: "/project" });

    expect(shell.calls[0].command).toContain('"user" "auth"');
  });

  it("should forward a single project to vitest", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, { argv: "--project alepha", root: "/project" });

    expect(shell.calls[0].command).toMatch(/--project alepha\b/);
  });

  /**
   * A workspace with browser specs owns two projects, `lore` and `lore:jsdom`,
   * so selecting one workspace whole is a glob. The value reaches the shell as
   * a literal argument (`ShellProvider.run(string)` never lets a token expand),
   * which is what keeps `lore*` from being resolved against the filesystem
   * before vitest ever sees it.
   */
  it("should forward a comma-separated list as one flag per project", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, {
      argv: "--project lore*,alepha",
      root: "/project",
    });

    const { command } = shell.calls[0];
    expect(command).toMatch(/--project lore\*/);
    expect(command).toMatch(/--project alepha\b/);
  });

  it("should ignore blank entries in the list", async () => {
    const { shell, cli, cmd } = createTestEnv();

    await cli.run(cmd.test, { argv: "--project alepha,,", root: "/project" });

    expect(shell.calls[0].command.match(/--project/g)).toHaveLength(1);
  });

  describe("real Vitest execution without vite.config.ts", () => {
    it("runs specs with globals, tsconfig paths, and test/vite overrides from alepha.config.ts", async () => {
      const { mkdirSync, mkdtempSync, rmSync, writeFileSync } =
        await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");

      const root = mkdtempSync(join(tmpdir(), "alepha-test-no-vite-"));
      try {
        mkdirSync(join(root, "src"), { recursive: true });
        mkdirSync(join(root, "test"), { recursive: true });
        writeFileSync(
          join(root, "package.json"),
          JSON.stringify({ name: "no-vite-app", type: "module" }),
        );
        writeFileSync(
          join(root, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              paths: { "@/*": ["./src/*"] },
            },
          }),
        );
        writeFileSync(
          join(root, "src", "greet.ts"),
          "export const greet = (who: string) => `hello ${who}`;\n",
        );
        writeFileSync(
          join(root, "alepha.config.ts"),
          `const virtualPlugin = {
  name: "test-virtual",
  resolveId(id: string) {
    return id === "virtual:answer" ? "\\0virtual:answer" : undefined;
  },
  load(id: string) {
    return id === "\\0virtual:answer" ? "export const answer = 42;" : undefined;
  },
};

const configure = () => ({});
Object.defineProperty(configure, Symbol.for("alepha.cli.config"), {
  value: {
    vite: { plugins: [virtualPlugin] },
    test: { env: { TEST_GREETING_TARGET: "alepha" } },
  },
});
export default configure;
`,
        );
        // Uses globals (describe/it/expect without importing vitest), `@/`
        // tsconfig alias, test.env from alepha.config.ts, and the virtual Vite
        // plugin from alepha.config.ts — with NO vite.config.ts or vitest.config.ts.
        writeFileSync(
          join(root, "test", "app.spec.ts"),
          `import { greet } from "@/greet.ts";
// @ts-expect-error virtual module provided by alepha.config.ts vite.plugins
import { answer } from "virtual:answer";

describe("no vite.config.ts", () => {
  it("resolves globals, tsconfig paths, test.env and vite.plugins", () => {
    expect(greet(process.env.TEST_GREETING_TARGET ?? "")).toBe("hello alepha");
    expect(answer).toBe(42);
  });
});
`,
        );

        const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
          .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
          .with({ provide: ShellProvider, use: NodeShellProvider });

        const cli = alepha.inject(CliProvider);
        const cmd = alepha.inject(TestCommand);

        await expect(cli.run(cmd.test, { root })).resolves.toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
