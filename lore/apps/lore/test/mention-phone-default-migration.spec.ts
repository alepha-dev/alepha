import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that adds the phone to the default `mention` subscription
 * (#Q6134), applied for real.
 */
describe("mention phone default migration", () => {
  const [file] = globSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/*_mention_phone_default/migration.sql",
    ),
  );
  const sql = readFileSync(file!, "utf8");

  it("moves the rows still at the old default, and no other", ({ expect }) => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE event_subscriptions (
        id text PRIMARY KEY,
        event text NOT NULL,
        member_id text,
        channels text NOT NULL,
        muted_at integer
      );
      INSERT INTO event_subscriptions VALUES
        ('default', 'mention', 'ada', '["inapp"]', NULL),
        ('paused', 'mention', 'bob', '["inapp"]', 1700000000000),
        ('chosen', 'mention', 'cy', '["inapp","email"]', NULL),
        ('email', 'mention', 'dee', '["email"]', NULL),
        ('other', 'release.published', 'ada', '["inapp"]', NULL);
    `);
    db.exec(sql);
    db.exec(sql);

    expect(
      db
        .prepare("SELECT id, channels, muted_at FROM event_subscriptions")
        .all()
        .map((row) => [row.id, row.channels, row.muted_at]),
    ).toEqual([
      ["default", '["inapp","push"]', null],
      ["paused", '["inapp","push"]', 1700000000000],
      ["chosen", '["inapp","email"]', null],
      ["email", '["email"]', null],
      ["other", '["inapp"]', null],
    ]);
  });
});
