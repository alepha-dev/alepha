import { AlephaLoreCli } from "@alepha/lore/cli";
import { ProjectController, ProjectMergeService } from "@lore/core/api";
import { FolioAttachmentController, FolioController } from "@lore/remember/api";
import { FolioTools } from "@lore/remember/mcp";
import { Alepha, AlephaError, z } from "alepha";
import { files } from "alepha/api/files";
import { ApiKeyController } from "alepha/api/keys";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import {
  CliProvider,
  ConsoleOutputProvider,
  MemoryOutputProvider,
} from "alepha/command";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  currentUserAtom,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

const userDataSchema = z.object({ username: z.string(), email: z.email() });
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

class Rows {
  public readonly files = $repository(files);
}

/**
 * A folio that is a file (#Q5961), against the real app: created and fetched
 * by the CLI over HTTP, then read, renamed, embedded, merged and purged.
 */
describe("a file folio", () => {
  let alepha: Alepha;
  let folios: FolioController;
  const clis: Alepha[] = [];

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    bootLore(alepha, ["api", "mcp"]);
    alepha.with(Rows);
    await alepha.start();
    folios = alepha.inject(FolioController);
  });

  afterEach(async () => {
    for (const cli of clis.splice(0)) await cli.stop();
    await alepha.stop();
  });

  const aMember = async (title: string) => {
    const created = await alepha.inject(AdminUserController).createUser.fetch(
      {
        body: {
          ...alepha.inject(FakeProvider).generate(userDataSchema),
          roles: ["user"],
        },
      },
      { user: adminUser },
    );
    const user: UserAccountToken = {
      id: created.data.id,
      roles: created.data.roles,
    };
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: { title, capabilities: [{ key: "remember" }, { key: "plan" }] },
        },
        { user },
      )
    ).data;
    const key = await alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "cli" } }, { user });
    const cli = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        LORE_API_KEY: key.data.token,
        LORE_URL: alepha.inject(NodeHttpServerProvider).hostname,
        LORE_PROJECT: project.slug,
        HOME: "/nonexistent",
      },
    })
      .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
      .with({ provide: ConsoleOutputProvider, use: MemoryOutputProvider })
      .with(AlephaLoreCli);
    clis.push(cli);
    const out = cli.inject(MemoryOutputProvider);
    const fs = cli.inject(MemoryFileSystemProvider);
    const run = async (verb: string, argv: string[]) => {
      const folio = cli
        .primitives<any>("$command")
        .find((it: any) => it.name === "folio");
      const command = folio?.children.find((it: any) => it.name === verb);
      if (!command) throw new AlephaError(`No command folio ${verb}`);
      out.clear();
      await cli.inject(CliProvider).run(command, { argv, root: "/work" });
      return out.text;
    };
    return { user, project, token: key.data.token, run, fs };
  };

  const aFile = async (
    member: Awaited<ReturnType<typeof aMember>>,
    name = "network.png",
  ) => {
    await member.fs.writeFile(`/work/${name}`, "the bytes");
    const created = JSON.parse(
      await member.run("create", [
        "--file",
        `./${name}`,
        "--summary",
        "The network, drawn.",
        "--output",
        "json",
      ]),
    );
    return folios.getDetail.run(
      { params: { id: created.id }, query: {} },
      { user: member.user },
    );
  };

  it("is created and downloaded by the CLI, under the file's own name", async ({
    expect,
  }) => {
    const member = await aMember("Drawings");
    const folio = await aFile(member);
    expect(folio).toMatchObject({
      type: "file",
      title: "network.png",
      content: "",
      metadata: {
        file: { name: "network.png", mimeType: "image/png", size: 9 },
      },
    });

    expect(await member.run("get", [`F${folio.shortId}`])).toContain(
      "image/png",
    );
    await member.run("download", [`F${folio.shortId}`, "--out", "copy.png"]);
    expect(await member.fs.readTextFile("/work/copy.png")).toBe("the bytes");
  });

  it("is refused to a member of another project, bytes and all", async ({
    expect,
  }) => {
    const member = await aMember("Mine");
    const stranger = await aMember("Theirs");
    const folio = await aFile(member);
    const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/files/${folio.metadata!.file!.id}`;
    const read = async (token: string) =>
      (await fetch(url, { headers: { authorization: `Bearer ${token}` } }))
        .status;
    expect(await read(member.token)).toBe(200);
    expect(await read(stranger.token)).toBe(403);
    await expect(
      folios.getDetail.run(
        { params: { id: folio.id }, query: {} },
        { user: stranger.user },
      ),
    ).rejects.toThrow();
  });

  it("holds one file, once, and only its uploader's", async ({ expect }) => {
    const member = await aMember("Mine");
    const folio = await aFile(member);
    const again = (fileId: string, user = member.user) =>
      folios.create.run(
        {
          body: {
            projectId: member.project.id,
            title: "Again",
            type: "file",
            fileId,
          },
        },
        { user },
      );
    await expect(again(folio.metadata!.file!.id)).rejects.toThrow(
      "already belongs to a folio",
    );
    const theirs = await alepha.inject(Rows).files.create({
      bucket: "archive-blobs",
      blobId: "theirs",
      name: "theirs.pdf",
      mimeType: "application/pdf",
      size: 1,
      creator: crypto.randomUUID(),
    });
    await expect(again(theirs.id)).rejects.toThrow("not found");

    await expect(
      alepha
        .inject(FolioAttachmentController)
        .deleteAttachment.run(
          { params: { id: folio.metadata!.file!.id } },
          { user: member.user },
        ),
    ).rejects.toThrow("delete the folio instead");
  });

  it("has no text to edit, pin or encrypt, and says so", async ({ expect }) => {
    const member = await aMember("Mine");
    const folio = await aFile(member);
    const update = (body: Record<string, unknown>) =>
      folios.update.run(
        { params: { id: folio.id }, body },
        { user: member.user },
      );
    for (const body of [
      { content: "text" },
      { pinned: true },
      { protected: true, content: "x" },
    ]) {
      await expect(update(body)).rejects.toThrow("This folio is a file");
    }
    const renamed = await update({ title: "Network" });
    expect(renamed.title).toBe("Network");
    const history = await folios.listHistory.run(
      { params: { id: folio.id } },
      { user: member.user },
    );
    expect(history[0].titleSnapshot).toBe("Network");
  });

  it("comes back from Recently deleted, and its bytes go with the purge", async ({
    expect,
  }) => {
    const member = await aMember("Mine");
    const folio = await aFile(member);
    const fileId = folio.metadata!.file!.id;
    const params = { id: folio.id };
    const body = { projectId: member.project.id };
    const as = { user: member.user };
    const stored = () =>
      alepha.inject(Rows).files.findOne({ where: { id: { eq: fileId } } });

    await folios.delete.run({ params }, as);
    expect(await stored()).toBeDefined();
    await folios.restoreFolio.run({ params, body }, as);
    const back = await folios.getDetail.run({ params, query: {} }, as);
    expect(back.metadata?.file?.id).toBe(fileId);

    await folios.delete.run({ params }, as);
    await folios.purgeFolio.run({ params, body }, as);
    expect(await stored()).toBeUndefined();
  });

  it("is a link of the text that embeds it, and says what it holds to the page that shows it", async ({
    expect,
  }) => {
    const member = await aMember("Mine");
    const as = { user: member.user };
    const folio = await aFile(member);
    const text = await folios.create.run(
      {
        body: {
          projectId: member.project.id,
          title: "Hosting",
          content: `The plan: ![[#F${folio.shortId}]]`,
        },
      },
      as,
    );
    const links = await folios.getLinks.run({ params: { id: folio.id } }, as);
    expect(links.inbound.map((it) => it.shortId)).toEqual([text.shortId]);

    const [ref] = await folios.listFolioRefs.run(
      {
        params: { projectId: member.project.id },
        query: { shortIds: String(folio.shortId) },
      },
      as,
    );
    expect(ref.file).toMatchObject({ mimeType: "image/png", size: 9 });
    const tree = await folios.tree.run(
      { params: { projectId: member.project.id } },
      as,
    );
    expect(tree.map((it) => it.file?.name)).toEqual(
      expect.arrayContaining(["network.png", undefined]),
    );
  });

  it("is handed to an agent as command lines", async ({ expect }) => {
    const member = await aMember("Mine");
    const folio = await aFile(member);
    const tools = alepha.inject(FolioTools);
    const call = (tool: any, params: Record<string, unknown>) =>
      alepha.context.run(async () => {
        alepha.store.set(currentUserAtom, member.user);
        return await tool.execute({ project: member.project.id, ...params });
      });
    const read = await call(tools.folio_get, { shortId: folio.shortId });
    expect(read.file).toMatchObject({
      name: "network.png",
      mimeType: "image/png",
      download: `lore folio download ${folio.shortId} --project ${member.project.id}`,
    });
    const add = await call(tools.folio_file_add, {
      file: "./my plan.pdf",
      summary: "The plan.",
    });
    expect(add.command).toBe(
      `lore folio create --file './my plan.pdf' --project ${member.project.id} --summary 'The plan.'`,
    );
  });

  it("moves with its project's merge", async ({ expect }) => {
    const target = await aMember("Target");
    const source = await aMember("Source");
    const folio = await aFile(source);
    await alepha
      .inject(ProjectMergeService)
      .merge(source.project.id, target.project.id);
    const moved = await folios.getDetail.run(
      { params: { id: folio.id }, query: {} },
      { user: target.user },
    );
    expect(moved.projectId).toBe(target.project.id);
    expect(moved.metadata?.file).toMatchObject({
      id: folio.metadata!.file!.id,
      projectId: target.project.id,
    });
  });
});
