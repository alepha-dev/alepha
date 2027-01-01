import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that deletes the stored `activity` capability (#Q6830): a key
 * the enum no longer holds fails to decode, so a row left behind would break
 * every read of its project's capabilities.
 */
describe("activity capability removed migration", () => {
  const read = (dialect: string, folder: string) =>
    readFileSync(
      join(
        import.meta.dirname,
        `../migrations/${dialect}/${folder}/migration.sql`,
      ),
      "utf8",
    );

  // The statement is plain SQL on both sides, and SQLite reads the double
  // quotes of Postgres too.
  for (const [dialect, folder] of [
    ["sqlite", "20270101141918_activity_capability_removed"],
    ["postgres", "20270101142046_activity_capability_removed"],
  ]) {
    it(`deletes the activity rows and keeps every other one (${dialect})`, ({
      expect,
    }) => {
      const db: any = new DatabaseSync(":memory:");
      db.exec(
        "CREATE TABLE project_capabilities (id integer PRIMARY KEY, project_id integer NOT NULL, key text NOT NULL)",
      );
      db.exec(
        "INSERT INTO project_capabilities (project_id, key) VALUES (1, 'activity'), (1, 'plan'), (1, 'reports'), (2, 'activity')",
      );

      db.exec(read(dialect, folder));

      expect(
        db
          .prepare(
            "SELECT project_id, key FROM project_capabilities ORDER BY id",
          )
          .all()
          .map((row: any) => `${row.project_id}:${row.key}`),
      ).toEqual(["1:plan", "1:reports"]);
    });
  }
});
