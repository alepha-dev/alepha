import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Alepha, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import { $entity, $repository, DatabaseProvider, db, sql } from "../index.ts";
import { NodeSqliteProvider } from "../providers/drivers/NodeSqliteProvider.ts";
import { DrizzleKitProvider } from "../providers/DrizzleKitProvider.ts";

const notes = $entity({
  name: "stat_notes",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    folder: z.integer(),
  }),
  indexes: ["folder"],
});

class App {
  notes = $repository(notes);
}

/**
 * SQLite plans with built-in guesses until something analyzes it: the ORM does
 * at start, every hour, and on stop.
 */
describe("SQLite planner statistics", () => {
  let dir: string;
  let running: Alepha[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alepha-sqlite-statistics-"));
    running = [];
  });

  afterEach(async () => {
    for (const alepha of running) {
      await alepha.stop();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * In development, which introspects the file: a second boot on it reads the
   * tables SQLite keeps its statistics in too.
   */
  const boot = async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "development",
        DATABASE_URL: `sqlite://${join(dir, "app.db")}`,
      },
    }).with({ provide: DatabaseProvider, use: NodeSqliteProvider });
    const app = alepha.inject(App);
    await alepha.start();
    running.push(alepha);
    return { alepha, app, database: alepha.inject(DatabaseProvider) };
  };

  const add = (app: App, count: number) =>
    app.notes.createMany(
      Array.from({ length: count }, (_, folder) => ({ folder })),
    );

  const rowsCounted = (database: DatabaseProvider) =>
    database
      .execute(
        sql`SELECT stat FROM sqlite_stat1 WHERE tbl = 'stat_notes' LIMIT 1`,
      )
      .then(
        ([row]) => Number.parseInt(String(row?.stat), 10),
        () => undefined,
      );

  it("are gathered at start, on what a run that never stopped left", async ({
    expect,
  }) => {
    const first = await boot();
    await add(first.app, 40);
    expect(await rowsCounted(first.database)).toBeUndefined();

    const second = await boot();
    expect(await rowsCounted(second.database)).toBe(40);

    const third = await boot();
    expect(await third.app.notes.count()).toBe(40);
    expect(
      await third.alepha.inject(DrizzleKitProvider).synchronize(third.database),
    ).toEqual({ complete: true, skipped: 0, dropped: [] });
  });

  it("are gathered on stop", async ({ expect }) => {
    const { alepha, app } = await boot();
    await add(app, 40);
    await alepha.stop();
    running = [];

    const file = new DatabaseSync(join(dir, "app.db"));
    const row = file
      .prepare("SELECT stat FROM sqlite_stat1 WHERE tbl = 'stat_notes'")
      .get();
    file.close();
    expect(row?.stat).toMatch(/^40 /);
  });

  it("follow a table that grows while the app runs", async ({ expect }) => {
    await add((await boot()).app, 1);
    const { alepha, app, database } = await boot();
    expect(await rowsCounted(database)).toBe(1);

    await add(app, 500);
    await alepha.inject(DateTimeProvider).travel([1, "hour"]);
    expect(await rowsCounted(database)).toBeGreaterThan(400);
  });

  it("leave the connection's own analysis_limit alone", async ({ expect }) => {
    const { alepha, database } = await boot();
    const limit = () =>
      database
        .execute(sql`PRAGMA analysis_limit`)
        .then(([row]) => row?.analysis_limit);
    expect(await limit()).toBe(0);

    await database.execute(sql`PRAGMA analysis_limit=1000`);
    await alepha.inject(DateTimeProvider).travel([1, "hour"]);
    expect(await limit()).toBe(1000);

    // A refresh that fails half way puts it back too.
    const other = new DatabaseSync(join(dir, "app.db"));
    other.exec("CREATE TABLE unmeasured (id INTEGER PRIMARY KEY, n INTEGER)");
    other.exec("CREATE INDEX unmeasured_n ON unmeasured (n)");
    other.exec("INSERT INTO unmeasured (n) VALUES (1), (2)");
    other.exec("BEGIN IMMEDIATE");
    await alepha.inject(DateTimeProvider).travel([1, "hour"]);
    expect(await limit()).toBe(1000);
    other.exec("ROLLBACK");
    other.close();
  });

  it("do not fail the app when another process holds the file", async ({
    expect,
  }) => {
    const { alepha, app, database } = await boot();
    await add(app, 40);

    const other = new DatabaseSync(join(dir, "app.db"));
    other.exec("BEGIN IMMEDIATE");
    await alepha.inject(DateTimeProvider).travel([1, "hour"]);
    expect(await rowsCounted(database)).toBeUndefined();
    expect(await app.notes.count()).toBe(40);
    other.exec("ROLLBACK");
    other.close();

    await alepha.inject(DateTimeProvider).travel([1, "hour"]);
    expect(await rowsCounted(database)).toBe(40);
  });
});
