import { MemberFeed, ProjectController } from "@lore/core/api";
import type { MemberFeedFrame } from "@lore/core/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  DirectoryController,
  FolioController,
  FolioTableController,
  LoreRememberApi,
} from "../src/api/index.ts";
import type { FolioChangedFrame } from "../src/api/schemas/folioChangedFrame.ts";

/**
 * The live feed, recorded instead of sent.
 */
class RecordingFeed extends MemberFeed {
  public sent: Array<{ userIds: string[]; frame: MemberFeedFrame }> = [];

  public override async emit(
    userIds: string[],
    frame: MemberFeedFrame,
  ): Promise<void> {
    this.sent.push({ userIds, frame });
  }

  /**
   * The folio frames sent since the last call.
   */
  public take(): FolioChangedFrame[] {
    const frames = this.sent
      .filter((it) => it.frame.kind === "folio.changed")
      .map((it) => it.frame.data as unknown as FolioChangedFrame);
    this.sent = [];
    return frames;
  }
}

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

/**
 * Every write to a folio tells the members who may read it (#Q5959).
 */
describe("the live folio frame", () => {
  let alepha: Alepha;
  let feed: RecordingFeed;
  let owner: { id: string; roles: string[] };
  let projectId: number;
  let folios: FolioController;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with({ provide: MemberFeed, use: RecordingFeed });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LoreRememberApi);
    await alepha.start();
    feed = alepha.inject(MemberFeed) as RecordingFeed;
    folios = alepha.inject(FolioController);
    const created = await alepha.inject(AdminUserController).createUser.fetch(
      {
        body: {
          ...alepha.inject(FakeProvider).generate(userDataSchema),
          roles: ["user"],
        },
      },
      { user: adminUser },
    );
    owner = { id: created.data.id, roles: created.data.roles };
    const project = await alepha
      .inject(ProjectController)
      .createProject.fetch({ body: { title: "Live" } }, { user: owner });
    projectId = project.data.id;
    feed.take();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const create = async (body: Record<string, unknown> = {}) => {
    const folio = await folios.create.fetch(
      { body: { projectId, title: "Notes", ...body } },
      { user: owner },
    );
    return folio.data;
  };

  it("is sent to the project's readers, with the folio and its new date", async ({
    expect,
  }) => {
    const folio = await create({ content: "one" });
    expect(feed.sent.at(-1)?.userIds).toEqual([owner.id]);
    expect(feed.take()).toEqual([
      {
        projectId,
        folioId: folio.id,
        updatedAt: folio.updatedAt,
        tree: true,
        userId: owner.id,
      },
    ]);
  });

  it("carries the date the save answered with, and leaves the tree alone", async ({
    expect,
  }) => {
    const folio = await create({ content: "one" });
    feed.take();
    const saved = await folios.update.fetch(
      { params: { id: folio.id }, body: { content: "two" } },
      { user: owner },
    );
    const [frame, ...rest] = feed.take();
    expect(rest).toEqual([]);
    expect(frame.updatedAt).toBe(saved.data.updatedAt);
    expect(frame.updatedAt).not.toBe(folio.updatedAt);
    expect(frame.tree).toBe(false);
    expect(JSON.stringify(frame)).not.toContain("two");
  });

  it("asks for the tree on a rename, a move, a delete and a restore", async ({
    expect,
  }) => {
    const folio = await create();
    const directories = alepha.inject(DirectoryController);
    feed.take();
    const directory = await directories.createDirectory.fetch(
      { params: { projectId }, body: { name: "articles" } },
      { user: owner },
    );
    expect(feed.take()).toMatchObject([{ projectId, tree: true }]);
    await folios.update.fetch(
      { params: { id: folio.id }, body: { title: "Renamed" } },
      { user: owner },
    );
    expect(feed.take()).toMatchObject([{ folioId: folio.id, tree: true }]);
    await folios.moveFolioItems.fetch(
      {
        body: {
          projectId,
          folioIds: [folio.id],
          directoryIds: [],
          parentId: directory.data.id,
        },
      },
      { user: owner },
    );
    expect(feed.take()).toMatchObject([{ projectId, tree: true }]);
    await folios.delete.fetch({ params: { id: folio.id } }, { user: owner });
    expect(feed.take()).toMatchObject([{ folioId: folio.id, tree: true }]);
    await folios.restoreFolio.fetch(
      { params: { id: folio.id }, body: { projectId } },
      { user: owner },
    );
    expect(feed.take()).toMatchObject([{ folioId: folio.id, tree: true }]);
  });

  it("is sent once for a table's rows, with no date", async ({ expect }) => {
    const table = await create({ type: "table" });
    feed.take();
    await alepha.inject(FolioTableController).addFolioRows.fetch(
      {
        params: { id: table.id },
        body: { rows: [{ cells: { Name: "a" } }, { cells: { Name: "b" } }] },
      },
      { user: owner },
    );
    const frames = feed.take();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ folioId: table.id, userId: owner.id });
    expect(frames[0].updatedAt).toBeUndefined();
    expect(frames[0].page).toBeUndefined();
  });

  it("names back the page that wrote a table, on every write", async ({
    expect,
  }) => {
    const table = await create({ type: "table" });
    const tables = alepha.inject(FolioTableController);
    const params = { id: table.id };
    const row = { id: table.id, number: 1 };
    const page = "page-1";
    feed.take();
    await tables.addFolioRows.fetch(
      { params, body: { rows: [{ cells: {} }, { cells: {} }], page } },
      { user: owner },
    );
    await tables.updateFolioRow.fetch(
      { params: row, body: { cells: { Name: "a" }, page } },
      { user: owner },
    );
    await tables.moveFolioRow.fetch(
      { params: row, body: { after: 2, page } },
      { user: owner },
    );
    await tables.deleteFolioRows.fetch(
      { params, body: { numbers: [2], page } },
      { user: owner },
    );
    await tables.setFolioColumns.fetch(
      {
        params,
        body: { operations: [{ op: "add", name: "B", type: "text" }], page },
      },
      { user: owner },
    );
    expect(feed.take().map((it) => it.page)).toEqual(Array(5).fill(page));
  });

  it("says a table's revert changed its rows", async ({ expect }) => {
    for (const type of ["table", "calendar"] as const) {
      const table = await create({ type, title: `A ${type}` });
      await alepha
        .inject(FolioTableController)
        .addFolioRows.fetch(
          { params: { id: table.id }, body: { rows: [{ cells: {} }] } },
          { user: owner },
        );
      const revisions = await folios.listHistory.fetch(
        { params: { id: table.id } },
        { user: owner },
      );
      feed.take();
      await folios.revertHistory.fetch(
        {
          params: { id: table.id, revisionId: revisions.data.at(-1)!.id },
        },
        { user: owner },
      );
      const frames = feed.take();
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ folioId: table.id, rows: true });
      expect(frames[0].updatedAt).toBeTruthy();
    }
  });
});
