import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * Quest Flow only (#Q5776, #E246): a project's row configuring the built-in
 * `land-pull-requests` becomes `land`, the rows configuring `fix-pr` and
 * `review-pr` go, and the queue follows. A custom prompt keeps its name, and
 * a project that already holds a `land` row keeps the old one as it was.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds a legacy row: this one builds the schema from the migrations
 * before it, seeds the rows, and applies its SQL.
 */
describe("land prompt rename migration", () => {
  const MIGRATION = "20261220190221_land_prompt_rename";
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
    prompt("p1", 1, "land-pull-requests");
    prompt("p2", 1, "fix-pr");
    prompt("p3", 1, "review-pr");
    prompt("p4", 1, "work-epic");
    prompt("p5", 2, "fix-pr", 0);
    prompt("p6", 3, "land-pull-requests");
    prompt("p7", 3, "land");
    insert(db, "prompt_queue", {
      id: "q1",
      project_id: 1,
      prompt: "land-pull-requests",
    });
    insert(db, "prompt_queue", { id: "q2", project_id: 1, prompt: "fix-pr" });
    insert(db, "prompt_queue", { id: "q3", project_id: 1, prompt: "triage" });
    exec(db, MIGRATION);
    return db;
  };

  it("renames land-pull-requests and deletes the fix-pr and review-pr built-ins", ({
    expect,
  }) => {
    const db = migrated();
    const rows = db
      .prepare("SELECT id, name FROM prompts ORDER BY id")
      .all()
      .map((it: any) => `${it.id}:${it.name}`);
    expect(rows).toEqual([
      "p1:land",
      "p4:work-epic",
      "p5:fix-pr",
      "p6:land-pull-requests",
      "p7:land",
    ]);
  });

  it("moves the queue with it", ({ expect }) => {
    const db = migrated();
    const rows = db
      .prepare("SELECT id, prompt FROM prompt_queue ORDER BY id")
      .all()
      .map((it: any) => `${it.id}:${it.prompt}`);
    expect(rows).toEqual(["q1:land", "q3:triage"]);
  });
});
