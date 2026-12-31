import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that takes quest usage out (#Q6609): both tables go, rows
 * included, and Plan's stored `cost` option with them. No other spec sees an
 * old row, so this one seeds some and applies the SQL for real.
 */
describe("drop quest usage migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261231183554_drop_quest_usage/migration.sql",
    ),
    "utf8",
  );

  it("drops both tables and Plan's cost option, and nothing else", ({
    expect,
  }) => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE quests (id integer PRIMARY KEY);
      CREATE TABLE quest_usage (id text PRIMARY KEY, project_id integer, created_at text, quest_id integer REFERENCES quests(id) ON DELETE CASCADE, job_id text);
      CREATE INDEX quest_usage_quest_id_created_at_idx ON quest_usage (quest_id, created_at);
      CREATE INDEX quest_usage_project_id_created_at_idx ON quest_usage (project_id, created_at);
      CREATE INDEX quest_usage_job_id_idx ON quest_usage (job_id);
      CREATE TABLE model_prices (id text PRIMARY KEY, model text);
      CREATE UNIQUE INDEX model_prices_model_idx ON model_prices (model);
      CREATE TABLE project_capabilities (id integer PRIMARY KEY, key text NOT NULL, options text DEFAULT '{}' NOT NULL);
      INSERT INTO quests VALUES (1);
      INSERT INTO quest_usage VALUES ('u', 1, '2026-12-01', 1, NULL);
      INSERT INTO model_prices VALUES ('p', 'a-model');
      INSERT INTO project_capabilities VALUES
        (1, 'plan', '{"epics":true,"cost":true}'),
        (2, 'plan', '{"epics":false,"cost":false}'),
        (3, 'plan', '{"epics":true}'),
        (4, 'ship', '{"track":true}');
    `);

    db.exec(sql);

    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name),
    ).toEqual(["quests", "project_capabilities"]);
    expect(db.prepare("SELECT id FROM quests").all()).toHaveLength(1);
    expect(
      db
        .prepare("SELECT options FROM project_capabilities ORDER BY id")
        .all()
        .map((row) => JSON.parse(String(row.options))),
    ).toEqual([
      { epics: true },
      { epics: false },
      { epics: true },
      { track: true },
    ]);
    db.close();
  });
});
