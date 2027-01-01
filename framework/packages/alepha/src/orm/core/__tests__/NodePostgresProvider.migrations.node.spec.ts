import { Alepha } from "alepha";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { NodePostgresProvider } from "../providers/drivers/NodePostgresProvider.ts";

class TestPostgresProvider extends NodePostgresProvider {
  /**
   * In test mode `PostgresProvider` generates a throwaway schema per run, so
   * `schema` is never "public": clear it to exercise the plain path.
   */
  public clearTestSchema(): void {
    this.schemaForTesting = undefined;
  }

  public testClientOptions() {
    return this.getClientOptions();
  }

  public testNeedsDedicatedMigrationClient(): boolean {
    return this.needsDedicatedMigrationClient();
  }
}

describe("NodePostgresProvider migrations", () => {
  const boot = (env: Record<string, string>) => {
    const alepha = Alepha.create({
      env: {
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
        ...env,
      },
    });
    return alepha.inject(TestPostgresProvider);
  };

  describe("search_path", () => {
    it("should run migrations on a single dedicated connection", async () => {
      // `SET search_path` followed by `migrate()` is two statements on a
      // POOL, which is free to hand the second one a different connection,
      // one that never saw the SET: the migration would create its tables in
      // `public` while the app reads them from the configured schema.
      const provider = boot({ POSTGRES_SCHEMA: "tenant" });

      expect(provider.testNeedsDedicatedMigrationClient()).toBe(true);
    });

    it("should not open a dedicated client when the schema is public", async () => {
      // Nothing to SET, so nothing to race: the normal pool is fine and a
      // second client would just be waste on every boot.
      const provider = boot({});
      provider.clearTestSchema();

      expect(provider.testNeedsDedicatedMigrationClient()).toBe(false);
    });

    it("should send the schema in the startup packet, after the URL's own options", async () => {
      const provider = boot({
        DATABASE_URL:
          "postgres://user:pass@localhost:5432/app?options=-c%20work_mem%3D8MB",
      });

      expect(provider.testClientOptions().options).toBe(
        `-c work_mem=8MB -c search_path=${provider.schema},public`,
      );
      provider.clearTestSchema();
      expect(provider.testClientOptions().options).toBeUndefined();
    });
  });

  describe("client options", () => {
    it("should map the pool settings, seconds to milliseconds", async () => {
      const options = boot({
        POOL_MAX: "3",
        POOL_IDLE_TIMEOUT: "20",
        POOL_CONNECT_TIMEOUT: "7",
      }).testClientOptions();

      expect(options.max).toBe(3);
      expect(options.idleTimeoutMillis).toBe(20_000);
      expect(options.connectTimeout).toBe(7_000);
    });

    it("should leave the pool settings to the driver when none is set", async () => {
      const options = boot({}).testClientOptions();

      expect(options).not.toHaveProperty("max");
      expect(options).not.toHaveProperty("idleTimeoutMillis");
      expect(options).not.toHaveProperty("connectTimeout");
      expect(options).not.toHaveProperty("reconnect");
    });

    it("should fail at once on serverless instead of waiting for the database", async () => {
      const options = boot({ ALEPHA_SERVERLESS: "true" }).testClientOptions();

      expect(options.reconnect).toBe(false);
    });

    it.each([
      ["", false],
      ["?sslmode=disable", false],
      ["?ssl=false", false],
      ["?sslmode=allow", "require"],
      ["?sslmode=prefer", "require"],
      ["?sslmode=require", "require"],
      ["?sslmode=verify-ca", "verify-ca"],
      ["?sslmode=verify-full", "verify-full"],
    ])("should read TLS from '%s' as %s", async (query, ssl) => {
      const provider = boot({
        DATABASE_URL: `postgres://user:pass@localhost:5432/app${query}`,
      });

      expect(provider.testClientOptions().ssl).toBe(ssl);
    });
  });
});

/**
 * Against the compose Postgres, which has no TLS: what the driver does with
 * a refusal is the server's answer, not an option.
 */
describe("NodePostgresProvider connection", () => {
  const connect = async (query: string, env: Record<string, string> = {}) => {
    const url = new URL(String(process.env.POSTGRES_TEST_URL));
    url.search = query;
    const alepha = Alepha.create({
      env: { DATABASE_URL: url.toString(), ...env },
    });
    const provider = alepha.inject(TestPostgresProvider);
    await provider.connect();
    return provider;
  };

  it.each(["sslmode=prefer", "sslmode=allow"])(
    "falls back to plain text under %s when the server has no TLS",
    async (query) => {
      const provider = await connect(query);
      try {
        expect(await provider.execute(sql`SELECT 1 AS one`)).toEqual([
          { one: 1 },
        ]);
        // The lock and migration connections follow.
        expect(provider.testClientOptions().ssl).toBe(false);
      } finally {
        await provider.close();
      }
    },
  );

  it("refuses a server without TLS under sslmode=require", async () => {
    await expect(connect("sslmode=require")).rejects.toThrow(/TLS/);
  });

  it("scopes every pooled connection to the schema", async () => {
    const provider = await connect("");
    try {
      const paths = await Promise.all(
        [1, 2, 3].map(() =>
          provider.db.transaction(async (tx) => {
            const { rows } = (await tx.execute(
              sql`SELECT current_setting('search_path') AS path, pg_sleep(0.05)`,
            )) as unknown as { rows: Array<{ path: string }> };
            return rows[0].path;
          }),
        ),
      );
      expect(new Set(paths)).toEqual(new Set([`${provider.schema},public`]));
    } finally {
      await provider.close();
    }
  });

  it("answers raw statements with text for temporal and int8 values", async () => {
    const provider = await connect("");
    try {
      const [row] = await provider.execute(
        sql`SELECT '2026-01-02'::date AS d, '2026-01-02 03:04:05'::timestamp AS t, 9007199254740993::int8 AS big, '{"a":1}'::jsonb AS doc`,
      );
      expect(row).toEqual({
        d: "2026-01-02",
        t: "2026-01-02 03:04:05",
        big: "9007199254740993",
        doc: { a: 1 },
      });
    } finally {
      await provider.close();
    }
  });

  it("runs a statement on the pool while a transaction is open", async () => {
    // What `{ tx: null }` asks for. The driver refuses it by default.
    const provider = await connect("");
    try {
      const rows = await provider.db.transaction(async () => {
        return (
          (await provider.db.execute(sql`SELECT 1 AS one`)) as unknown as {
            rows: unknown[];
          }
        ).rows;
      });
      expect(rows).toEqual([{ one: 1 }]);
    } finally {
      await provider.close();
    }
  });
});
