import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import {
  FileSystemProvider,
  MemoryShellProvider,
  NodeFileSystemProvider,
  ShellProvider,
} from "alepha/system";
import { jsdomProject } from "alepha/testing/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { TestCommand } from "../commands/test.ts";
import { SharedTools } from "../services/SharedTools.ts";

class FakeTools extends SharedTools {
  public override async bun(): Promise<string> {
    return "/tools/bun";
  }
}

/**
 * What the CLI asks of `bun test`. That Bun then does it is in
 * `apps/e2e-cli/src/cli-bun.e2e.spec.ts`, which runs the real one.
 */
describe('the test options on toolchain "bun"', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "alepha-bun-options-"));
    await write("src/a.spec.ts");
    await write("src/b.browser.spec.tsx");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const write = async (path: string, content = "") => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };

  const run = async (config: Record<string, unknown> = {}, loreCi = "") => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "info", ALEPHA_TOOLCHAIN: "bun", LORE_CI: loreCi },
    })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: SharedTools, use: FakeTools })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
    defineConfig(config as Parameters<typeof defineConfig>[0])(alepha);
    const shell = alepha.inject(MemoryShellProvider);
    let error: unknown;
    try {
      await alepha
        .inject(CliProvider)
        .run(alepha.inject(TestCommand).test, { root });
    } catch (it) {
      error = it;
    }
    const passes = await Promise.all(
      shell.calls.map(async ({ command, options }) => {
        const read = (flag: string) =>
          readFile(new RegExp(`--${flag}="([^"]+)"`).exec(command)![1], "utf8");
        return {
          command,
          env: options.env,
          bunfig: await read("config"),
          files: (await read("files-from")).trim().split("\n"),
        };
      }),
    );
    const warnings = alepha
      .inject(MemoryDestinationProvider)
      .logs.filter((it) => it.level === "WARN")
      .map((it) => it.message);
    return { passes, warnings, message: (error as Error)?.message };
  };

  it("runs the projects of the React testing guide, one pass for each", async () => {
    const { passes, message } = await run({
      test: {
        testTimeout: 9000,
        setupFiles: "test/setup.ts",
        env: { SHARED: "1", OWN: "0" },
        projects: [
          {
            extends: true,
            test: {
              name: "node",
              environment: "node",
              env: { OWN: "1" },
              setupFiles: ["./test/node.ts"],
              exclude: ["**/node_modules/**", "**/*.browser.spec.{ts,tsx}"],
            },
          },
          jsdomProject(["src/**/*.browser.spec.{ts,tsx}"]),
        ],
      },
    });

    expect(message).toBeUndefined();
    const [node, jsdom] = passes;
    expect(node.files).toEqual(["src/a.spec.ts"]);
    expect(node.env).toMatchObject({ SHARED: "1", OWN: "1" });
    expect(node.command).toContain("--timeout=9000");
    expect(node.command).not.toContain("--conditions");
    expect(node.bunfig).toContain('environment = "node"');
    expect(node.bunfig).toContain(
      `preload = ${JSON.stringify([join(root, "test/setup.ts"), join(root, "test/node.ts")])}`,
    );

    expect(jsdom.files).toEqual(["src/b.browser.spec.tsx"]);
    expect(jsdom.env).toMatchObject({ SHARED: "1", OWN: "0" });
    expect(jsdom.command).toContain(
      "--conditions=browser --conditions=module --main-fields=browser --main-fields=module --main-fields=main",
    );
    expect(jsdom.bunfig).toContain('environment = "jsdom"');
    expect(jsdom.bunfig.match(/vitest\/setup\.ts/g)).toHaveLength(1);
  });

  it("gives a test 20 s and leaves dot-folders out by default", async () => {
    await write(".claude/worktrees/other/src/c.spec.ts");

    const { passes } = await run();
    expect(passes.flatMap((it) => it.files)).toEqual([
      "src/a.spec.ts",
      "src/b.browser.spec.tsx",
    ]);
    for (const { command } of passes) {
      expect(command).toContain("--timeout=20000");
      expect(command).toContain("--parallel ");
      expect(command).not.toContain("--retry");
    }

    const added = await run({
      test: { testTimeout: 1000, exclude: ["src/b.*"] },
    });
    expect(added.passes.flatMap((it) => it.files)).toEqual(["src/a.spec.ts"]);
    expect(added.passes[0].command).toContain("--timeout=1000");
  });

  it("limits the processes and retries in Lore CI, unless the app says otherwise", async () => {
    const [server] = (await run({}, "1")).passes;
    expect(server.command).toMatch(/--parallel=[1-4] /);
    expect(server.command).toContain("--retry=2 ");

    const own = await run({ test: { maxWorkers: 7, retry: 0 } }, "1");
    expect(own.passes[0].command).toContain("--parallel=7 ");
    expect(own.passes[0].command).toContain("--retry=0 ");
  });

  it("gives each pass the number of processes and of retries", async () => {
    const { passes, message } = await run({
      test: { maxWorkers: 4, retry: 2 },
    });

    expect(message).toBeUndefined();
    expect(passes).toHaveLength(2);
    for (const { command } of passes) {
      expect(command).toContain("--parallel=4 ");
      expect(command).toContain("--retry=2 ");
    }
  });

  it("accepts the packages to inline, which Bun loads as they are", async () => {
    const { passes, message } = await run({
      test: { server: { deps: { inline: ["@alepha/ui"] } } },
    });

    expect(message).toBeUndefined();
    expect(passes).toHaveLength(2);
    expect(passes[0].command).toContain("--parallel ");
    expect(passes[0].command).not.toContain("--retry");
  });

  it("gives an entry without `extends` none of the shared options", async () => {
    const { passes } = await run({
      test: {
        env: { SHARED: "1" },
        testTimeout: 9000,
        projects: [{ test: { include: ["src/a.spec.ts"] } }],
      },
    });

    expect(passes).toHaveLength(1);
    expect(passes[0].env?.SHARED).toBeUndefined();
    expect(passes[0].command).not.toContain("--timeout");
  });

  it("applies the polyfills and the browser's entries to a jsdom entry written by hand", async () => {
    const { passes } = await run({
      test: { projects: [{ test: { environment: "jsdom" } }] },
    });

    expect(passes[0].command).toContain("--conditions=browser");
    expect(passes[0].bunfig).toMatch(/preload = \[".*vitest\/setup\.ts"\]/);
  });

  it("runs every spec in the environment `test` names", async () => {
    for (const environment of ["node", "jsdom"]) {
      const { passes } = await run({ test: { environment } });
      expect(passes).toHaveLength(1);
      expect(passes[0].files).toEqual([
        "src/a.spec.ts",
        "src/b.browser.spec.tsx",
      ]);
      expect(passes[0].bunfig).toContain(`environment = "${environment}"`);
    }
  });

  it("refuses by name, before any spec runs, what Bun cannot run", async () => {
    const project = (entry: unknown) => ({ projects: [entry] });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ pool: "forks", bail: 1 }, "test.pool, test.bail in"],
      [{ retry: { count: 2 } }, "test.retry in"],
      [{ maxWorkers: "50%" }, 'test.maxWorkers ("50%")'],
      [{ server: { debug: {} } }, "test.server.debug"],
      [{ server: { deps: { external: ["x"] } } }, "test.server.deps.external"],
      [{ environment: "happy-dom" }, 'test.environment ("happy-dom")'],
      [project("packages/*"), 'test.projects[0] ("packages/*")'],
      [project(() => ({})), "test.projects[0]"],
      [project({ extends: "./x.ts" }), "test.projects[0].extends"],
      [project({ define: {} }), "test.projects[0].define"],
      [project({ plugins: [{ name: "x" }] }), 'test.projects[0].plugins ("x")'],
      [project({ resolve: { alias: {} } }), "test.projects[0].resolve.alias"],
      [project({ test: { globals: true } }), "test.projects[0].test.globals"],
      [
        project({ test: { environment: "edge-runtime" } }),
        'test.projects[0].test.environment ("edge-runtime")',
      ],
      [
        project({ test: { execArgv: ["--expose-gc"] } }),
        'test.projects[0].test.execArgv ("--expose-gc")',
      ],
    ];
    for (const [test, expected] of cases) {
      const { passes, message } = await run({ test });
      expect(message).toContain(expected);
      expect(message).toContain('does not work on toolchain "bun"');
      expect(passes).toEqual([]);
    }
  });

  it("has a type for each option it accepts", async () => {
    // An app on `bun` has no Vitest: this file is what types its config.
    const types = await readFile(
      new URL("../../../../assets/types/vitest/config.d.ts", import.meta.url),
      "utf8",
    );
    const { message } = await run({ test: { unknown: 1 } });
    const accepted = /test accepts (.*)\.$/.exec(message)![1].split(", ");

    expect(accepted).toContain("retry");
    for (const option of accepted) {
      expect(types).toContain(`  ${option}?: `);
    }
  });

  it("refuses two entries with one name", async () => {
    const { message } = await run({ test: { projects: [{}, {}] } });
    expect(message).toContain('are named "server"');
  });

  it("names each file and option it does not read, in one warning", async () => {
    expect((await run()).warnings).toEqual([]);

    await write("bunfig.toml", "[install]\nregistry = 'x'\n");
    expect((await run()).warnings).toEqual([]);

    await write("bunfig.toml", "[test]\npreload = ['./x.ts']\n");
    await write("vitest.config.ts");
    await write("vite.config.mjs");
    const { warnings } = await run({ vite: { plugins: [{ name: "x" }] } });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "vite.config.mjs, vitest.config.ts, `vite.plugins` of alepha.config.ts, [test] of bunfig.toml.",
    );
  });

  it("adds BUN_TEST_ARGS last to each pass, and refuses VITEST_ARGS", async () => {
    vi.stubEnv("BUN_TEST_ARGS", "--bail --retry=2");
    const { passes } = await run();
    expect(passes).toHaveLength(2);
    for (const { command } of passes) {
      expect(command).toMatch(/ --bail --retry=2$/);
    }

    vi.stubEnv("VITEST_ARGS", "--bail 1");
    const refused = await run();
    expect(refused.message).toContain("use BUN_TEST_ARGS");
    expect(refused.passes).toEqual([]);
  });
});
