import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The Go Bay's hosts are retired (#E207, #Q4968): every reference is cleared,
 * the hosts are deleted, and `host_jobs` is rebuilt without `host_id`.
 *
 * Every database the suite builds is created from the entities, so no other
 * spec holds a legacy row. This one builds the schema from the migrations that
 * precede these three, seeds a host and everything that pointed at it, and
 * applies the SQL the way D1 does: foreign keys on, one transaction a file,
 * so `PRAGMA foreign_keys=OFF` does nothing.
 */
describe("go hosts retired migration", () => {
  const MIGRATIONS = [
    "20261213163659_retire_go_hosts",
    "20261213163803_rebuild_host_jobs",
    "20261213163928_host_job_logs_back",
  ];
  const dir = join(import.meta.dirname, "../migrations/sqlite");
  const before = readdirSync(dir)
    .filter((name) => /^\d{14}_/.test(name) && name < MIGRATIONS[0])
    .sort();

  const exec = (db: any, name: string) => {
    const sql = readFileSync(join(dir, name, "migration.sql"), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
  };

  /**
   * Inserts one row, filling every NOT NULL column without a default that
   * the caller left out, so a seed names only what the spec is about.
   */
  const insert = (db: any, table: string, row: Record<string, unknown>) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
      pk: number;
    }>;
    const full: Record<string, unknown> = { ...row };
    for (const column of columns) {
      if (column.name in full) continue;
      if (!column.notnull || column.dflt_value !== null || column.pk) continue;
      full[column.name] = /int|real/i.test(column.type) ? 0 : "x";
    }
    const names = Object.keys(full);
    db.prepare(
      `INSERT INTO ${table} (${names.map((n) => `\`${n}\``).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...names.map((n) => full[n] as any));
  };

  const migrated = () => {
    const db: any = new DatabaseSync(":memory:", {
      enableForeignKeyConstraints: false,
    });
    // As D1 has it. macOS' own SQLite, which Bun runs on, turns it on, and a
    // renamed table then leaves the foreign keys that point at it behind.
    db.exec("PRAGMA legacy_alter_table=OFF");
    for (const name of before) exec(db, name);

    const host = "6f1c2f9a-2b5e-4c1d-9a3e-8d7b6c5a4f30";
    const command = "7a2d3e0b-3c6f-4d2e-8b4f-9e8c7d6b5a41";
    const cloudflare = "8b3e4f1c-4d7a-4e3f-9c5a-0f9d8e7c6b52";
    insert(db, "hosts", {
      id: host,
      project_id: 1,
      slug: "ovh-1",
      type: "bay",
    });
    insert(db, "hosts", {
      id: cloudflare,
      project_id: 1,
      slug: "cf-1",
      type: "cloudflare",
    });
    insert(db, "host_commands", { id: command, host_id: host });
    insert(db, "host_jobs", { id: "j1", project_id: 1, host_id: host });
    insert(db, "host_job_logs", { id: "l1", job_id: "j1" });
    insert(db, "host_projects", { id: 1, host_id: host, project_id: 2 });
    insert(db, "app_instances", {
      id: "i1",
      host_id: host,
      resource_host_id: host,
    });
    insert(db, "app_instances", {
      id: "i2",
      env: "staging",
      resource_host_id: "a-machine",
    });
    insert(db, "app_instances", {
      id: "i3",
      env: "production",
      host_id: cloudflare,
      resource_host_id: cloudflare,
    });
    insert(db, "stacks", { id: "s1", host_id: host });
    insert(db, "stack_environments", { id: "e1", host_id: host });
    insert(db, "chat_agents", { id: "a1", host_id: host });
    insert(db, "prompts", { id: "p1", host: "ovh-1" });
    insert(db, "monitors", { id: "m1", grace_host: "ovh-1" });
    insert(db, "deployments", { id: "d1", command_id: command });
    insert(db, "agent_accounts", { id: "c1", project_id: 1 });

    db.exec("PRAGMA foreign_keys=ON");
    for (const name of MIGRATIONS) {
      db.exec("BEGIN");
      exec(db, name);
      db.exec("COMMIT");
    }
    return db;
  };

  const all = (db: any, sql: string) =>
    (db.prepare(sql).all() as any[]).map((row) => ({ ...row }));

  it("empties the hosts, their commands and their jobs", ({ expect }) => {
    const db = migrated();
    for (const table of [
      "hosts",
      "host_commands",
      "host_jobs",
      "host_job_logs",
    ]) {
      expect(all(db, `SELECT * FROM ${table}`), table).toEqual([]);
    }
  });

  it("clears every reference to a host and keeps the rows", ({ expect }) => {
    const db = migrated();
    expect(
      all(
        db,
        "SELECT id, host_id, resource_host_id FROM app_instances ORDER BY id",
      ),
    ).toEqual([
      { id: "i1", host_id: null, resource_host_id: null },
      // A machine's id is not a host's: it stays.
      { id: "i2", host_id: null, resource_host_id: "a-machine" },
      // A Cloudflare host's id stays, for the repoint to an account to carry.
      {
        id: "i3",
        host_id: null,
        resource_host_id: "8b3e4f1c-4d7a-4e3f-9c5a-0f9d8e7c6b52",
      },
    ]);
    expect(all(db, "SELECT host_id FROM stacks")).toEqual([{ host_id: null }]);
    expect(all(db, "SELECT host_id FROM stack_environments")).toEqual([
      { host_id: null },
    ]);
    expect(all(db, "SELECT host_id FROM chat_agents")).toEqual([
      { host_id: null },
    ]);
    expect(all(db, "SELECT host FROM prompts")).toEqual([{ host: null }]);
    expect(all(db, "SELECT grace_host FROM monitors")).toEqual([
      { grace_host: null },
    ]);
    expect(all(db, "SELECT command_id FROM deployments")).toEqual([
      { command_id: null },
    ]);
    expect(all(db, "SELECT id FROM agent_accounts")).toEqual([{ id: "c1" }]);
  });

  it("takes a machine's job and its log", ({ expect }) => {
    const db = migrated();
    db.exec("PRAGMA foreign_keys=OFF");
    insert(db, "host_jobs", { id: "j2", project_id: 1, machine_id: "m" });
    db.exec("PRAGMA foreign_keys=ON");
    insert(db, "host_job_logs", { id: "l2", job_id: "j2" });
    expect(all(db, "SELECT id FROM host_job_logs")).toEqual([{ id: "l2" }]);
    db.exec("DELETE FROM host_jobs");
    expect(all(db, "SELECT id FROM host_job_logs")).toEqual([]);
  });
});
