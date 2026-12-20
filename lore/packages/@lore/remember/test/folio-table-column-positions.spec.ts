import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { folioColumns } from "../src/api/entities/folioColumns.ts";
import {
  FolioTableService,
  type FolioTableTarget,
  LoreRememberApi,
} from "../src/api/index.ts";
import {
  createTestFolio,
  createTestProject,
  KnowledgeTestEntities,
} from "../src/testing/index.ts";

class Columns {
  columns = $repository(folioColumns);
}

/**
 * A table's column positions stay 0..n-1 in their order after a column is
 * removed (#Q5744), so a later add or move never collides with them.
 */
describe("FolioTableService column positions", () => {
  let alepha: Alepha;
  let repos: Columns;
  let violations: RuntimeViolationRecorder;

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
    alepha.inject(KnowledgeTestEntities);
    repos = alepha.inject(Columns);
    violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const service = () => alepha.inject(FolioTableService);

  const createTable = async (names: string[]): Promise<FolioTableTarget> => {
    const project = await createTestProject(alepha);
    const folio = await createTestFolio(alepha, project, { type: "table" });
    await service().seedColumns(
      folio,
      names.map((name) => ({ name, type: "text" as const })),
    );
    return folio;
  };

  /** The stored columns, in the order reads give them. */
  const stored = async (folio: FolioTableTarget) =>
    (
      await repos.columns.findMany({
        where: { folioId: { eq: folio.id } },
        orderBy: [
          { column: "position", direction: "asc" },
          { column: "createdAt", direction: "asc" },
        ],
      })
    ).map((it) => [it.name, it.position]);

  it("gives a column added after a remove a position of its own", async ({
    expect,
  }) => {
    const folio = await createTable(["A", "B", "C"]);
    const removed = await service().applyColumnOperations(folio, [
      { op: "remove", column: "A" },
    ]);
    expect(removed.map((it) => [it.name, it.position])).toEqual([
      ["B", 0],
      ["C", 1],
    ]);
    expect(await stored(folio)).toEqual([
      ["B", 0],
      ["C", 1],
    ]);

    const added = await service().applyColumnOperations(folio, [
      { op: "add", name: "D", type: "text" },
    ]);
    expect(added.map((it) => [it.name, it.position])).toEqual([
      ["B", 0],
      ["C", 1],
      ["D", 2],
    ]);
    expect(await stored(folio)).toEqual([
      ["B", 0],
      ["C", 1],
      ["D", 2],
    ]);
  });

  it("renumbers a middle remove, then a positioned add, densely in one batch", async ({
    expect,
  }) => {
    const folio = await createTable(["A", "B", "C", "D"]);
    await service().applyColumnOperations(folio, [
      { op: "remove", column: "B" },
      { op: "add", name: "E", type: "text", position: 1 },
    ]);
    expect(await stored(folio)).toEqual([
      ["A", 0],
      ["E", 1],
      ["C", 2],
      ["D", 3],
    ]);
  });

  it("renumbers a 50-column table after its first column is removed with no repeated query", async ({
    expect,
  }) => {
    const names = Array.from({ length: 50 }, (_, i) => `C${i}`);
    const folio = await createTable(names);
    violations.clear();
    const columns = await service().applyColumnOperations(folio, [
      { op: "remove", column: "C0" },
    ]);
    violations.expectNone("db.repeated-query");
    const dense = names.slice(1).map((name, i) => [name, i]);
    expect(columns.map((it) => [it.name, it.position])).toEqual(dense);
    expect(await stored(folio)).toEqual(dense);

    // Moving the first column last is the widest renumbering a move makes.
    violations.clear();
    await service().applyColumnOperations(folio, [
      { op: "move", column: "C1", position: 48 },
    ]);
    violations.expectNone("db.repeated-query");
    expect(await stored(folio)).toEqual(
      [...names.slice(2), "C1"].map((name, i) => [name, i]),
    );
  });

  it("heals positions an earlier remove left with gaps before the next operation", async ({
    expect,
  }) => {
    const folio = await createTable(["A", "B", "C"]);
    const [a] = await repos.columns.findMany({
      where: { folioId: { eq: folio.id } },
      orderBy: [{ column: "position", direction: "asc" }],
    });
    // What a remove of the first column left before #Q5744: [B(1), C(2)].
    await repos.columns.deleteById(a!.id);
    expect(await stored(folio)).toEqual([
      ["B", 1],
      ["C", 2],
    ]);
    await service().applyColumnOperations(folio, [
      { op: "add", name: "D", type: "text" },
    ]);
    expect(await stored(folio)).toEqual([
      ["B", 0],
      ["C", 1],
      ["D", 2],
    ]);
  });
});
