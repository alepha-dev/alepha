import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that marks each project's `#general` as its room
 * (#Q5757): the open room named `general`, and no private, direct,
 * personal or Job room, gets `is_default`, and comes out of the archive,
 * since nobody can archive it any more.
 */
describe("chat room is_default migration", () => {
  // The migration also carries other tables' changes (#Q5793): only its
  // `chat_rooms` statements run against this table.
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261220220115_recovered_job_indexes_and_default_room/migration.sql",
    ),
    "utf8",
  )
    .split("--> statement-breakpoint")
    .filter((statement) => statement.includes("`chat_rooms`"))
    .join(";\n");

  const seeded = () => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE chat_rooms (
      id text PRIMARY KEY,
      project_id integer NOT NULL,
      name text NOT NULL,
      private integer DEFAULT false NOT NULL,
      archived_at text,
      personal_of text,
      agent text,
      direct_key text
    )`);
    db.exec(`INSERT INTO chat_rooms (id, project_id, name, private, archived_at, personal_of, agent, direct_key) VALUES
      ('general-1', 1, 'general', 0, NULL, NULL, NULL, NULL),
      ('general-2', 2, 'general', 0, '2026-12-01T00:00:00.000Z', NULL, NULL, NULL),
      ('private-3', 3, 'general', 1, NULL, NULL, NULL, NULL),
      ('random-1', 1, 'random', 0, NULL, NULL, NULL, NULL),
      ('personal-1', 1, 'general-personal', 1, NULL, 'ana', 'lore', NULL),
      ('dm-1', 1, 'dm-abc', 1, NULL, NULL, NULL, 'a:b')`);
    return db;
  };

  const rows = (db: any) =>
    Object.fromEntries(
      db
        .prepare("SELECT id, is_default, archived_at FROM chat_rooms")
        .all()
        .map((row: any) => [
          row.id,
          { isDefault: row.is_default, archivedAt: row.archived_at },
        ]),
    );

  it("marks each project's open #general, unarchived, and no other room", ({
    expect,
  }) => {
    const db = seeded();
    db.exec(sql);

    expect(rows(db)).toEqual({
      "general-1": { isDefault: 1, archivedAt: null },
      "general-2": { isDefault: 1, archivedAt: null },
      "private-3": { isDefault: 0, archivedAt: null },
      "random-1": { isDefault: 0, archivedAt: null },
      "personal-1": { isDefault: 0, archivedAt: null },
      "dm-1": { isDefault: 0, archivedAt: null },
    });
  });
});
