import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that repairs the chat read states a pending message's
 * local v4 id left behind (#Q4986): a read state naming no message of its
 * room goes to the room's newest message, so the next message reads as
 * unread again. Read states naming a message of the room are left alone.
 */
describe("chat read state repaired migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261212173937_chat_read_state_repaired/migration.sql",
    ),
    "utf8",
  );

  // Time-ordered v7 ids, as the server writes them.
  const v7 = (n: number) =>
    `019b1a00-0000-7000-8000-${String(n).padStart(12, "0")}`;
  // A pending message's local id: a v4 that sorts past every v7 above.
  const stray = "f3a1c2d4-5b6e-4f70-8a91-b2c3d4e5f607";

  const seeded = () => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE chat_messages (id text PRIMARY KEY, room_id text NOT NULL)",
    );
    db.exec(
      "CREATE TABLE chat_room_members (id text PRIMARY KEY, room_id text NOT NULL, user_id text NOT NULL, last_read_message_id text)",
    );
    db.exec(`INSERT INTO chat_messages (id, room_id) VALUES
      ('${v7(1)}', 'general'),
      ('${v7(2)}', 'general'),
      ('${v7(3)}', 'general'),
      ('${v7(4)}', 'random')`);
    db.exec(`INSERT INTO chat_room_members (id, room_id, user_id, last_read_message_id) VALUES
      ('stray', 'general', 'ana', '${stray}'),
      ('other-room', 'general', 'bob', '${v7(4)}'),
      ('valid', 'general', 'eve', '${v7(1)}'),
      ('never-read', 'general', 'joe', NULL),
      ('empty-room', 'empty', 'ana', '${stray}')`);
    return db;
  };

  const readStates = (db: any) =>
    Object.fromEntries(
      db
        .prepare("SELECT id, last_read_message_id FROM chat_room_members")
        .all()
        .map((row: any) => [row.id, row.last_read_message_id]),
    );

  // The predicate unreadCounts uses: a message past the read state.
  const unread = (db: any, member: string) =>
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM chat_messages m JOIN chat_room_members r ON r.room_id = m.room_id
         WHERE r.id = ? AND m.id > COALESCE(r.last_read_message_id, '00000000-0000-0000-0000-000000000000')`,
      )
      .get(member).n;

  it("moves a read state naming no message of its room to the room's newest message", ({
    expect,
  }) => {
    const db = seeded();
    db.exec(sql);

    expect(readStates(db)).toEqual({
      stray: v7(3),
      "other-room": v7(3),
      valid: v7(1),
      "never-read": null,
      "empty-room": null,
    });
  });

  it("lets a member whose read state was a stray id see the next message as unread", ({
    expect,
  }) => {
    const db = seeded();
    db.exec(
      `INSERT INTO chat_messages (id, room_id) VALUES ('${v7(5)}', 'general')`,
    );
    // Before the repair the stray id sorts past the new message.
    expect(unread(db, "stray")).toBe(0);

    db.exec(sql);
    db.exec(
      `INSERT INTO chat_messages (id, room_id) VALUES ('${v7(6)}', 'general')`,
    );
    // v7(5) arrived before the repair and stays read; v7(6) is unread.
    expect(unread(db, "stray")).toBe(1);
  });

  it("is a no-op the second time", ({ expect }) => {
    const db = seeded();
    db.exec(sql);
    const once = readStates(db);
    db.exec(sql);
    expect(readStates(db)).toEqual(once);
  });
});
