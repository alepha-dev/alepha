import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Alepha } from "alepha";
import { AlephaOrm, DatabaseProvider } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * Accounts (#Q4958, epic #E206): stored ranks and API keys are never
 * reseeded, so the migration maps the account permissions from what each
 * one holds: `account:read` from `agent_account:read` or `host:read`,
 * `account:manage` from `agent_account:manage` or any of
 * `host:create`/`update`/`delete`, `account:lend` from
 * `agent_account:manage` or `host:lend`. Safe to run twice. Proven on
 * SQLite (D1's dialect) and, under `alepha test --dialect postgres`, on
 * Postgres.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

describe("account permission migration", () => {
  const migration = (dialect: "sqlite" | "postgres") =>
    readFileSync(
      join(
        import.meta.dirname,
        dialect === "sqlite"
          ? "../migrations/sqlite/20261212231042_accounts/migration.sql"
          : "../migrations/postgres/20261130184629_agent_accounts/migration.sql",
      ),
      "utf8",
    );
  const grants = (sql: string) =>
    sql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.includes("UPDATE"));
  const before: Record<string, string[]> = {
    admin: ["project:read", "agent_account:read", "agent_account:manage"],
    hostOnly: ["project:read", "host:read", "host:delete"],
    lender: ["project:read", "host:lend"],
    custom: ["project:read", "host:create"],
    none: ["project:read"],
    already: ["host:read", "account:read"],
  };
  const after: Record<string, string[]> = {
    admin: [
      "project:read",
      "agent_account:read",
      "agent_account:manage",
      "account:read",
      "account:manage",
      "account:lend",
    ],
    hostOnly: [
      "project:read",
      "host:read",
      "host:delete",
      "account:read",
      "account:manage",
    ],
    lender: ["project:read", "host:lend", "account:lend"],
    custom: ["project:read", "host:create", "account:manage"],
    none: ["project:read"],
    already: ["host:read", "account:read"],
  };

  it("maps the account permissions from the agent account and host ones, on SQLite, twice over", ({
    expect,
  }) => {
    const db: any = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE organization_ranks (id text PRIMARY KEY, permissions text NOT NULL);
      CREATE TABLE api_keys (id text PRIMARY KEY, permissions text NOT NULL);
    `);
    for (const table of ["organization_ranks", "api_keys"]) {
      const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?)`);
      for (const [id, permissions] of Object.entries(before))
        insert.run(id, JSON.stringify(permissions));
    }
    for (let pass = 0; pass < 2; pass++)
      for (const statement of grants(migration("sqlite"))) db.exec(statement);
    for (const table of ["organization_ranks", "api_keys"]) {
      const rows = db.prepare(`SELECT id, permissions FROM ${table}`).all();
      expect(
        Object.fromEntries(
          rows.map((row: any) => [row.id, JSON.parse(row.permissions)]),
        ),
      ).toEqual(after);
    }
  });

  it.runIf(onPostgres)(
    "maps the account permissions from the agent account and host ones, on Postgres, twice over",
    async ({ expect }) => {
      const alepha = Alepha.create({
        env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
      }).with(AlephaOrm);
      const database = alepha.inject(DatabaseProvider);
      await alepha.start();
      try {
        for (const table of ["organization_ranks", "api_keys"]) {
          await database.execute(
            `CREATE TABLE "${table}" ("id" text PRIMARY KEY, "permissions" text[] NOT NULL)`,
          );
          for (const [id, permissions] of Object.entries(before))
            await database.execute(
              `INSERT INTO "${table}" VALUES ('${id}', ARRAY[${permissions.map((it) => `'${it}'`).join(", ")}]::text[])`,
            );
        }
        for (let pass = 0; pass < 2; pass++)
          for (const statement of grants(migration("postgres")))
            await database.execute(statement);
        for (const table of ["organization_ranks", "api_keys"]) {
          const rows = await database.execute(
            `SELECT "id", "permissions" FROM "${table}"`,
          );
          expect(
            Object.fromEntries(rows.map((row) => [row.id, row.permissions])),
          ).toEqual(after);
        }
      } finally {
        await alepha.stop();
      }
    },
  );
});
