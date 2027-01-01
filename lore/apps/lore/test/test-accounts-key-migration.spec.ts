import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, it } from "vitest";

/**
 * The migration that renames the persona key to the framework's variable
 * (#Q6876). Dropping it instead would leave every copy with sign-in on and no
 * key, and keeping its date would have Lore mint links its copy answers 404.
 */
describe("test accounts key migration", () => {
  const read = (dialect: string, folder: string) =>
    readFileSync(
      join(
        import.meta.dirname,
        `../migrations/${dialect}/${folder}/migration.sql`,
      ),
      "utf8",
    );

  // Plain SQL on both sides, and SQLite reads the double quotes of Postgres.
  for (const [dialect, folder] of [
    ["sqlite", "20270101214122_test_accounts_key"],
    ["postgres", "20270101214630_test_accounts_key"],
  ]) {
    it(`renames the key, dates it now, and drops the mode (${dialect})`, ({
      expect,
    }) => {
      const db: any = new DatabaseSync(":memory:");
      db.function("now", () => Date.now());
      db.exec(
        "CREATE TABLE app_secrets (id integer PRIMARY KEY, updated_at integer, key text NOT NULL, value_sealed text NOT NULL)",
      );
      db.exec(
        "INSERT INTO app_secrets (updated_at, key, value_sealed) VALUES (1, 'LORE_PERSONA_KEY', 'sealed'), (1, 'LORE_PERSONA_MODE', 'agents'), (1, 'APP_SECRET', 'own')",
      );

      db.exec(read(dialect, folder));

      const rows = db
        .prepare(
          "SELECT key, value_sealed, updated_at FROM app_secrets ORDER BY id",
        )
        .all();
      expect(rows.map((row: any) => [row.key, row.value_sealed])).toEqual([
        ["TEST_ACCOUNTS_KEY", "sealed"],
        ["APP_SECRET", "own"],
      ]);
      expect(rows[0].updated_at).toBeGreaterThan(1);
      expect(rows[1].updated_at).toBe(1);
    });
  }
});
