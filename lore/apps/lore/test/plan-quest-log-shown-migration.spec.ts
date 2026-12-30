import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that drops Plan's stored `hideQuestLog` (#Q6606): the switch
 * now shows the pane, under `questLog`, off for every project that never set
 * it. No other spec sees an old key, so this one seeds some and applies the
 * SQL for real.
 */
describe("plan quest log migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261230180602_plan_quest_log_shown/migration.sql",
    ),
    "utf8",
  );

  it("drops hideQuestLog from Plan's options, and nothing else, twice over", ({
    expect,
  }) => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE project_capabilities (id integer PRIMARY KEY, key text NOT NULL, options text DEFAULT '{}' NOT NULL)",
    );
    const insert = db.prepare(
      "INSERT INTO project_capabilities (id, key, options) VALUES (?, ?, ?)",
    );
    insert.run(1, "plan", '{"epics":true,"hideQuestLog":true}');
    insert.run(2, "plan", '{"epics":false,"hideQuestLog":false}');
    insert.run(3, "plan", '{"epics":true}');
    insert.run(4, "ship", '{"track":true}');

    for (let run = 0; run < 2; run++) {
      db.exec(sql);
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
    }
    db.close();
  });
});
