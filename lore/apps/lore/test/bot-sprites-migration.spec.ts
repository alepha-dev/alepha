import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { BotSprites } from "@lore/core/schemas";
import { describe, it } from "vitest";

/**
 * Bot sprites (#Q5811): `bots.avatar` goes, `bots.sprite` comes, filled for
 * every existing row by the hash `BotSprites.fromSeed` computes on its
 * handle (its name once deleted), and the `chat-agent-avatars` files are
 * deleted.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds a row from before: this one builds the schema from the
 * migrations before it, seeds the rows, and applies its SQL.
 */
describe("bot sprites migration", () => {
  const MIGRATION = "20261221131836_bot_sprites";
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

  const seeds: Array<[string, string | null, string]> = [
    ["b1", "jarvis", "Jarvis"],
    ["b2", "x-1", "X"],
    ["b3", "review", "Review"],
    ["b4", "a-very-long-handle-of-thirty-two", "Long"],
    ["b5", null, "Old Jarvis"],
    ["b6", null, "Élodie 🤖 bot"],
  ];

  const migrated = () => {
    const db: any = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    for (const name of before) exec(db, name);
    // The seed names projects it never creates: only the bots matter here.
    db.exec("PRAGMA foreign_keys=OFF");
    for (const [id, handle, name] of seeds) {
      db.prepare(
        "INSERT INTO bots (id, project_id, handle, name, pre_prompt, avatar, deleted_at) VALUES (?, 1, ?, ?, '', ?, ?)",
      ).run(id, handle, name, crypto.randomUUID(), handle ? null : 1_000);
    }
    const file = (bucket: string) =>
      db
        .prepare(
          "INSERT INTO files (id, blob_id, bucket, name, size, mime_type) VALUES (?, 'blob', ?, 'f.png', 1, 'image/png')",
        )
        .run(crypto.randomUUID(), bucket);
    file("chat-agent-avatars");
    file("chat-attachments");
    exec(db, MIGRATION);
    return db;
  };

  it("fills every bot's sprite from its handle, or its name once deleted, as the app hashes it", ({
    expect,
  }) => {
    const db = migrated();
    const got = Object.fromEntries(
      db
        .prepare("SELECT id, sprite FROM bots")
        .all()
        .map((it: any) => [it.id, it.sprite]),
    );
    const want = Object.fromEntries(
      seeds.map(([id, handle, name]) => [
        id,
        BotSprites.fromSeed(handle ?? name),
      ]),
    );
    expect(got).toEqual(want);
    for (const sprite of Object.values(got)) {
      expect(BotSprites.isGallery(sprite as string)).toBe(true);
    }
  });

  it("drops the avatar column and deletes the avatar files only", ({
    expect,
  }) => {
    const db = migrated();
    const columns = db
      .prepare("PRAGMA table_info(bots)")
      .all()
      .map((it: any) => it.name);
    expect(columns).toContain("sprite");
    expect(columns).not.toContain("avatar");
    const buckets = db
      .prepare("SELECT bucket FROM files")
      .all()
      .map((it: any) => it.bucket);
    expect(buckets).toEqual(["chat-attachments"]);
  });
});
