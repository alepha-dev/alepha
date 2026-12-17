import { AlephaError } from "alepha";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { Pool, PostgresDatabase } from "drizzle-orm/postgres";

import type { SQLLike } from "./DatabaseProvider.ts";
import {
  type PostgresLockSession,
  PostgresProvider,
} from "./PostgresProvider.ts";

/**
 * Bun PostgreSQL provider using Drizzle ORM on Drizzle Postgres, the
 * pure-JS driver bundled with `drizzle-orm` (`drizzle-orm/postgres`).
 *
 * It used `Bun.SQL` until drizzle-orm rc.6, which refuses a string-mode
 * `timestamptz` on that driver (Bun decodes it to a `Date` and drops the
 * session's offset), and every Alepha timestamp is one (#Q4679).
 *
 * @example
 * ```ts
 * // Set DATABASE_URL environment variable
 * // DATABASE_URL=postgres://user:password@localhost:5432/database
 *
 * // Or configure programmatically
 * alepha.with({
 *   provide: DatabaseProvider,
 *   use: BunPostgresProvider,
 * });
 * ```
 */
export class BunPostgresProvider extends PostgresProvider {
  /**
   * Drizzle Postgres cannot cancel a statement already sent, so a read whose
   * signal aborts is raced instead, as on Node (#Q3746).
   */
  protected override readonly racesStatementSignal: boolean = true;

  /**
   * @internal Driver plumbing, outside semver.
   */
  protected client?: Pool;
  /**
   * @internal Driver plumbing, outside semver.
   */
  protected bunDb?: PostgresDatabase;

  /**
   * Get the Drizzle Postgres database instance.
   *
   * @internal Driver plumbing, outside semver.
   */
  public override get db(): PgAsyncDatabase<any> {
    if (!this.bunDb) {
      throw new AlephaError("Database not initialized");
    }

    return this.bunDb as unknown as PgAsyncDatabase<any>;
  }

  /**
   * Drizzle Postgres answers a raw statement with a result object, where
   * postgres.js answers with the rows.
   */
  protected override async executeStatement(
    statement: SQLLike,
  ): Promise<Array<Record<string, unknown>>> {
    const result = (await this.executor.execute(statement)) as unknown as
      | Array<Record<string, unknown>>
      | { rows: Array<Record<string, unknown>> };
    return Array.isArray(result) ? result : result.rows;
  }

  protected override async runMigrator(
    migrationsFolder: string,
    options?: { init?: boolean },
  ): Promise<{ exitCode?: string } | void> {
    const { migrate } = await import("drizzle-orm/postgres/migrator");
    return await migrate(this.bunDb!, {
      migrationsFolder,
      migrationsTable: this.migrationsTable,
      ...options,
    });
  }

  /**
   * A connection checked out of the pool for the migration lock. The pool
   * holds several connections by default, so the migration still has one to
   * run on; with `POOL_MAX=1` it would not, and the boot would wait for the
   * lock timeout.
   */
  protected override async openLockSession(): Promise<
    PostgresLockSession | undefined
  > {
    if (!this.client) {
      return undefined;
    }
    const { client, release } = await this.client.connect();
    return {
      query: async (text, params) =>
        (await client.query(text, params ?? [])).rows,
      close: async () => {
        release();
      },
    };
  }

  // -------------------------------------------------------------------------------------------------------------------

  public async connect(): Promise<void> {
    this.log.debug("Connect ..");

    // Check if we're running in Bun
    if (typeof Bun === "undefined") {
      throw new AlephaError(
        "BunPostgresProvider requires the Bun runtime. Use NodePostgresProvider for Node.js.",
      );
    }

    const { createPool, drizzle } = await import("drizzle-orm/postgres");

    this.client = createPool({
      url: this.url,
      // Sent in the startup packet, so every pooled connection is scoped
      // to the schema, and `RESET ALL` restores it rather than wiping it.
      options:
        this.schema !== "public"
          ? `-c search_path=${this.schema},public`
          : undefined,
      // Raw statements read as postgres.js reads them on Node: temporal
      // values as Postgres's text, int8 as its digits. Mapped queries
      // decode per column whatever these say.
      temporal: "string",
      int8: "string",
      max: this.pgEnv.POOL_MAX ?? undefined,
      idleTimeoutMillis:
        this.pgEnv.POOL_IDLE_TIMEOUT != null
          ? this.pgEnv.POOL_IDLE_TIMEOUT * 1000
          : undefined,
      connectTimeout:
        this.pgEnv.POOL_CONNECT_TIMEOUT != null
          ? this.pgEnv.POOL_CONNECT_TIMEOUT * 1000
          : undefined,
    });

    this.wrapPoolAcquire(this.client);

    // Test connection
    await this.client.execute("SELECT 1");

    this.bunDb = drizzle({
      client: this.client,
      logger: {
        logQuery: (query: string, params: unknown[]) => {
          this.log.trace(query, { params });
        },
      },
    });

    this.log.info("Connection OK");
  }

  /**
   * Wrap `pool.acquire()` to measure exclusive connection checkout wait
   * (`transaction`/`begin`, `batch`, `connect`, `cursor`, non-pipelined
   * queries) in the caller's ALS context (`db.pool-wait`). No-op on
   * serverless, browser, and under test.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected wrapPoolAcquire(pool: Pick<Pool, "acquire">): void {
    if (
      this.alepha.isServerless() ||
      this.alepha.isTest() ||
      this.alepha.isBrowser()
    ) {
      return;
    }
    const originalAcquire = pool.acquire.bind(pool);
    pool.acquire = async () => {
      const unit = this.runtimeRules.currentUnit();
      const started = this.runtimeRules.now();
      try {
        return await originalAcquire();
      } finally {
        const waitMs = this.runtimeRules.now() - started;
        if (waitMs > 0) {
          this.runtimeRules.onPoolWait(waitMs, unit);
        }
      }
    };
  }

  public async close(): Promise<void> {
    if (this.client) {
      this.log.debug("Close...");

      await this.client.end();

      this.client = undefined;
      this.bunDb = undefined;

      this.log.info("Connection closed");
    }
  }
}
