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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { TestCommand } from "../commands/test.ts";
import { SharedTools } from "../services/SharedTools.ts";

class FakeTools extends SharedTools {
  public override async bun(): Promise<string> {
    return "/tools/bun";
  }
}

class FailingShell extends MemoryShellProvider {
  public failing?: RegExp;

  public override async run(
    command: string,
    options?: Parameters<MemoryShellProvider["run"]>[1],
  ): Promise<string> {
    const output = await super.run(command, options);
    if (this.failing?.test(command)) {
      throw new Error("1 fail");
    }
    return output;
  }
}

describe('alepha test on toolchain "bun"', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "alepha-bun-test-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const write = async (...paths: string[]) => {
    for (const path of paths) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "");
    }
  };

  const create = () => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "info", ALEPHA_TOOLCHAIN: "bun" },
    })
      .with({ provide: FileSystemProvider, use: NodeFileSystemProvider })
      .with({ provide: ShellProvider, use: FailingShell })
      .with({ provide: SharedTools, use: FakeTools })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
    const shell = alepha.inject(FailingShell);
    return {
      alepha,
      shell,
      commands: () => shell.calls.map((it) => it.command),
      logs: () =>
        alepha.inject(MemoryDestinationProvider).logs.map((it) => it.message),
      test: (...argv: string[]) =>
        alepha
          .inject(CliProvider)
          .run(alepha.inject(TestCommand).test, { root, argv }),
    };
  };

  const files = async (command: string) =>
    (await readFile(/--files-from="([^"]+)"/.exec(command)![1], "utf8"))
      .trim()
      .split("\n");

  it("runs the server's specs, then the browser's, each with its own flags", async () => {
    await write(
      "src/user.spec.ts",
      "src/api/a.test.mts",
      "src/Login.browser.spec.tsx",
      "src/user.ts",
      "node_modules/lib/x.spec.ts",
    );
    const { test, commands } = create();
    await test();

    const [server, browser, ...rest] = commands();
    expect(rest).toEqual([]);
    expect(server).toMatch(
      /^"\/tools\/bun" test --no-env-file --globals=vitest --parallel --files-from=/,
    );
    expect(await files(server)).toEqual([
      "src/api/a.test.mts",
      "src/user.spec.ts",
    ]);
    expect(browser).toMatch(
      /^"\/tools\/bun" test --no-env-file --globals=vitest --parallel --conditions=browser --environment=jsdom --preload="[^"]+testing\/vitest\/setup\.ts" --files-from=/,
    );
    expect(await files(browser)).toEqual(["src/Login.browser.spec.tsx"]);
  });

  it("leaves the browser tests of alepha e2e out", async () => {
    await write("src/a.spec.ts", "e2e/home.spec.ts");
    await writeFile(
      join(root, "e2e/home.spec.ts"),
      'import "@playwright/test"',
    );
    const { test, commands } = create();
    await test();

    expect(await files(commands()[0])).toEqual(["src/a.spec.ts"]);
  });

  it("runs the only pass a filter matches", async () => {
    await write(
      "src/user.spec.ts",
      "src/auth/user.spec.ts",
      "src/Login.browser.spec.tsx",
    );
    const one = create();
    await one.test("Login.browser");
    expect(one.commands()).toHaveLength(1);
    expect(one.commands()[0]).toContain("--environment=jsdom");

    for (const filter of [
      "./src/auth",
      "src/auth/",
      join(root, "src/auth/user.spec.ts"),
    ]) {
      const { test, commands } = create();
      await test(filter);
      expect(await files(commands()[0])).toEqual(["src/auth/user.spec.ts"]);
    }
  });

  it("fails when nothing matches", async () => {
    await write("src/user.spec.ts");
    const { test, commands } = create();

    await expect(test("nope")).rejects.toThrow("No spec file matches nope.");
    expect(commands()).toEqual([]);
  });

  it("runs both passes and fails if either does", async () => {
    await write("src/a.spec.ts", "src/b.browser.spec.ts");
    for (const failing of [/bun-test-server/, /bun-test-browser/]) {
      const { test, commands, shell } = create();
      shell.failing = failing;
      await expect(test()).rejects.toThrow("failed");
      expect(commands()).toHaveLength(2);
    }
  });

  it("slices each pass, and accepts an empty slice", async () => {
    await write("src/a.spec.ts", "src/b.browser.spec.ts");
    const { test, commands } = create();
    await test("--shard", "2/3");

    for (const command of commands()) {
      expect(command).toContain("--shard=2/3 --pass-with-no-tests");
    }
  });

  it("refuses the flags that name something of Vitest", async () => {
    await write("src/a.spec.ts");
    for (const flag of ["--project web", "--config x.ts", "--coverage"]) {
      const { test, commands } = create();
      await expect(test(...flag.split(" "))).rejects.toThrow(
        `${flag.split(" ")[0]} does not work on toolchain "bun"`,
      );
      expect(commands()).toEqual([]);
    }
  });

  it("says when the app is built for another runtime", async () => {
    await write("src/a.spec.ts");
    const node = create();
    await node.test();
    expect(node.logs().at(-1)).toMatch(/built for node: `alepha e2e`/);

    const bun = create();
    defineConfig({ build: { runtime: ["bun", "node"] } })(bun.alepha);
    await bun.test();
    expect(bun.logs().join("\n")).not.toContain("alepha e2e");
  });
});
