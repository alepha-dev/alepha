import { Alepha } from "alepha";
import { CliProvider } from "alepha/command";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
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
        // Warnings kept, in memory: the deprecated path warns (#Q5837).
        LOG_LEVEL: "warn",
        LORE_API_KEY: "k",
        LORE_URL: "",
        // Blanked: CI exports LORE_PROJECT for its own deploys.
        LORE_PROJECT: "",
        HOME: "/nonexistent",
        ...env,
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ShellProvider, use: MemoryShellProvider })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
    const logs = alepha.inject(MemoryDestinationProvider);
    const fs = alepha.inject(MemoryFileSystemProvider);
    const link = alepha.inject(LoreProjectLink);
    const client = alepha.inject(LoreClientService);
    const warnings = () =>
      logs.logs.filter((it) => it.level === "WARN").map((it) => it.message);
    return { alepha, fs, link, client, warnings };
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

  it("lives beside package.json (#Q5772)", async ({ expect }) => {
    const { fs, link } = await create();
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

  it("still reads .alepha/lore.json alone, warning once to move it (#Q5837)", async ({
    expect,
  }) => {
    const { alepha, fs, link, warnings } = await create();
    await fs.writeJsonFile("/repo/.alepha/lore.json", {
      project: "old",
      url: "https://lore.example.com",
      bareQuestRefs: true,
    });
    await fs.mkdir("/repo/src", { recursive: true });

    expect(await link.find("/repo/src")).toEqual({
      project: "old",
      url: "https://lore.example.com",
      path: "/repo/.alepha/lore.json",
      bareQuestRefs: true,
      apps: {},
    });
    await link.find("/repo");
    expect(warnings()).toEqual([
      "/repo/.alepha/lore.json is deprecated: move it to /repo/lore.json (git mv .alepha/lore.json lore.json).",
    ]);
    // On stderr, read before the CLI moves its logs there: --output json
    // stays clean.
    expect(alepha.store.get("alepha.logger.stream")).toBe("stderr");
  });

  it("reads lore.json over .alepha/lore.json in one directory (#Q5837)", async ({
    expect,
  }) => {
    const { fs, link, warnings } = await create();
    await fs.writeJsonFile("/repo/.alepha/lore.json", {
      project: "old",
      url: "https://lore.old.test",
    });
    await fs.writeJsonFile("/repo/lore.json", { project: "new" });

    // The old file is ignored whole: not even its url fills in.
    expect(await link.find("/repo")).toEqual({
      project: "new",
      path: "/repo/lore.json",
      bareQuestRefs: false,
      apps: {},
    });
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("/repo/.alepha/lore.json is ignored");
  });

  it("resolves an old file and a new one in nested directories nearest-wins (#Q5837)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/.alepha/lore.json", {
      project: "outer",
      url: "https://lore.example.com",
    });
    await fs.writeJsonFile("/repo/app/lore.json", { project: "inner" });
    expect(await link.find("/repo/app")).toMatchObject({
      project: "inner",
      url: "https://lore.example.com",
      path: "/repo/app/lore.json",
    });

    await fs.writeJsonFile("/other/lore.json", {
      project: "outer",
      url: "https://lore.example.com",
    });
    await fs.writeJsonFile("/other/app/.alepha/lore.json", {
      project: "inner",
    });
    expect(await link.find("/other/app")).toMatchObject({
      project: "inner",
      url: "https://lore.example.com",
      path: "/other/app/.alepha/lore.json",
    });
  });

  it("writes lore.json beside an old file, keeping its keys (#Q5837)", async ({
    expect,
  }) => {
    const { fs, link, warnings } = await create();
    await fs.writeJsonFile("/repo/.alepha/lore.json", {
      project: "hello",
      bareQuestRefs: true,
      apps: { docs: ["docs"] },
    });

    expect(await link.write("/repo", "hello")).toBe("/repo/lore.json");
    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "hello",
      bareQuestRefs: true,
      apps: { docs: ["docs"] },
    });
    expect(warnings()).toEqual([
      "Carried the keys of /repo/.alepha/lore.json over to /repo/lore.json: delete the old file (git rm .alepha/lore.json).",
    ]);
    // The old file is left for the user to delete.
    expect(await fs.exists("/repo/.alepha/lore.json")).toBe(true);

    await expect(link.write("/repo", "other")).rejects.toThrow(
      'already links this directory to "hello"',
    );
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

  it("reads a URL project as its slug and its instance, path-mounted ones included (#Q5835)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://lore.example.com/acme",
    });
    expect(await link.find("/repo")).toEqual({
      project: "acme",
      url: "https://lore.example.com",
      path: "/repo/lore.json",
      bareQuestRefs: false,
      apps: {},
    });

    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://example.com/lore/acme/",
    });
    expect(await link.find("/repo")).toMatchObject({
      project: "acme",
      url: "https://example.com/lore",
    });

    // A bare origin names only the instance, like a file with only `url`.
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://lore.example.com/",
    });
    expect(await link.find("/repo")).toMatchObject({
      project: "",
      url: "https://lore.example.com",
    });

    // The same instance twice is fine.
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://lore.example.com/acme",
      url: "https://lore.example.com/",
    });
    expect(await link.find("/repo")).toMatchObject({
      project: "acme",
      url: "https://lore.example.com",
    });
  });

  it("takes the slug and the instance each from the nearest file naming it, a URL naming both (#Q5835)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://lore.example.com/outer",
    });
    await fs.writeJsonFile("/repo/app/lore.json", { project: "inner" });
    await fs.writeJsonFile("/repo/tool/lore.json", {
      project: "https://lore.acme.test/tool",
    });
    await fs.writeJsonFile("/repo/svc/lore.json", {
      url: "https://lore.other.test",
    });

    expect(await link.find("/repo/app")).toMatchObject({
      project: "inner",
      url: "https://lore.example.com",
      path: "/repo/app/lore.json",
    });
    expect(await link.find("/repo/tool")).toMatchObject({
      project: "tool",
      url: "https://lore.acme.test",
    });
    expect(await link.find("/repo/svc")).toMatchObject({
      project: "outer",
      url: "https://lore.other.test",
      path: "/repo/lore.json",
    });
  });

  it("refuses a url disagreeing with a URL project, and a malformed URL, naming the file (#Q5835)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://lore.example.com/acme",
      url: "https://lore.other.test",
    });
    await expect(link.find("/repo")).rejects.toThrow(
      "/repo/lore.json names two instances",
    );

    // The same instance, written another way, is not two.
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://Lore.Example.com/acme",
      url: "https://lore.example.com:443/",
    });
    expect((await link.find("/repo"))?.project).toBe("acme");

    for (const project of [
      "https://lore.example.com/acme?tab=quests",
      "https://lore.example.com/acme#top",
      "https://lore.example.com//acme",
      "https://lore.example.com/100%",
      "https://lore.example.com/a%2Fb",
      "https://",
    ]) {
      await fs.writeJsonFile("/repo/lore.json", { project });
      await expect(link.find("/repo"), project).rejects.toThrow(
        "/repo/lore.json",
      );
    }
  });

  it("keeps its overrides: LORE_PROJECT for the slug, LORE_URL for the instance, and refuses a broken link when read (#Q5835)", async ({
    expect,
  }) => {
    const linked = async (env: Record<string, string> = {}) => {
      const it = await create(env);
      await it.fs.writeJsonFile(`${process.cwd()}/lore.json`, {
        project: "https://lore.example.com/acme",
      });
      await it.alepha.start();
      return it;
    };

    const plain = await linked();
    expect(plain.client.resolveProject()).toBe("acme");
    expect(plain.client.instance()).toMatchObject({
      url: "https://lore.example.com",
    });

    const overridden = await linked({
      LORE_PROJECT: "other",
      LORE_URL: "https://lore.acme.test",
    });
    expect(overridden.client.resolveProject()).toBe("other");
    expect(overridden.client.instance()).toEqual({
      url: "https://lore.acme.test",
      from: "LORE_URL",
    });

    // The instance from LORE_URL, the slug from the file.
    const urlOnly = await linked({ LORE_URL: "https://lore.acme.test" });
    expect(urlOnly.client.resolveProject()).toBe("acme");
    expect(urlOnly.client.instance().url).toBe("https://lore.acme.test");

    // `lore({ url })`, a deploy's instance, wins over the file's too.
    const deploy = await linked();
    deploy.client.forDeploy("https://lore.deploy.test");
    expect(deploy.client.instance().url).toBe("https://lore.deploy.test");
    expect(deploy.client.resolveProject()).toBe("acme");

    const broken = await create();
    await broken.fs.writeJsonFile(`${process.cwd()}/lore.json`, {
      project: "https://lore.example.com/acme?x=1",
    });
    await broken.alepha.start();
    expect(() => broken.client.resolveProject()).toThrow("lore.json");
    expect(() => broken.client.instance()).toThrow("lore.json");
    expect(broken.client.resolveProject("flagged")).toBe("flagged");
    // A command reading the link for its extras refuses it too.
    await expect(broken.link.findReadable(process.cwd())).rejects.toThrow(
      "lore.json",
    );
    // `--force` writes a broken link anew.
    await expect(broken.link.write(process.cwd(), "acme")).rejects.toThrow(
      "lore.json",
    );
    await broken.link.write(process.cwd(), "acme", true);
    expect(await broken.fs.readJsonFile(`${process.cwd()}/lore.json`)).toEqual({
      project: "acme",
    });
  });

  it("relinks in the form the file uses, and a new file names the instance it knows (#Q5835)", async ({
    expect,
  }) => {
    const { fs, link } = await create();
    await fs.writeJsonFile("/repo/lore.json", {
      project: "https://example.com/lore/acme",
      apps: { docs: ["docs"] },
    });
    await expect(link.write("/repo", "other")).rejects.toThrow(
      'already links this directory to "acme"',
    );
    await link.write("/repo", "acme");
    await link.write("/repo", "other", true);
    expect(await fs.readJsonFile("/repo/lore.json")).toEqual({
      project: "https://example.com/lore/other",
      apps: { docs: ["docs"] },
    });

    // A slug file stays a slug file, and so does a file naming `url`.
    await fs.writeJsonFile("/slug/lore.json", { project: "acme" });
    await link.write("/slug", "acme", false, "https://lore.example.com");
    expect(await fs.readJsonFile("/slug/lore.json")).toEqual({
      project: "acme",
    });
    await fs.writeJsonFile("/url/lore.json", {
      url: "https://lore.example.com",
    });
    await link.write("/url", "acme", false, "https://lore.example.com");
    expect(await fs.readJsonFile("/url/lore.json")).toEqual({
      url: "https://lore.example.com",
      project: "acme",
    });

    // A new file with a known instance gets the URL form; without, the slug.
    await link.write("/new", "acme", false, "https://lore.example.com/");
    expect(await fs.readJsonFile("/new/lore.json")).toEqual({
      project: "https://lore.example.com/acme",
    });
    await link.write("/bare", "acme");
    expect(await fs.readJsonFile("/bare/lore.json")).toEqual({
      project: "acme",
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

  describe("with no lore.json naming a project (#Q6177)", () => {
    const cwd = process.cwd();

    it("takes the slugified name in package.json, after LORE_PROJECT and --project", async ({
      expect,
    }) => {
      const { alepha, fs, client } = await create();
      await fs.writeJsonFile(`${cwd}/package.json`, { name: "@acme/app" });
      await alepha.start();

      expect(client.resolveProject()).toBe("acme-app");
      expect(client.projectSource()).toEqual({
        project: "acme-app",
        from: `${cwd}/package.json`,
      });
      expect(client.resolveProject("other")).toBe("other");

      const named = await create({ LORE_PROJECT: "ci" });
      await named.fs.writeJsonFile(`${cwd}/package.json`, { name: "app" });
      await named.alepha.start();
      expect(named.client.resolveProject()).toBe("ci");
    });

    it("lets a lore.json above win over the app's own package.json", async ({
      expect,
    }) => {
      const { alepha, fs, client } = await create();
      await fs.writeJsonFile(`${cwd}/package.json`, { name: "web" });
      await fs.writeJsonFile("/lore.json", { project: "acme" });
      await alepha.start();

      expect(client.resolveProject()).toBe("acme");
    });

    it("still guesses when lore.json names only the instance", async ({
      expect,
    }) => {
      const { alepha, fs, client } = await create();
      await fs.writeJsonFile(`${cwd}/package.json`, { name: "acme" });
      await fs.writeJsonFile(`${cwd}/lore.json`, {
        url: "https://lore.example.com",
      });
      await alepha.start();

      expect(client.resolveProject()).toBe("acme");
      expect(client.hostname()).toBe("https://lore.example.com");
    });

    it("refuses a lore.json that is not JSON rather than guessing", async ({
      expect,
    }) => {
      const { alepha, fs, client } = await create();
      await fs.writeJsonFile(`${cwd}/package.json`, { name: "acme" });
      await fs.writeFile(`${cwd}/lore.json`, "{ project:");
      await alepha.start();

      expect(() => client.resolveProject()).toThrow(
        `${cwd}/lore.json is not valid JSON`,
      );
      expect(client.resolveProject("other")).toBe("other");
    });

    it("lore project create writes no file where package.json names the project (#Q6184)", async ({
      expect,
    }) => {
      const { alepha, fs } = await create();
      await fs.writeJsonFile(`${cwd}/package.json`, { name: "hello" });
      let slug = "hello";
      const command = alepha.inject(ProjectCommand);
      Object.assign(command, {
        projectApi: { createProject: async () => ({ id: 7, slug }) },
      });
      await alepha.start();
      const cli = alepha.inject(CliProvider);
      await cli.run(command.create, { argv: "hello" });
      expect(await fs.exists(`${cwd}/lore.json`)).toBe(false);

      // Lore gave it another slug.
      slug = "hello-2";
      await cli.run(command.create, { argv: "hello" });
      expect(await fs.readJsonFile(`${cwd}/lore.json`)).toMatchObject({
        project: expect.stringContaining("hello-2"),
      });
    });

    it("prefers the package.json at the root of the repository", async ({
      expect,
    }) => {
      const { fs, link } = await create();
      await fs.writeJsonFile("/package.json", { name: "outside" });
      await fs.writeJsonFile("/repo/package.json", { name: "acme" });
      await fs.writeJsonFile("/repo/apps/web/package.json", { name: "web" });

      // No repository: the nearest.
      expect((await link.findPackaged("/repo/apps/web"))?.project).toBe("web");

      await fs.writeFile("/repo/.git", "gitdir: /elsewhere");
      expect(await link.findPackaged("/repo/apps/web")).toEqual({
        project: "acme",
        path: "/repo/package.json",
      });

      // A root with no name leaves it to the nearest, never to a parent of
      // the repository.
      await fs.writeJsonFile("/repo/package.json", { private: true });
      expect((await link.findPackaged("/repo/apps/web"))?.project).toBe("web");
      await fs.writeJsonFile("/repo/apps/web/package.json", {});
      expect(await link.findPackaged("/repo/apps/web")).toBeUndefined();
    });
  });
});
