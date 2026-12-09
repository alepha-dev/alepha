import { AlephaLoreCli } from "@alepha/lore/cli";
import { ProjectController } from "@lore/core/api";
import { ExportBundleReader } from "@lore/core/testing";
import { Alepha, AlephaError, z } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  CliProvider,
  type CommandError,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The export commands (#E198, #Q4840) against the real Lore app, over HTTP,
 * with a real API key: each starts the export job, waits for it, and saves
 * the file the download link serves.
 */
const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

interface TestContext {
  alepha: Alepha;
  hostname: string;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  bootLore(alepha, ["api", "mcp"]);

  await alepha.start();

  return {
    alepha,
    hostname: alepha.inject(NodeHttpServerProvider).hostname,
  };
};

const cliFor = (ctx: TestContext, token: string, project: string) => {
  const cli = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      LORE_API_KEY: token,
      LORE_URL: ctx.hostname,
      LORE_PROJECT: project,
      HOME: "/nonexistent",
    },
  })
    .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
    .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
    .with(AlephaLoreCli);

  const out = cli.inject(MemoryOutputProvider);
  const fs = cli.inject(MemoryFileSystemProvider);

  const command = (path: string) => {
    const [subject, ...verbs] = path.split(" ");
    const all = cli.primitives<any>("$command");
    // A top-level command: `export` is also `folio export`'s and
    // `epic export`'s name.
    const nested = new Set(all.flatMap((it: any) => it.children ?? []));
    let found = all.find((it: any) => it.name === subject && !nested.has(it));
    for (const verb of verbs) {
      found = found?.children.find((it: any) => it.name === verb);
    }
    if (!found) {
      throw new AlephaError(`No command ${path}`);
    }
    return found;
  };

  const run = async (path: string, argv: string[] = []): Promise<string> => {
    out.clear();
    await cli.inject(CliProvider).run(command(path), { argv, root: "/work" });
    return out.text;
  };

  const json = async (path: string, argv: string[] = []) =>
    JSON.parse(await run(path, [...argv, "--output", "json"]));

  const fail = async (path: string, argv: string[] = []) => {
    out.clear();
    const error = await cli
      .inject(CliProvider)
      .run(command(path), { argv, root: "/work" })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    return error as CommandError | undefined;
  };

  return { cli, run, json, fail, fs };
};

/**
 * `lore export`, `lore epic export` and `lore folio export --md` (#Q4840).
 */
