import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that gives every machine a New runs value in each of its
 * projects (#Q6749, #E274): the machine a run naming none took is Auto, so
 * is the default CI machine, and the project's others are Spare.
 */
describe("machine New runs migration", () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      "../migrations/sqlite/20261231175540_machine_new_runs/migration.sql",
    ),
    "utf8",
  );

  const runs = JSON.stringify({ runners: { lanes: { write: 1 } } });
  const broken = JSON.stringify({ runners: { error: "no bay" } });

  const seeded = () => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE projects (id integer PRIMARY KEY, default_machine_id text, default_ci_machine_id text)",
    );
    db.exec(
      "CREATE TABLE machines (id text PRIMARY KEY, created_at integer NOT NULL, project_id integer NOT NULL, slug text NOT NULL)",
    );
    db.exec(
      "CREATE TABLE machine_inventories (id text PRIMARY KEY, machine_id text NOT NULL, data text NOT NULL)",
    );
    db.exec(
      "CREATE TABLE machine_projects (id integer PRIMARY KEY AUTOINCREMENT, created_at integer NOT NULL, machine_id text NOT NULL, project_id integer NOT NULL, created_by text)",
    );
    // 1: a default set by hand that runs jobs, an older machine beside it.
    // 2: no default; a lent machine whose loan is older than the home one.
    // 3: a default that no longer runs jobs, and no home row for it.
    // 4: no machine runs jobs.
    // 5: a default and a default CI machine, and a third one.
    db.exec(`INSERT INTO projects (id, default_machine_id, default_ci_machine_id) VALUES
      (1, 'b', NULL), (2, NULL, NULL), (3, 'e', NULL), (4, NULL, NULL), (5, 'h', 'g')`);
    db.exec(`INSERT INTO machines (id, created_at, project_id, slug) VALUES
      ('a', 100, 1, 'a'), ('b', 200, 1, 'b'),
      ('c', 300, 2, 'c'),
      ('d', 50, 3, 'd'), ('e', 10, 3, 'e'),
      ('f', 10, 4, 'f'),
      ('g', 10, 5, 'g'), ('h', 20, 5, 'h'), ('i', 5, 5, 'i')`);
    db.exec(`INSERT INTO machine_inventories (id, machine_id, data) VALUES
      ('1', 'a', '${runs}'), ('2', 'b', '${runs}'), ('3', 'c', '${runs}'),
      ('4', 'd', '${runs}'), ('5', 'e', '${broken}'),
      ('7', 'g', '${runs}'), ('8', 'h', '${runs}'), ('9', 'i', '${runs}')`);
    db.exec(`INSERT INTO machine_projects (created_at, machine_id, project_id) VALUES
      (100, 'a', 1), (200, 'b', 1),
      (300, 'c', 2), (250, 'd', 2),
      (50, 'd', 3),
      (10, 'f', 4),
      (10, 'g', 5), (20, 'h', 5), (5, 'i', 5)`);
    return db;
  };

  const values = (db: any) =>
    Object.fromEntries(
      db
        .prepare(
          "SELECT machine_id, project_id, new_runs FROM machine_projects ORDER BY project_id, machine_id",
        )
        .all()
        .map((row: any) => [
          `${row.project_id}:${row.machine_id}`,
          row.new_runs,
        ]),
    );

  it("makes the machine used by default today Auto and the project's others Spare", ({
    expect,
  }) => {
    const db = seeded();
    db.exec(sql);

    expect(values(db)).toEqual({
      // The default set by hand, though another is older.
      "1:a": "spare",
      "1:b": "auto",
      // No default: the oldest, a loan older than the home machine.
      "2:c": "spare",
      "2:d": "auto",
      // The default runs no jobs any more: the oldest that does. Its home
      // row was missing, and is there now.
      "3:d": "auto",
      "3:e": "spare",
      // Nothing runs jobs, nothing was the default: nothing moves.
      "4:f": "auto",
      // The default and the default CI machine.
      "5:g": "auto",
      "5:h": "auto",
      "5:i": "spare",
    });
  });

  it("gives a lent machine one value per project", ({ expect }) => {
    const db = seeded();
    db.exec(sql);
    // d is Auto at home and in project 2; c, at home in 2, is Spare there.
    expect(values(db)["3:d"]).toBe("auto");
    expect(values(db)["2:c"]).toBe("spare");
  });

  it("leaves a machine attached afterwards on Auto", ({ expect }) => {
    const db = seeded();
    db.exec(sql);
    db.exec(
      "INSERT INTO machine_projects (created_at, machine_id, project_id) VALUES (999, 'a', 2)",
    );
    expect(values(db)["2:a"]).toBe("auto");
  });
});
