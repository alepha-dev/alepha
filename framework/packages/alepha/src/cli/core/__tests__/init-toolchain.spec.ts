import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, expect, it } from "vitest";

import { InitCommand } from "../commands/init.ts";

describe("alepha init --toolchain", () => {
  const setup = async (files: Record<string, string> = {}) => {
    const alepha = Alepha.create()
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    await fs.writeFile(
      "/project/package.json",
      JSON.stringify({ name: "demo" }),
    );
    for (const [path, content] of Object.entries(files)) {
      await fs.writeFile(path, content);
    }
    const cli = alepha.inject(CliProvider);
    const command = alepha.inject(InitCommand);
    return {
      fs,
      shell: alepha.inject(MemoryShellProvider),
      init: (argv: string, root = "/project") =>
        cli.run(command.init, { root, argv }),
    };
  };

  for (const toolchain of ["bun", "node"]) {
    it(`writes ${toolchain} before the lint pass`, async () => {
      const { fs, init, shell } = await setup();
      let config: string | undefined;
      const run = shell.run.bind(shell);
      shell.run = async (command, ...rest) => {
        if (String(command).endsWith("run lint")) {
          config = fs.getFileContent("/project/alepha.config.ts");
        }
        return await run(command, ...rest);
      };

      await init(`--toolchain ${toolchain}`);

      expect(config).toMatch(new RegExp(`^  toolchain: "${toolchain}",$`, "m"));
    });
  }

  it("shows the setting commented without the flag, whatever --pm says", async () => {
    const { fs, init } = await setup();

    await init("--pm bun");

    const config = fs.getFileContent("/project/alepha.config.ts");
    expect(config).toMatch(/^ {2}\/\/ toolchain: "bun",$/m);
    expect(config).not.toMatch(/^ {2}toolchain:/m);
  });

  it("refuses a config it would not touch, and changes nothing", async () => {
    const { fs, init, shell } = await setup({
      "/project/alepha.config.ts": "export default {};\n",
    });

    await expect(init("--toolchain bun")).rejects.toThrow(
      'Add toolchain: "bun" to it.',
    );
    expect(await fs.exists("/project/tsconfig.json")).toBe(false);
    expect(shell.calls).toEqual([]);

    await init("--toolchain bun --force");
    expect(fs.getFileContent("/project/alepha.config.ts")).toContain(
      '\n  toolchain: "bun",\n',
    );
  });

  it("is refused in a package of a workspace", async () => {
    const { init } = await setup({
      "/project/package.json": JSON.stringify({
        name: "root",
        workspaces: ["apps/*"],
      }),
      "/project/yarn.lock": "",
      "/project/apps/web/package.json": JSON.stringify({ name: "web" }),
    });

    await expect(init("--toolchain bun", "/project/apps/web")).rejects.toThrow(
      "alepha.config.ts of the workspace root",
    );
  });
});
