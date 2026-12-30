import { AlephaError } from "alepha";
import { sql } from "drizzle-orm";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { Pool, PoolConfig } from "drizzle-orm/postgres";

import {
  type PostgresLockSession,
  PostgresProvider,
} from "./PostgresProvider.ts";

/**
 * PostgreSQL provider for Node.js, on Drizzle Postgres: the pure-JavaScript
 * driver bundled with `drizzle-orm` (`drizzle-orm/postgres`).
 */
export class NodePostgresProvider extends PostgresProvider {
  /**
   * A statement in flight is raced against its signal, never cancelled
   * (#Q3746): the caller is released at once, the statement finishes alone.
   * A Postgres cancel names a server process, not a statement, so one sent
   * as a read ends interrupts whatever that connection runs next, another
   * caller's statement included. The protocol has no safer cancel, whatever
   * the client library.
   */
  protected override readonly racesStatementSignal: boolean = true;

  /**
   * How long the first connection may take, in milliseconds, before the log
   * says what the boot is waiting for.
   */
  protected readonly slowConnectWarning: number = 2_000;

  /**
   * @internal Driver plumbing, outside semver.
   */
  protected client?: Pool;

  /**
   * @internal Driver plumbing, outside semver.
   */
  protected pg?: PgAsyncDatabase<any>;

  /**
   * @internal Driver plumbing, outside semver.
   */
  protected driverModules?: Promise<{
    createPool: typeof import("drizzle-orm/postgres").createPool;
    connect: typeof import("drizzle-orm/postgres").connect;
    drizzle: typeof import("drizzle-orm/postgres").drizzle;
    migrate: typeof import("drizzle-orm/postgres/migrator").migrate;
  }>;

  /**
   * Set once the server refused TLS under `sslmode=prefer` or `allow`: every
   * later connection is then opened in plain text.
   */
  protected tlsRefused = false;

  /**
   * Get the Drizzle Postgres database instance.
   *
   * @internal Driver plumbing, outside semver.
   */
  public override get db(): PgAsyncDatabase<any> {
    if (!this.pg) {
      throw new AlephaError("Database not initialized");
    }

    return this.pg;
  }

  /**
   * The driver, loaded on the first connect or migrate, never at boot:
   * Postgres is part of every app, and a SQLite app must not evaluate a
   * driver it never opens. Loaded once.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected loadDriver() {
    this.driverModules ??= (async () => {
      const [driver, migrator] = await Promise.all([
        import("drizzle-orm/postgres"),
        import("drizzle-orm/postgres/migrator"),
      ]);
      return {
        createPool: driver.createPool,
        connect: driver.connect,
        drizzle: driver.drizzle,
        migrate: migrator.migrate,
      };
    })();
    return this.driverModules;
  }

  protected override async runMigrator(
    migrationsFolder: string,
    options?: { init?: boolean },
  ): Promise<{ exitCode?: string } | void> {
    const { connect, drizzle, migrate } = await this.loadDriver();
    const config = {
      migrationsFolder,
      migrationsTable: this.migrationsTable,
      ...options,
    };
    if (!this.needsDedicatedMigrationClient()) {
      return await migrate(this.db as any, config);
    }

    // Schema-free migration SQL resolves against `search_path`. The startup
    // packet carries it, but a connection pooler (Neon and friends) may drop
    // that, so it is SET as well.
    //
    // `SET` followed by `migrate()` is two statements, and a pool is free to
    // run them on two connections: the tables would land in `public` while
    // the app reads them from the configured schema. Migrations run once at
    // boot, so they get one connection of their own, which makes "the
    // session that was SET" and "the session that migrates" the same one.
    const client = await connect(this.getClientOptions());
    try {
      const db = drizzle({ client });
      await db.execute(sql.raw(`SET search_path TO ${this.schema}, public`));
      return await migrate(db, config);
    } finally {
      await client.end();
    }
  }

  /**
   * A connection of its own, not one checked out of the app's pool: with
   * `POOL_MAX=1` that would leave the migration none to run on.
   */
  protected override async openLockSession(): Promise<PostgresLockSession> {
    const { connect } = await this.loadDriver();
    const client = await connect(this.getClientOptions());
    return {
      query: async (text, params) =>
        (await client.query(text, params ?? [], { mode: "object" })).rows,
      close: async () => {
        await client.end();
      },
    };
  }

  /**
   * Whether migrations need a session-pinned connection: i.e. whether there
   * is a `search_path` to set at all.
   */
  protected needsDedicatedMigrationClient(): boolean {
    return this.schema !== "public";
  }

  // -------------------------------------------------------------------------------------------------------------------

  public async connect(): Promise<void> {
    this.log.debug("Connect ..", this.describeTarget());

    const { drizzle } = await this.loadDriver();
    this.client = await this.openPool();
    this.pg = drizzle({
      // No in-flight cancel (#Q3746): see `racesStatementSignal`.
      client: this.client,
      logger: {
        // forward logs
        logQuery: (query: string, params: unknown[]) => {
          this.log.trace(query, { params });
        },
      },
    }) as unknown as PgAsyncDatabase<any>;

    this.log.info("Connection OK");
  }

