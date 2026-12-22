import { ReadCounter } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { folioRevisions } from "../src/api/entities/folioRevisions.ts";
import { folioRows } from "../src/api/entities/folioRows.ts";
import {
  FolioController,
  FolioTableController,
  LoreRememberApi,
} from "../src/api/index.ts";
import { FolioReadService } from "../src/api/services/FolioReadService.ts";
import { FolioTools, LoreRememberMcp } from "../src/mcp/index.ts";
import {
  createTestBot,
  createTestProject,
  KnowledgeTestEntities,
  type TestBot,
} from "../src/testing/index.ts";

class Rows {
  revisions = $repository(folioRevisions);
  rows = $repository(folioRows);
}

/**
 * A folio's history names the bot that wrote it (#Q5919), and a bot's edit
 * is never folded into its owner's revision.
 */
describe("a folio written by a bot", () => {
  let alepha: Alepha;
  let stored: Rows;
  let folios: FolioController;
  let tables: FolioTableController;
  let projectId: number;
  let owner: UserAccountToken;
  let writer: TestBot;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreRememberApi);
    alepha.with(AlephaMcp);
    alepha.with(LoreRememberMcp);
    alepha.with(ReadCounter);
    alepha.inject(KnowledgeTestEntities);
    stored = alepha.inject(Rows);
    await alepha.start();
    folios = alepha.inject(FolioController);
    tables = alepha.inject(FolioTableController);
    const project = await createTestProject(alepha);
    projectId = project.id;
    owner = { id: project.createdBy, roles: ["user"] };
    writer = await bot();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const bot = () =>
    createTestBot(alepha, {
      projectId,
      userId: owner.id,
      bot: "worker",
    });

  const historyOf = (id: string) =>
    folios.listHistory.run({ params: { id } }, { user: owner });

  const create = (type: "text" | "table") =>
    folios.create.run(
      {
        body: {
          projectId,
          title: "Plan",
          type,
          ...(type === "table"
            ? { columns: [{ name: "Host", type: "text" as const }] }
            : { content: "One" }),
        } as never,
      },
      { user: owner },
    );

  const edit = (content: string) => (id: string) =>
    folios.update({ params: { id }, body: { content } });

  it("keeps a bot's text edit apart from its owner's, and one bot's runs together", async ({
    expect,
  }) => {
    const folio = await create("text");
    await writer.run(() => edit("Two")(folio.id));
    const again = await bot();
    await again.run(() => edit("Three")(folio.id));

    const history = await historyOf(folio.id);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      byUserId: owner.id,
      bot: { handle: "worker", jobId: again.jobId },
    });
    expect(history[1]!.bot).toBeUndefined();

    const read = await writer.run(() =>
      alepha.inject(FolioTools).folio_history.execute({
        project: projectId,
        shortId: folio.shortId,
      }),
    );
    expect(read.revisions.map((it) => it.bot?.handle)).toEqual([
      "worker",
      undefined,
    ]);
    expect(read.revisions[0]!.by).toBeTruthy();

    // Back to the owner: a third revision, not the bot's reopened.
    await folios.update.run(
      { params: { id: folio.id }, body: { content: "Four" } },
      { user: owner },
    );
    const after = await historyOf(folio.id);
    expect(after).toHaveLength(3);
    expect(after[0]!.bot).toBeUndefined();
  });

  it("does the same on a table folio, and names the bot on the row it changed", async ({
    expect,
  }) => {
    const folio = await create("table");
    const params = { id: folio.id };
    await tables.addFolioRows.run(
      { params, body: { rows: [{ cells: { Host: "a" } }] } } as never,
      { user: owner },
    );
    const changed = await writer.run(() =>
      tables.updateFolioRow({
        params: { ...params, number: 1 },
        body: { cells: { Host: "b" } },
      } as never),
    );
    expect(changed.row.updatedByBot).toMatchObject({
      handle: "worker",
      jobId: writer.jobId,
    });
    expect(await historyOf(folio.id)).toHaveLength(2);

    const { rows } = await tables.listFolioRows.run(
      { params, query: {} } as never,
      {
        user: owner,
      },
    );
    expect(rows[0]!.updatedByBot).toMatchObject({ handle: "worker" });

    // A member's own change takes the row back.
    await alepha.inject(DateTimeProvider).travel(1_000);
    const own = await tables.updateFolioRow.run(
      {
        params: { ...params, number: 1 },
        body: { cells: { Host: "c" } },
      } as never,
      { user: owner },
    );
    expect(own.row.updatedByBot).toBeUndefined();
    const [row] = await stored.rows.findMany({
      where: { folioId: { eq: folio.id } },
    });
    expect(row!.updatedByBot ?? undefined).toBeUndefined();
  });

  const lastWriteOf = async (id: string, reader = owner) =>
    (
      await folios.getDetail.run(
        { params: { id }, query: { withLastWrite: true } },
        { user: reader },
      )
    ).metadata?.lastWrite;

  const recentOf = (reader = owner) =>
    folios.listRecentFolios.run(
      { params: { projectId }, query: {} },
      { user: reader },
    );

  it("names the bot on the folio's last write and in the recent folios (#Q6053)", async ({
    expect,
  }) => {
    const folio = await create("text");
    expect((await lastWriteOf(folio.id))?.bot).toBeUndefined();

    await writer.run(() => edit("Two")(folio.id));
    const written = {
      userId: owner.id,
      bot: { handle: "worker", name: "worker", jobId: writer.jobId },
    };
    expect(await lastWriteOf(folio.id)).toMatchObject(written);
    expect(await recentOf()).toMatchObject([
      { folioId: folio.id, write: written },
    ]);

    // The member's own write takes the folio back.
    await folios.update.run(
      { params: { id: folio.id }, body: { content: "Three" } },
      { user: owner },
    );
    expect((await lastWriteOf(folio.id))?.bot).toBeUndefined();
    expect((await recentOf())[0]!.write.bot).toBeUndefined();
  });

  it("still names a member's own agent by its client (#Q6053)", async ({
    expect,
  }) => {
    const folio = await create("text");
    await alepha.context.run(async () => {
      await alepha.events.emit("mcp:tool:call:begin", {
        name: "folio_update",
        args: {},
        context: { clientInfo: { name: "claude-code", version: "1" } },
      });
      await folios.update.run(
        { params: { id: folio.id }, body: { content: "Two" } },
        { user: owner },
      );
    });
    const source = { kind: "mcp", client: "claude-code" };
    const last = await lastWriteOf(folio.id);
    expect(last?.source).toEqual(source);
    expect(last?.bot).toBeUndefined();
    const [recent] = await recentOf();
    expect(recent!.write.source).toEqual(source);
    expect(recent!.write.bot).toBeUndefined();
  });

  it("does not link the bot's job for a reader who may not open it, and reads no more for more folios (#Q6053)", async ({
    expect,
  }) => {
    const reads = alepha.inject(ReadCounter);
    const countedRecent = async () => {
      reads.reset();
      const rows = await recentOf();
      return {
        bots: rows.map((it) => it.write.bot?.handle),
        reads: Object.fromEntries(reads.byTable),
      };
    };
    const first = await create("text");
    await writer.run(() => edit("Two")(first.id));
    await countedRecent();
    const one = await countedRecent();
    expect(one.bots).toEqual(["worker"]);

    for (let i = 0; i < 3; i++) {
      const folio = await create("text");
      const run = await bot();
      await run.run(() => edit("Two")(folio.id));
    }
    const four = await countedRecent();
    expect(four.bots).toEqual(["worker", "worker", "worker", "worker"]);
    expect(four.reads).toEqual(one.reads);

    const signed = await alepha
      .inject(FolioReadService)
      .recent(projectId, 5, undefined);
    expect(signed.map((it) => it.write.bot)).toEqual(
      signed.map(() =>
        expect.not.objectContaining({ jobId: expect.anything() }),
      ),
    );
  });
});
