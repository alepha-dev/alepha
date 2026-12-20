import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Alepha } from "alepha";
import { AlephaOrm, DatabaseProvider } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * Bots (#Q5697): stored ranks and API keys are never reseeded, so the `bots`
 * migration renames `chat:agent` to `bot:manage` wherever it is held (and
 * drops it where both are), gives `bot:*` to a row holding `chat:*`, which
 * covered it, leaves every other permission where it was, and is safe to run
 * twice. Proven on SQLite and, under `alepha test --dialect postgres`, on
 * Postgres.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

describe("bot permission migration", () => {
  const migration = (dialect: "sqlite" | "postgres") =>
    readFileSync(
      join(
        import.meta.dirname,
        dialect === "sqlite"
          ? "../migrations/sqlite/20261221104911_bots/migration.sql"
          : "../migrations/postgres/20261221104948_bots/migration.sql",
      ),
      "utf8",
    );
  const grants = (sql: string) =>
    sql
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.includes("UPDATE"));
  const before: Record<string, string[]> = {
    admin: ["chat:read", "chat:agent", "chat:write", "chat:manage"],
    member: ["chat:read", "chat:write"],
    wildcard: ["project:read", "chat:*"],
    both: ["chat:agent", "bot:manage", "chat:read"],
    done: ["bot:manage", "chat:*", "bot:*"],
  };
  const after: Record<string, string[]> = {
    admin: ["chat:read", "bot:manage", "chat:write", "chat:manage"],
    member: ["chat:read", "chat:write"],
    wildcard: ["project:read", "chat:*", "bot:*"],
    both: ["bot:manage", "chat:read"],
    done: ["bot:manage", "chat:*", "bot:*"],
  };

  it("rewrites chat:agent to bot:manage, on SQLite, twice over", ({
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
    "rewrites chat:agent to bot:manage, on Postgres, twice over",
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