  public async close(): Promise<void> {
    if (this.client) {
      this.log.debug("Close...");

      await this.client.end();

      this.client = undefined;
      this.pg = undefined;

      this.log.info("Connection closed");
    }
  }

  /**
   * A pool that answered one statement, in plain text when the server has no
   * TLS and `sslmode` only prefers it.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected async openPool(): Promise<Pool> {
    try {
      return await this.openTestedPool();
    } catch (error) {
      if (!this.mayFallBackToPlainText(error)) {
        throw error;
      }
      this.log.debug("The server has no TLS, connecting in plain text");
      this.tlsRefused = true;
      return await this.openTestedPool();
    }
  }

  /**
   * The driver retries a server that does not answer for up to 30 seconds,
   * so an app may boot before its database. The log says so, since the boot
   * would otherwise hang in silence.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected async openTestedPool(): Promise<Pool> {
    const { createPool } = await this.loadDriver();
    const pool = createPool(this.getClientOptions());
    this.wrapPoolAcquire(pool);
    const slow = setTimeout(() => {
      this.log.warn("Postgres does not answer yet, still trying ..", {
        ...this.describeTarget(),
        error: pool.lastError?.message,
      });
    }, this.slowConnectWarning);
    try {
      await pool.execute("SELECT 1");
      return pool;
    } catch (error) {
      // Its reconnection timers outlive the failure.
      await pool.end().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(slow);
    }
  }

  /**
   * Wrap `pool.acquire()` to measure how long a caller waits for a
   * connection of its own (a transaction, a batch, a cursor) in the caller's
   * ALS context (`db.pool-wait`). A standalone statement shares a pipelined
   * connection and checks none out. No-op on serverless, browser, and under
   * test.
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

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Map the DATABASE_URL and the pool settings to the driver's options. A
   * single connection takes the same ones and ignores the pool's.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected getClientOptions(): PoolConfig {
    const url = new URL(this.url);

    const options: PoolConfig = {
      url: this.url,
      ssl: this.ssl(url),
      // Raw statements read temporal values as Postgres's text and int8 as
      // its digits. Mapped queries decode per column whatever these say.
      temporal: "string",
      int8: "string",
      // `{ tx: null }` runs a statement outside the open transaction on
      // purpose, which the driver's guard would refuse.
      txGuard: false,
    };

    // Pool options: only set when explicitly configured via env vars
    if (this.pgEnv.POOL_MAX != null) options.max = this.pgEnv.POOL_MAX;
    if (this.pgEnv.POOL_IDLE_TIMEOUT != null)
      options.idleTimeoutMillis = this.pgEnv.POOL_IDLE_TIMEOUT * 1000;
    if (this.pgEnv.POOL_CONNECT_TIMEOUT != null)
      options.connectTimeout = this.pgEnv.POOL_CONNECT_TIMEOUT * 1000;

    // A function is billed while it waits, and its platform kills it first.
    if (this.alepha.isServerless()) {
      options.reconnect = false;
    }

    // Sent in the startup packet, so every connection resolves schema-free
    // SQL to the schema, and `RESET ALL` restores it rather than wiping it.
    if (this.schema !== "public") {
      options.options = [
        url.searchParams.get("options"),
        `-c search_path=${this.schema},public`,
      ]
        .filter(Boolean)
        .join(" ");
    }

    return options;
  }

  /**
   * TLS as the URL's `sslmode` asks for it, off without one. `require`,
   * `prefer` and `allow` encrypt without checking the certificate, as in
   * libpq; the last two accept a server that has no TLS.
   */
  protected ssl(url: URL): false | "require" | "verify-ca" | "verify-full" {
    const mode =
      url.searchParams.get("sslmode") ?? url.searchParams.get("ssl") ?? "";
    if (["", "disable", "false", "0"].includes(mode) || this.tlsRefused) {
      return false;
    }
    return mode === "verify-ca" || mode === "verify-full" ? mode : "require";
  }

  /**
   * Whether the server refused TLS and `sslmode` only prefers it.
   */
  protected mayFallBackToPlainText(error: unknown): boolean {
    const mode = new URL(this.url).searchParams.get("sslmode");
    return (
      !this.tlsRefused &&
      (mode === "prefer" || mode === "allow") &&
      error instanceof Error &&
      /does not support TLS|refused TLS/.test(error.message)
    );
  }

  /**
   * Where the provider connects, as a log may print it: no user, no password.
   */
  protected describeTarget(): Record<string, unknown> {
    const url = new URL(this.url);
    return {
      host: url.hostname,
      port: Number(url.port || 5432),
      database: decodeURIComponent(url.pathname.replace("/", "")),
      schema: this.schema,
    };
  }
}
