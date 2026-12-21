import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * Reserved bot handles (#Q5808, #E240): a project bot created before
 * `review`, `triage` and `lander` became built-in bots is deleted, as
 * Settings > Bots deletes one (handle cleared, `deleted_at` set), so the
 * handle is the built-in's alone. Any other bot, a bot already deleted and
 * a row configuring a built-in are left as they were.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds such a row: this one builds the schema from the migrations
 * before it, seeds the rows, and applies its SQL.
 */
describe("reserved bot handles migration", () => {
  const MIGRATION = "20261221130649_reserved_bot_handles";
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

  const bot = (
    db: any,
    id: string,
    project: number,
    handle: string | null,
    extra: { builtin?: number; deleted_at?: number } = {},
  ) =>
    db
      .prepare(
        "INSERT INTO bots (id, project_id, handle, name, pre_prompt, builtin, deleted_at) VALUES (?, ?, ?, ?, '', ?, ?)",
      )
      .run(
        id,
        project,
        handle,
        `Bot ${id}`,
        extra.builtin ?? 0,
        extra.deleted_at ?? null,
      );

  const migrated = () => {
    const db: any = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    for (const name of before) exec(db, name);
    // The seed names projects it never creates: only the bots matter here.
    db.exec("PRAGMA foreign_keys=OFF");
    bot(db, "b1", 1, "review");
    bot(db, "b2", 1, "triage");
    bot(db, "b3", 2, "lander");
    bot(db, "b4", 1, "jarvis");
    bot(db, "b5", 2, "review", { builtin: 1 });
    bot(db, "b6", 3, null, { deleted_at: 1_000 });
    exec(db, MIGRATION);
    return db;
  };

  it("deletes the project bots holding a built-in's handle, and only them", ({
    expect,
  }) => {
    const db = migrated();
    const rows = db
      .prepare(
        "SELECT id, handle, deleted_at IS NOT NULL AS deleted FROM bots ORDER BY id",
      )
      .all()
      .map((it: any) => `${it.id}:${it.handle ?? "-"}:${it.deleted}`);
    expect(rows).toEqual([
      "b1:-:1",
      "b2:-:1",
      "b3:-:1",
      "b4:jarvis:0",
      "b5:review:0",
      "b6:-:1",
    ]);
    // The deletion time is now, in milliseconds like every timestamp here.
    const { at } = db
      .prepare("SELECT deleted_at AS at FROM bots WHERE id = 'b1'")
      .get();
    expect(Math.abs(at - Date.now())).toBeLessThan(60_000);
    // A bot deleted before keeps its own deletion time.
    const old = db
      .prepare("SELECT deleted_at AS at FROM bots WHERE id = 'b6'")
      .get();
    expect(old.at).toBe(1_000);
  });

  it("frees the handle for the built-in's own row", ({ expect }) => {
    const db = migrated();
    // Customizing `@triage` in project 1 writes a builtin row with its
    // handle, which the unique (project_id, handle) index refused before.
    bot(db, "b7", 1, "triage", { builtin: 1 });
    const live = db
      .prepare(
        "SELECT id FROM bots WHERE project_id = 1 AND handle = 'triage' AND deleted_at IS NULL",
      )
      .all()
      .map((it: any) => it.id);
    expect(live).toEqual(["b7"]);
  });
});
