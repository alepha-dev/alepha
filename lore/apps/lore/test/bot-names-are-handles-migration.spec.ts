import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * Bot names are handles (#Q5857): `job`, `review` and `triage` become
 * `runner`, `reviewer` and `triager` wherever a handle is stored, a project
 * bot holding a newly reserved handle is deleted, and a project bot whose
 * name is not its handle takes its handle as its name.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds such a row: this one builds the schema from the migrations
 * before it, seeds the rows, and applies its SQL.
 */
describe("bot names are handles migration", () => {
  const MIGRATION = "20261221155148_bot_names_are_handles";
  const dir = join(import.meta.dirname, "../migrations/sqlite");
  const before = readdirSync(dir)
    .filter((name) => /^\d{14}_/.test(name) && name < MIGRATION)
    .sort();

  const exec = (db: any, name: string) => {
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
  };

  /**
   * Inserts a row holding `values`, every other required column filled
   * with a placeholder of its type: only the handle columns matter here.
   */
  const insert = (db: any, table: string, values: Record<string, unknown>) => {
    const row: Record<string, unknown> = { ...values };
    for (const column of db.prepare(`PRAGMA table_info(${table})`).all()) {
      if (column.name in row || !column.notnull || column.dflt_value !== null) {
        continue;
      }
      row[column.name] = /int|real|num/i.test(column.type)
        ? 1
        : column.name === "id"
          ? crypto.randomUUID()
          : "x";
    }
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...names.map((name) => row[name] as any));
  };

  const bot = (
    db: any,
    id: string,
    project: number,
    handle: string | null,
    name: string,
    builtin = 0,
  ) =>
    insert(db, "bots", {
      id,
      project_id: project,
      handle,
      name,
      pre_prompt: "",
      builtin,
    });

  const migrated = () => {
    const db: any = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    for (const name of before) exec(db, name);
    // The seed names rows it never creates: only the handles matter here.
    db.exec("PRAGMA foreign_keys=OFF");
    bot(db, "b1", 1, "runner", "Runner");
    bot(db, "b2", 1, "worker", "worker");
    bot(db, "b3", 1, "job", "Job", 1);
    bot(db, "b4", 1, "review", "Review", 1);
    bot(db, "b5", 2, "triage", "Triage", 1);
    bot(db, "b6", 2, "lander", "Lander", 1);
    bot(db, "b7", 1, "jarvis", "Jarvis");
    bot(db, "b8", 1, "helper", "Code Helper");
    for (const [i, agent] of ["job", "review", "triage", "lore"].entries()) {
      insert(db, "chat_rooms", { id: `r${i}`, name: `r${i}`, agent });
      insert(db, "chat_messages", { id: `m${i}`, agent });
      insert(db, "host_jobs", { id: `j${i}`, bot: agent });
    }
    exec(db, MIGRATION);
    return db;
  };

  it("renames the built-ins' rows and deletes the bots holding their new handles", ({
    expect,
  }) => {
    const db = migrated();
    const rows = db
      .prepare(
        "SELECT id, handle, name, deleted_at IS NOT NULL AS deleted FROM bots ORDER BY id",
      )
      .all()
      .map(
        (it: any) => `${it.id}:${it.handle ?? "-"}:${it.name}:${it.deleted}`,
      );
    expect(rows).toEqual([
      "b1:-:Runner:1",
      "b2:-:worker:1",
      "b3:runner:Runner:0",
      "b4:reviewer:Reviewer:0",
      "b5:triager:Triager:0",
      "b6:lander:Lander:0",
      "b7:jarvis:Jarvis:0",
      "b8:helper:helper:0",
    ]);
  });

  it("rewrites every stored handle of a renamed built-in", ({ expect }) => {
    const db = migrated();
    const column = (table: string, name: string) =>
      db
        .prepare(`SELECT ${name} AS v FROM ${table} ORDER BY id`)
        .all()
        .map((it: any) => it.v);
    const renamed = ["runner", "reviewer", "triager", "lore"];
    expect(column("chat_rooms", "agent")).toEqual(renamed);
    expect(column("chat_messages", "agent")).toEqual(renamed);
    expect(column("host_jobs", "bot")).toEqual(renamed);
  });
});
