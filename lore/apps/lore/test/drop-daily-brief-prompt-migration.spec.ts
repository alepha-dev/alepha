import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The built-in `daily-brief` is gone (#Q6569): the row a project configured it
 * with goes, and so does its waiting run. A custom prompt of that name stays.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds a legacy row: this one builds the schema from the migrations
 * before it, seeds the rows, and applies its SQL.
 */
describe("daily-brief removal migration", () => {
  const MIGRATION = "20261230130728_drop_daily_brief_prompt";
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
   * Inserts one row, filling every NOT NULL column without a default that
   * the caller left out, so a seed names only what the spec is about.
   */
  const insert = (db: any, table: string, row: Record<string, unknown>) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
      pk: number;
    }>;
    const full: Record<string, unknown> = { ...row };
    for (const column of columns) {
      if (column.name in full) continue;
      if (!column.notnull || column.dflt_value !== null || column.pk) continue;
      full[column.name] = /int|real/i.test(column.type) ? 0 : "x";
    }
    const names = Object.keys(full);
    db.prepare(
      `INSERT INTO ${table} (${names.map((n) => `\`${n}\``).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...names.map((n) => full[n] as any));
  };

  const migrated = () => {
    const db: any = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    for (const name of before) exec(db, name);
    // The seed names projects it never creates: only the names matter here.
    db.exec("PRAGMA foreign_keys=OFF");
    const prompt = (id: string, project: number, name: string, builtin = 1) =>
      insert(db, "prompts", { id, project_id: project, name, builtin });
    prompt("p1", 1, "daily-brief");
    prompt("p2", 1, "triage");
    prompt("p3", 2, "daily-brief", 0);
    const queued = (id: string, project: number, name: string) =>
      insert(db, "prompt_queue", { id, project_id: project, prompt: name });
    queued("q1", 1, "daily-brief");
    queued("q2", 1, "triage");
    queued("q3", 2, "daily-brief");
    exec(db, MIGRATION);
    return db;
  };

  it("deletes the built-in's row and its waiting run, and keeps a custom prompt of that name", ({
    expect,
  }) => {
    const db = migrated();
    const ids = (table: string) =>
      db
        .prepare(`SELECT id FROM ${table} ORDER BY id`)
        .all()
        .map((it: any) => it.id);
    expect(ids("prompts")).toEqual(["p2", "p3"]);
    expect(ids("prompt_queue")).toEqual(["q2", "q3"]);
  });
});
