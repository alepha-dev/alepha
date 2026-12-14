import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Alepha } from "alepha";
import { AlephaOrm, DatabaseProvider } from "alepha/orm";
import { describe, it } from "vitest";

/**
 * The landing status's backfill (#Q5099) on Postgres, over `pull_requests`
 * documents stored as JSON string scalars, as a database written through
 * Bun.SQL holds them (#Q5127): `jsonb_array_length` refused a string, and
 * the migration failed on every boot. Runs under
 * `alepha test --dialect postgres`.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

describe("quest landing migration (postgres)", () => {
  const statements = () =>
    readFileSync(
      join(
        import.meta.dirname,
        "../migrations/postgres/20261213201436_quest_landing/migration.sql",
      ),
      "utf8",
    )
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);

  it.runIf(onPostgres)(
    "normalises string-shaped pull_requests, then marks the quests and epics landing",
    async ({ expect }) => {
      const alepha = Alepha.create({
        env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
      }).with(AlephaOrm);
      const database = alepha.inject(DatabaseProvider);
      await alepha.start();
      try {
        await database.execute(
          `CREATE TABLE "pull_requests" ("id" serial PRIMARY KEY, "project_id" integer NOT NULL, "url" text NOT NULL, "state" text NOT NULL)`,
        );
        await database.execute(
          `CREATE TABLE "epics" ("id" integer PRIMARY KEY, "status" text NOT NULL, "pull_requests" jsonb)`,
        );
        await database.execute(
          `CREATE TABLE "quests" ("id" integer PRIMARY KEY, "project_id" integer NOT NULL, "epic_id" integer, "completed_at" timestamptz, "pull_requests" jsonb)`,
        );
        const open = "https://github.com/acme/app/pull/1";
        const merged = "https://github.com/acme/app/pull/2";
        const epicPr = "https://github.com/acme/app/pull/3";
        await database.execute(
          `INSERT INTO "pull_requests" ("project_id", "url", "state") VALUES (1, '${open}', 'open'), (1, '${merged}', 'merged'), (1, '${epicPr}', 'draft')`,
        );
        const asString = (urls: string[]) =>
          `to_jsonb('${JSON.stringify(urls.map((url) => ({ url })))}'::text)`;
        await database.execute(
          `INSERT INTO "epics" VALUES (10, 'completed', ${asString([epicPr])}), (11, 'completed', NULL)`,
        );
        await database.execute(
          `INSERT INTO "quests" VALUES
            (1, 1, NULL, now(), ${asString([open])}),
            (2, 1, NULL, now(), ${asString([merged])}),
            (3, 1, 10, now(), ${asString([])}),
            (4, 1, 11, now(), '[{"url":"${open}"}]'::jsonb),
            (5, 1, NULL, now(), NULL),
            (6, 1, NULL, now(), to_jsonb('"[]"'::text)),
            (7, 1, NULL, now(), 'null'::jsonb),
            (8, 1, NULL, now(), '{"url":"${open}"}'::jsonb)`,
        );

        for (const statement of statements()) {
          await database.execute(statement);
        }

        const quests = await database.execute(
          `SELECT "id", jsonb_typeof("pull_requests") AS "type", "landing_at" IS NOT NULL AS "landing" FROM "quests" ORDER BY "id"`,
        );
        expect(quests).toEqual([
          { id: 1, type: "array", landing: true },
          { id: 2, type: "array", landing: false },
          { id: 3, type: "array", landing: true },
          { id: 4, type: "array", landing: true },
          { id: 5, type: null, landing: false },
          // Shapes no driver should have written: left as they are, read as
          // no pull request, and never a failed boot.
          { id: 6, type: "string", landing: false },
          { id: 7, type: "null", landing: false },
          { id: 8, type: "object", landing: false },
        ]);
        const epics = await database.execute(
          `SELECT "id", "status", jsonb_typeof("pull_requests") AS "type" FROM "epics" ORDER BY "id"`,
        );
        expect(epics).toEqual([
          { id: 10, status: "landing", type: "array" },
          { id: 11, status: "landing", type: null },
        ]);
      } finally {
        await alepha.stop();
      }
    },
  );
});
