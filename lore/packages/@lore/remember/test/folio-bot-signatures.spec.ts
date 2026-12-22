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
});
