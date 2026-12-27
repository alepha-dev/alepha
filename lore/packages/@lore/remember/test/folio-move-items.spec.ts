import { ProjectController } from "@lore/core/api";
import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  FolioController,
  FolioDirectoryService,
  FolioNameService,
  LoreRememberApi,
} from "../src/api/index.ts";

/**
 * The statements a call sends to `folios` and `folio_names`: reads, creates
 * and updates, as the repository announces them.
 */
class FolioStatements {
  public count = 0;

  protected readonly tables = new Set(["folios", "folio_names"]);

  protected readonly onRead = $hook({
    on: "repository:read:before",
    handler: ({ tableName }) => this.add(tableName),
  });

  protected readonly onCreate = $hook({
    on: "repository:create:before",
    handler: ({ tableName }) => this.add(tableName),
  });

  protected readonly onUpdate = $hook({
    on: "repository:update:before",
    handler: ({ tableName }) => this.add(tableName),
  });

  protected add(tableName: string): void {
    if (this.tables.has(tableName)) this.count += 1;
  }
}

/**
 * Moving a selection in one request (#Q3697): the tree's multi-row drop.
 */
describe("moveFolioItems", () => {
  let alepha: Alepha;
  let owner: { id: string; roles: string[] };
  let projectId: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreRememberApi);
    alepha.with(FolioStatements);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    const user = await alepha
      .inject(UserService)
      .createUser({ username: "owner" });
    owner = { id: user.id, roles: ["user"] };
    projectId = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch({ body: { title: "Moves" } }, { user: owner })
    ).data.id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const folios = () => alepha.inject(FolioController);
  const directories = () => alepha.inject(FolioDirectoryService);

  const folio = async (title: string, directoryId?: string) =>
    (
      await folios().create.fetch(
        { body: { projectId, title, content: "x", directoryId } },
        { user: owner },
      )
    ).data;

  const move = (body: {
    folioIds: string[];
    directoryIds: string[];
    parentId: string | null;
  }) =>
    folios().moveFolioItems.fetch(
      { body: { projectId, ...body } },
      { user: owner },
    );

  it("moves twenty folios and a directory in one request, suffixing a taken title", async ({
    expect,
  }) => {
    const target = await directories().create({ projectId, name: "Target" });
    const other = await directories().create({ projectId, name: "Other" });
    const many: Array<{ id: string }> = [];
    for (let i = 0; i < 20; i += 1) many.push(await folio(`Note ${i}`));
    // A folio of the same title already in the target: the moved one is
    // suffixed, as a single move does.
    await folio("Note 0", target.id);

    const answer = (
      await move({
        folioIds: many.map((f) => f.id),
        directoryIds: [other.id],
        parentId: target.id,
      })
    ).data;

    expect(answer.folios).toHaveLength(20);
    expect(answer.directories).toEqual([
      { id: other.id, name: "Other", parentId: target.id },
    ]);
    expect(answer.folios.every((f) => f.directoryId === target.id)).toBe(true);
    expect(answer.folios.find((f) => f.id === many[0].id)?.title).not.toBe(
      "Note 0",
    );
  });

  it("moves twenty folios in a few statements, not a read and two writes per folio (#Q5337)", async ({
    expect,
  }) => {
    const target = await directories().create({ projectId, name: "Target" });
    const many: Array<{ id: string }> = [];
    for (let i = 0; i < 20; i += 1) many.push(await folio(`Note ${i}`));
    await folio("Note 0", target.id);

    const statements = alepha.inject(FolioStatements);
    statements.count = 0;
    const violations = alepha.inject(RuntimeViolationRecorder);
    violations.clear();

    const answer = (
      await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "request", route: "/api/folios/move" }, () =>
          move({
            folioIds: many.map((f) => f.id),
            directoryIds: [],
            parentId: target.id,
          }),
        )
    ).data;
    violations.expectNone();

    // The selection, the target's names, the names kept, the suffixed
    // one's name (a read and an update), the folios kept, the suffixed one.
    expect(statements.count).toBeLessThanOrEqual(7);
    expect(answer.folios).toHaveLength(20);
    const suffixed = answer.folios.find((f) => f.id === many[0].id)!;
    expect(suffixed.title).toBe("Note 0 (1)");

    // Rows and reservations moved: each folio reads in the target, and its
    // name is taken there.
    for (const f of many) {
      const row = (await folios().get.fetch(
        { params: { id: f.id } },
        { user: owner },
      )) as { data: { directoryId?: string; title: string } };
      expect(row.data.directoryId).toBe(target.id);
    }
    expect(await folio("Note 5", target.id)).toMatchObject({
      title: "Note 5 (1)",
    });
    expect(await folio("Note 5")).toMatchObject({ title: "Note 5" });
  });

  it("moves no name when the folios fail to write: names and rows are one transaction (#Q6421)", async ({
    expect,
  }) => {
    const target = await directories().create({ projectId, name: "Target" });
    const a = await folio("Alpha");
    const b = await folio("Beta");
    const off = alepha.events.on(
      "repository:update:before",
      ({ tableName }) => {
        if (tableName === "folios") {
          throw new Error("simulated folio write failure");
        }
      },
    );
    await expect(
      move({ folioIds: [a.id, b.id], directoryIds: [], parentId: target.id }),
    ).rejects.toThrow();
    off();

    // Both names still held at the root, both free in the target.
    expect(await folio("Alpha")).toMatchObject({ title: "Alpha (1)" });
    expect(await folio("Beta", target.id)).toMatchObject({ title: "Beta" });
  });

  it("suffixes a name claimed meanwhile without a failed statement, so the transaction holds on Postgres (#Q6421)", async ({
    expect,
  }) => {
    const target = await directories().create({ projectId, name: "Target" });
    const moving = await folio("Gamma");
    const names = alepha.inject(FolioNameService);
    let armed = true;
    // Another writer takes "Gamma" in the target after the move read the
    // target's names, before it writes its own.
    const off = alepha.events.on(
      "repository:create:before",
      async ({ tableName }) => {
        if (!armed || tableName !== "folio_names") return;
        armed = false;
        await names.reserve(
          "Gamma",
          "folio",
          crypto.randomUUID(),
          names.scopeOf(projectId, target.id),
        );
      },
    );
    const answer = (
      await move({
        folioIds: [moving.id],
        directoryIds: [],
        parentId: target.id,
      })
    ).data;
    off();

    expect(armed).toBe(false);
    expect(answer.folios).toEqual([
      { id: moving.id, title: "Gamma (1)", directoryId: target.id },
    ]);
    const row = (await folios().get.fetch(
      { params: { id: moving.id } },
      { user: owner },
    )) as { data: { directoryId?: string; title: string } };
    expect(row.data).toMatchObject({
      title: "Gamma (1)",
      directoryId: target.id,
    });
    // The root no longer holds the name.
    expect(await folio("Gamma")).toMatchObject({ title: "Gamma" });
  });

  it("leaves rows already in the target alone, and moves to the root with null", async ({
    expect,
  }) => {
    const dir = await directories().create({ projectId, name: "Dir" });
    const inside = await folio("Inside", dir.id);
    const outside = await folio("Outside");

    const answer = (
      await move({
        folioIds: [inside.id, outside.id],
        directoryIds: [],
        parentId: dir.id,
      })
    ).data;
    expect(answer.folios.map((f) => f.id)).toEqual([outside.id]);

    const back = (
      await move({ folioIds: [inside.id], directoryIds: [], parentId: null })
    ).data;
    expect(back.folios).toEqual([
      { id: inside.id, title: "Inside", directoryId: undefined },
    ]);
  });

  it("refuses a directory dropped into itself", async ({ expect }) => {
    const dir = await directories().create({ projectId, name: "Dir" });
    await expect(
      move({ folioIds: [], directoryIds: [dir.id], parentId: dir.id }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
