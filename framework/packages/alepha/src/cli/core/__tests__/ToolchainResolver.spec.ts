import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../config/defineConfig.ts";
import { VerifyCommand } from "../commands/verify.ts";
import type { Toolchain } from "../schemas/toolchainSchema.ts";
import { ToolchainResolver } from "../services/ToolchainResolver.ts";
import {
  type WorkspaceAppConfig,
  WorkspaceApps,
} from "../services/WorkspaceApps.ts";

const REPO = {
  "/repo/package.json": '{ "workspaces": ["apps/*", "packages/*"] }',
  "/repo/yarn.lock": "",
  "/repo/apps/web/package.json": "{}",
  "/repo/packages/shared/package.json": "{}",
};

describe("ToolchainResolver", () => {
  // The run itself may be one that compares the two toolchains.
  beforeEach(() => {
    vi.stubEnv("ALEPHA_TOOLCHAIN", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /**
   * `configs` holds the toolchain each folder's `alepha.config.ts` sets: none
   * for `undefined`, and an `Error` for a config that does not load.
   */
  const create = async (
    configs: Record<string, Toolchain | undefined | Error>,
    files: Record<string, string> = REPO,
    env: Record<string, string> = {},
  ) => {
    // The files are in memory, so a config cannot be imported.
    class TestWorkspaceApps extends WorkspaceApps {
      public override async readConfig(
        app: string,
      ): Promise<WorkspaceAppConfig> {
        const config = configs[app];
        if (config instanceof Error) {
          throw config;
        }
        return { toolchain: config };
      }
    }
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent", ...env } })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({ provide: WorkspaceApps, use: TestWorkspaceApps });
    const fs = alepha.inject(MemoryFileSystemProvider);
    for (const folder of Object.keys(configs)) {
      await fs.writeFile(`${folder}/alepha.config.ts`, "");
    }
    for (const [path, content] of Object.entries(files)) {
      await fs.writeFile(path, content);
    }
    return { alepha, toolchain: alepha.inject(ToolchainResolver) };
  };

  it("is node when nothing is set", async () => {
    const { toolchain } = await create({ "/app": undefined }, {});
    expect(await toolchain.resolve("/app")).toBe("node");
    expect(await toolchain.resolve("/no-config")).toBe("node");
  });

  it("is what the config sets", async () => {
    const { toolchain } = await create({ "/app": "bun" }, {});
    expect(await toolchain.resolve("/app")).toBe("bun");
  });

  it("follows the workspace root, from an app that sets nothing and from a package with no config", async () => {
    const { toolchain } = await create({
      "/repo": "bun",
      "/repo/apps/web": undefined,
    });
    expect(await toolchain.resolve("/repo/apps/web")).toBe("bun");
    expect(await toolchain.resolve("/repo/packages/shared")).toBe("bun");
  });

  it("accepts an app that repeats its root", async () => {
    const { toolchain } = await create({
      "/repo": "bun",
      "/repo/apps/web": "bun",
    });
    expect(await toolchain.resolve("/repo/apps/web")).toBe("bun");
  });

  it("refuses an app that disagrees with its root, naming both files", async () => {
    for (const root of [{ "/repo": "node" as const }, {}]) {
      const { toolchain } = await create({ ...root, "/repo/apps/web": "bun" });
      await expect(toolchain.resolve("/repo/apps/web")).rejects.toThrow(
        /\/repo\/apps\/web\/alepha\.config\.ts sets toolchain: "bun".*\(\/repo\/alepha\.config\.ts\)/,
      );
    }
  });

  it("does not follow a folder above that is not its workspace root", async () => {
    const { toolchain } = await create(
      { "/repo": "bun" },
      { ...REPO, "/repo/elsewhere/package.json": "{}" },
    );
    expect(await toolchain.resolve("/repo/elsewhere")).toBe("node");
  });

  it("lets ALEPHA_TOOLCHAIN override every config, a disagreement included", async () => {
    vi.stubEnv("ALEPHA_TOOLCHAIN", "node");
    const { toolchain } = await create({
      "/repo": undefined,
      "/repo/apps/web": "bun",
    });
    expect(await toolchain.resolve("/repo/apps/web")).toBe("node");
  });

  it("refuses another value of ALEPHA_TOOLCHAIN by name, and reads an empty one as unset", async () => {
    const wrong = await create({}, {}, { ALEPHA_TOOLCHAIN: "deno" });
    await expect(wrong.toolchain.resolve("/app")).rejects.toThrow(
      'ALEPHA_TOOLCHAIN is "deno": expected "node" or "bun"',
    );
    const empty = await create({}, {}, { ALEPHA_TOOLCHAIN: "" });
    expect(await empty.toolchain.resolve("/app")).toBe("node");
  });

  it("minds a root config that does not load only when it names a toolchain", async () => {
    const { toolchain } = await create({ "/repo": new Error("boom") });
    expect(await toolchain.resolve("/repo/apps/web")).toBe("node");

    const commented = await create({ "/repo": new Error("boom") });
    await commented.alepha
      .inject(MemoryFileSystemProvider)
      .writeFile("/repo/alepha.config.ts", '{\n  // toolchain: "bun",\n}');
    expect(await commented.toolchain.resolve("/repo/apps/web")).toBe("node");

    const other = await create({ "/repo": new Error("boom") });
    await other.alepha
      .inject(MemoryFileSystemProvider)
      .writeFile("/repo/alepha.config.ts", 'toolchain: "bun"');
    await expect(other.toolchain.resolve("/repo/apps/web")).rejects.toThrow(
      /\/repo\/alepha\.config\.ts does not load.*boom/,
    );
  });

  it("stops `alepha verify` at the root before its first step", async () => {
    const { alepha } = await create({ "/repo/apps/web": "bun" });

    await expect(
      alepha
        .inject(CliProvider)
        .run(alepha.inject(VerifyCommand).verify, { root: "/repo" }),
    ).rejects.toThrow("/repo/apps/web/alepha.config.ts");
    expect(alepha.inject(MemoryShellProvider).calls).toEqual([]);
  });

  it("is refused by name in the config when it is neither", () => {
    expect(() => defineConfig({ toolchain: "bun" })).not.toThrow();
    expect(() => defineConfig({ toolchain: "deno" as never })).toThrow(
      /toolchain: .*"node".*"bun"/,
    );
  });
});
