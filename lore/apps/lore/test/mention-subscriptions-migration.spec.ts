import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that writes every member's default `mention` subscription
 * (#Q4802), in-app only, applied for real.
 */
describe("mention subscriptions migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261208140516_mention_subscriptions/migration.sql",
    ),
    "utf8",
  );

  const setup = () => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE organization_members (organization_id text NOT NULL, user_id text NOT NULL);
      CREATE TABLE projects (id integer PRIMARY KEY, organization_id text, deleted_at integer);
      CREATE TABLE notification_preferences (user_id text NOT NULL, muted_categories text DEFAULT '[]' NOT NULL);
      CREATE TABLE event_subscriptions (
        id text PRIMARY KEY,
        project_id integer NOT NULL,
        key text NOT NULL,
        event text NOT NULL,
        filter text,
        member_id text,
        channel_id text,
        channels text NOT NULL,
        not_mine integer DEFAULT false NOT NULL,
        not_members integer DEFAULT false NOT NULL,
        created_by text,
        muted_at integer,
        created_at integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
        updated_at integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
      );
      CREATE UNIQUE INDEX event_subscriptions_project_id_key_idx ON event_subscriptions (project_id, key);
      INSERT INTO projects VALUES (1, 'org-a', NULL), (2, 'org-b', NULL), (3, 'org-c', 1700000000000);
      INSERT INTO organization_members VALUES ('org-a', 'ada'), ('org-a', 'bob'), ('org-b', 'ada'), ('org-c', 'ada'), ('org-b', 'cy');
      INSERT INTO notification_preferences VALUES ('cy', '["mentions","releases"]');
      INSERT INTO event_subscriptions (id, project_id, key, event, member_id, channels)
        VALUES ('kept', 1, 'mention|*|member:bob', 'mention', 'bob', '["inapp","email"]');
    `);
    return db;
  };

  it("writes one in-app row per member and live project, keeping a row already there", ({
    expect,
  }) => {
    const db = setup();
    db.exec(sql);

    const rows = db
      .prepare(
        "SELECT id, project_id, key, event, member_id, channels, created_by, muted_at FROM event_subscriptions ORDER BY project_id, member_id",
      )
      .all();
    expect(
      rows.map((row: any) => [
        row.project_id,
        row.key,
        row.member_id,
        row.channels,
        row.muted_at !== null,
      ]),
    ).toEqual([
      [1, "mention|*|member:ada", "ada", '["inapp"]', false],
      [1, "mention|*|member:bob", "bob", '["inapp","email"]', false],
      [2, "mention|*|member:ada", "ada", '["inapp"]', false],
      // Mentions muted on the account: written paused. A deleted project
      // (3) gets none.
      [2, "mention|*|member:cy", "cy", '["inapp"]', true],
    ]);
    for (const row of rows.filter((it: any) => it.id !== "kept"))
      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
  });

  it("writes nothing more when it runs twice", ({ expect }) => {
    const db = setup();
    db.exec(sql);
    db.exec(sql);

    expect(
      db.prepare("SELECT count(*) AS n FROM event_subscriptions").get().n,
    ).toBe(4);
  });
});