describe("lore export", () => {
  let ctx: TestContext;
  const clis: Alepha[] = [];

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    for (const cli of clis.splice(0)) {
      await cli.stop();
    }
    await ctx.alepha.stop();
  });

  const ownProject = async () => {
    const fake = ctx.alepha.inject(FakeProvider).generate(userDataSchema);
    const user = (
      await ctx.alepha
        .inject(AdminUserController)
        .createUser.fetch(
          { body: { ...fake, roles: ["user"] } },
          { user: adminUser },
        )
    ).data;
    const owner = { id: user.id, roles: user.roles };
    const project = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title: "Exports",
            capabilities: [{ key: "plan" }, { key: "remember" }],
          },
        },
        { user: owner },
      );
    const key = await ctx.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch(
        { body: { name: "lore cli export" } },
        { user: owner },
      );
    const lore = cliFor(ctx, key.data.token, project.data.slug);
    clis.push(lore.cli);
    return { owner, project: project.data, lore };
  };

  const text = async (fs: MemoryFileSystemProvider, path: string) =>
    new TextDecoder().decode(await fs.readFile(path));

  const zipOf = async (fs: MemoryFileSystemProvider, path: string) =>
    new ExportBundleReader().files(
      new Uint8Array(await fs.readFile(path)) as Uint8Array<ArrayBuffer>,
    );

  it("exports a project, filtered, as a zip, as CSV, and prints the manifest", async () => {
    const { lore } = await ownProject();
    const epic = await lore.json("epic create", [
      "--title",
      "Cart",
      "--description",
      "The cart.",
    ]);
    await lore.json("quest create", [
      "--area",
      "web",
      "--priority",
      "medium",
      "--title",
      "Pay",
      "--description",
      "Pay for the cart.",
      "--epic",
      String(epic.number),
    ]);
    await lore.json("quest create", [
      "--area",
      "web",
      "--priority",
      "medium",
      "--title",
      "Loose",
      "--description",
      "Not in the epic.",
    ]);
    await lore.json("folio create", [
      "--title",
      "Design",
      "--summary",
      "How.",
      "--content",
      "# Design\n\nThe cart.",
      "--epic",
      String(epic.number),
    ]);

    const saved = await lore.run("export", []);
    expect(saved).toMatch(
      /Saved \/work\/.+\.zip \(2 quests, 1 epic, 1 folio\)/,
    );
    const path = saved.match(/Saved (\S+)/)![1];
    const files = await zipOf(lore.fs, path);
    expect([...files.keys()].sort()).toEqual([
      "epics/E1.md",
      "folios/F1.md",
      "manifest.json",
      "quests/Q1.md",
      "quests/Q2.md",
    ]);

    const manifest = await lore.json("export", [
      "--quests",
      "--epic",
      `E${epic.number}`,
      "-o",
      "cart.zip",
    ]);
    expect(manifest).toMatchObject({
      kinds: ["quests"],
      filters: { epic: epic.number },
      counts: { quests: 1 },
    });
    expect([...(await zipOf(lore.fs, "/work/cart.zip")).keys()].sort()).toEqual(
      ["manifest.json", "quests/Q1.md"],
    );

    await lore.run("export", ["--format", "csv", "-o", "quests.csv"]);
    const csv = await text(lore.fs, "/work/quests.csv");
    expect(csv).toContain("Pay");
    expect(csv).toContain("Loose");

    const refused = await lore.fail("export", ["--folios", "--format", "csv"]);
    expect(refused?.message).toMatch(/csv/);
  });

  it("exports an epic with its quests and folios, and one folio as Markdown", async () => {
    const { lore } = await ownProject();
    const epic = await lore.json("epic create", [
      "--title",
      "Cart",
      "--description",
      "The cart.",
    ]);
    await lore.json("quest create", [
      "--area",
      "web",
      "--priority",
      "medium",
      "--title",
      "Pay",
      "--description",
      "Pay for the cart.",
      "--epic",
      String(epic.number),
    ]);
    await lore.json("quest create", [
      "--area",
      "web",
      "--priority",
      "medium",
      "--title",
      "Loose",
      "--description",
      "Not in the epic.",
    ]);
    const folio = await lore.json("folio create", [
      "--title",
      "Design: the cart",
      "--summary",
      "How.",
      "--content",
      "The cart, drawn.",
      "--epic",
      String(epic.number),
    ]);

    const saved = await lore.run("epic export", [`E${epic.number}`]);
    expect(saved).toContain(`Saved /work/E${epic.number}.zip`);
    expect(
      [...(await zipOf(lore.fs, `/work/E${epic.number}.zip`)).keys()].sort(),
    ).toEqual(["epics/E1.md", "folios/F1.md", "manifest.json", "quests/Q1.md"]);

    const md = await lore.run("folio export", [
      `F${folio.shortId}`,
      "--md",
      "-o",
      "notes/",
    ]);
    expect(md).toContain(`Saved /work/notes/F${folio.shortId}.md`);
    const written = new ExportBundleReader().frontmatter(
      await text(lore.fs, `/work/notes/F${folio.shortId}.md`),
    );
    expect(written.fields).toMatchObject({ title: "Design: the cart" });
    expect(written.body).toContain("The cart, drawn.");

    const neither = await lore.fail("folio export", [`F${folio.shortId}`]);
    expect(neither?.message).toMatch(/--csv.*--md/);

    const missing = await lore.fail("folio export", ["F99", "--md"]);
    expect(missing?.message).toMatch(/F99 was left out/);
    expect(lore.fs.wasWritten("/work/F99.zip")).toBe(false);
    expect(lore.fs.wasWritten("/work/F99.md")).toBe(false);
  });
});
