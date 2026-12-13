import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that folds the `agent_account.*` events into `account.*`
 * (#Q5082): a subscription keeps its row, its event and its key renamed, and
 * the recent events are renamed too. Every other row is left alone.
 */
describe("account events migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261213213005_account_events/migration.sql",
    ),
    "utf8",
  );

  const seeded = () => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE event_subscriptions (id text PRIMARY KEY, project_id integer NOT NULL, key text NOT NULL, event text NOT NULL)",
    );
    db.exec(
      "CREATE UNIQUE INDEX event_subscriptions_key ON event_subscriptions (project_id, key)",
    );
    db.exec(
      "CREATE TABLE project_events (id text PRIMARY KEY, project_id integer NOT NULL, name text NOT NULL)",
    );
    db.exec(`INSERT INTO event_subscriptions (id, project_id, key, event) VALUES
      ('a', 1, 'agent_account.created|*|member:ana', 'agent_account.created'),
      ('b', 1, 'agent_account.revoked|*|channel:ops', 'agent_account.revoked'),
      ('c', 2, 'agent_account.deleted|*|member:bob', 'agent_account.deleted'),
      ('d', 1, 'host.offline|h1|member:ana', 'host.offline')`);
    db.exec(`INSERT INTO project_events (id, project_id, name) VALUES
      ('e1', 1, 'agent_account.created'),
      ('e2', 1, 'host.offline')`);
    return db;
  };

  it("renames each agent account subscription and event to its account twin, and nothing else", ({
    expect,
  }) => {
    const db = seeded();
    db.exec(sql);

    expect(
      db
        .prepare("SELECT id, key, event FROM event_subscriptions ORDER BY id")
        .all(),
    ).toEqual([
      {
        id: "a",
        key: "account.created|*|member:ana",
        event: "account.created",
      },
      {
        id: "b",
        key: "account.revoked|*|channel:ops",
        event: "account.revoked",
      },
      {
        id: "c",
        key: "account.deleted|*|member:bob",
        event: "account.deleted",
      },
      { id: "d", key: "host.offline|h1|member:ana", event: "host.offline" },
    ]);
    expect(
      db.prepare("SELECT id, name FROM project_events ORDER BY id").all(),
    ).toEqual([
      { id: "e1", name: "account.created" },
      { id: "e2", name: "host.offline" },
    ]);
  });
});
