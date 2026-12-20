import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  FileSystemProvider,
  MemoryFileSystemProvider,
  MemoryShellProvider,
  ShellProvider,
} from "alepha/system";
import { describe, it } from "vitest";

import { ProjectCommand } from "../commands/ProjectCommand.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreProjectLink } from "../services/LoreProjectLink.ts";

/**
 * `lore.json` links a directory to its Lore project (#Q2698): written
 * by `lore project create` and `link`, found walking up from the working
 * directory, and read after `--project` and `LORE_PROJECT`.
 */
describe("lore.json", () => {
  const create = async (env: Record<string, string> = {}) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: "k",
        LORE_URL: "",
        // Blanked: CI exports LORE_PROJECT for its own deploys.
        LORE_PROJECT: "",
        HOME: "/nonexistent",
        ...env,
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider });
    const fs = alepha.inject(MemoryFileSystemProvider);
    const link = alepha.inject(LoreProjectLink);
    const client = alepha.inject(LoreClientService);
    return { alepha, fs, link, client };
  };

  it("is found from a subdirectory, the nearest one winning", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", { project: "hello" });
    await fs.mkdir("/repo/infra/compose", { recursive: true });
    expect(await link.find("/repo/infra/compose")).toEqual({
      project: "hello",
      path: "/repo/lore.json",
      bareQuestRefs: false,
      apps: {},
    });
    await fs.writeJsonFile("/repo/infra/lore.json", {
      project: "inner",
    });
    expect((await link.find("/repo/infra/compose"))?.project).toBe("inner");
    expect(await link.find("/elsewhere")).toBeUndefined();
  });

  it("lives beside package.json, and no longer reads .alepha/lore.json (#Q5772)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/.alepha/lore.json", { project: "old" });
    expect(await link.find("/repo")).toBeUndefined();

    const path = await link.write("/repo", "hello");
    expect(path).toBe("/repo/lore.json");
    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "hello",
    });
    expect(await link.find("/repo")).toMatchObject({
      project: "hello",
      path: "/repo/lore.json",
    });
  });

  it("takes project and url each from the nearest file naming it (#Q4777)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "outer",
      url: "https://lore.example.com",
    });
    await fs.writeJsonFile("/repo/app/lore.json", { project: "inner" });
    await fs.writeJsonFile("/repo/tool/lore.json", {
      url: "https://lore.acme.test",
    });

    expect(await link.find("/repo/app")).toMatchObject({
      project: "inner",
      url: "https://lore.example.com",
      path: "/repo/app/lore.json",
    });
    expect(await link.find("/repo/tool")).toMatchObject({
      project: "outer",
      url: "https://lore.acme.test",
      path: "/repo/lore.json",
    });
  });

  it("reads bareQuestRefs only when it is true, and a relink keeps it (#E154)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "hello",
      bareQuestRefs: "yes",
    });
    expect((await link.find("/repo"))?.bareQuestRefs).toBe(false);

    await fs.writeJsonFile("/repo/lore.json", {
      project: "hello",
      bareQuestRefs: true,
    });
    await link.write("/repo", "hello");

    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "hello",
      bareQuestRefs: true,
    });
    expect((await link.find("/repo"))?.bareQuestRefs).toBe(true);
  });

  it("reads each app's paths, cleaned and sorted, and a relink keeps them (#Q3868)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    const apps = {
      Docs: ["packages/docs", " docs ", "docs", "", 7],
      web: "apps/web",
      api: [],
      shop: ["apps/shop\nrm"],
    };
    await fs.writeJsonFile("/repo/lore.json", {
      project: "hello",
      apps,
    });

    // One spelling per list, an app name as Lore keeps it, and nothing for
    // an entry that names no usable path.
    expect((await link.find("/repo"))?.apps).toEqual({
      docs: ["docs", "packages/docs"],
    });

    await link.write("/repo", "hello");
    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "hello",
      apps,
    });
  });

  it("comes after --project and LORE_PROJECT", async ({ expect }) => {
    const bare = await create();
    bare.link.linked = "from-file";
    expect(bare.client.resolveProject()).toBe("from-file");
    expect(bare.client.resolveProject("from-flag")).toBe("from-flag");

    const withEnv = await create({ LORE_PROJECT: "from-env" });
    withEnv.link.linked = "from-file";
    expect(withEnv.client.resolveProject()).toBe("from-env");

    const none = await create();
    expect(() => none.client.resolveProject()).toThrow("lore project link");
  });

  it("refuses to relink to another project without --force", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await link.write("/repo", "hello");
    await expect(link.write("/repo", "other")).rejects.toThrow(
      'already links this directory to "hello"',
    );
    await link.write("/repo", "other", true);
    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "other",
    });
  });

  it("lore project create makes a project with deploys on and links the directory", async ({
    expect,
  }) => {
    const { alepha, fs } = await create();
    const created: unknown[] = [];
    Object.assign(
      alepha.inject(ProjectCommand) as unknown as Record<string, unknown>,
      {
        projectApi: {
          createProject: async (request: { body: unknown }) => {
            created.push(request.body);
            return { id: 7, slug: "hello" };
          },
        },
      },
    );
    await alepha
      .inject(CliProvider)
      .run(alepha.inject(ProjectCommand).create, { argv: "hello" });
    expect(created).toEqual([
      {
        title: "hello",
        capabilities: [{ key: "ship", options: { deploy: true } }],
      },
    ]);
    expect(await fs.readJsonFile(`${process.cwd()}/lore.json`)).toEqual({
      project: "hello",
    });
  });
});
