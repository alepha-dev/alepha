import { AlephaError } from "alepha";
import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type postgres from "postgres";

import {
  type PostgresLockSession,
  PostgresProvider,
} from "./PostgresProvider.ts";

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

  static readonly SSL_MODES = [
    "require",
    "allow",
    "prefer",
    "verify-full",
  ] as const;

  protected client?: postgres.Sql;
  /**
   * @internal Driver plumbing, outside semver.
   */
  protected driverModules?: Promise<{
    postgres: typeof postgres;
    drizzle: typeof import("drizzle-orm/postgres-js").drizzle;
    migrate: typeof import("drizzle-orm/postgres-js/migrator").migrate;
  }>;
  /**
   * @internal Driver plumbing, outside semver.
   */
  protected pg?: PostgresJsDatabase;

  /**
   * Get the Drizzle Postgres database instance.
   *
   * @internal Driver plumbing, outside semver.
   */
  public override get db(): PostgresJsDatabase {
    if (!this.pg) {
      throw new AlephaError("Database not initialized");
    }

    return this.pg;
  }

  /**
   * postgres.js serializes a json or jsonb parameter with `JSON.stringify`,
   * but drizzle's json columns and Alepha's `schema` type hand it a value
   * they already stringified. Encoded twice, every document landed as a JSON
   * string scalar: reads round-tripped, and every JSON operator in SQL
   * (`->>`, `@>`, `jsonb_array_elements`) saw a string. A string goes
   * through as the JSON text it is; anything else is stringified once.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected static jsonPassThrough<T extends postgres.Sql<any>>(client: T): T {
    const serialize = (value: unknown) =>
      typeof value === "string" ? value : JSON.stringify(value);
    const serializers = client.options.serializers as Record<
      string,
      (value: unknown) => unknown
    >;
    for (const oid of ["114", "3802"]) {
      serializers[oid] = serialize;
    }
    return client;
  }

  /**
   * drizzle-orm rc.6 stopped installing text parsers on the postgres.js
   * client, so a raw statement (`execute`, an atomic batch read back by
   * `decodeRow`) received postgres.js's own `Date` for `date`, `timestamp`
   * and `timestamptz` where every caller expects Postgres's text. Mapped
   * queries are unaffected: drizzle decodes those from raw text itself.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected static temporalAsText<T extends postgres.Sql<any>>(client: T): T {
    const parsers = client.options.parsers as Record<
      string,
      (value: string) => unknown
    >;
    for (const oid of ["1082", "1114", "1184"]) {
      parsers[oid] = (value) => value;
    }
    return client;
  }

  /**
   * The postgres.js client and its drizzle adapter, loaded on the first
   * connect or migrate, never at boot: Postgres is part of every app, and a
   * SQLite app must not evaluate a driver it never opens. Loaded once.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected loadDriver() {
    this.driverModules ??= (async () => {
      const [pg, drizzleModule, migrator] = await Promise.all([
        import("postgres"),
        import("drizzle-orm/postgres-js"),
        import("drizzle-orm/postgres-js/migrator"),
      ]);
      const factory = (pg.default ?? pg) as typeof postgres;
      return {
        postgres: ((options: postgres.Options<any>) =>
          NodePostgresProvider.temporalAsText(
            NodePostgresProvider.jsonPassThrough(factory(options)),
          )) as unknown as typeof postgres,
        drizzle: drizzleModule.drizzle,
        migrate: migrator.migrate,
      };
    })();
    return this.driverModules;
  }

  protected override async runMigrator(
    migrationsFolder: string,
    options?: { init?: boolean },
  ): Promise<{ exitCode?: string } | void> {
    const { postgres, drizzle, migrate } = await this.loadDriver();
    if (!this.needsDedicatedMigrationClient()) {
      return await migrate(this.db, {
        migrationsFolder,
        migrationsTable: this.migrationsTable,
        ...options,
      });
    }

    // Schema-free migration SQL resolves against `search_path`, and
    // postgres.js does not support the `connection` startup parameter with
    // pooled connections (Neon and friends), so it has to be SET explicitly.
    //
    // But `SET` followed by `migrate()` is two statements against a POOL:
    // postgres.js is free to hand the migration a different connection, one
    // that never saw the SET, and the tables land in `public` while the app
    // reads them from the configured schema. Migrations run once at boot and
    // are not a hot path, so they get their own single-connection client:
    // `max: 1` makes "the session that was SET" and "the session that
    // migrates" provably the same one.
    const client = postgres(this.migrationClientOptions());
    try {
      const db = drizzle({ client });
      await db.execute(sql.raw(`SET search_path TO ${this.schema}, public`));
      return await migrate(db, {
        migrationsFolder,
        migrationsTable: this.migrationsTable,
        ...options,
      });
    } finally {
      await client.end();
    }
  }

  /**
   * A single-connection client of its own, not a connection reserved from the
   * app's pool: with `POOL_MAX=1` a reserved connection would leave the
   * migration none to run on.
   */
  protected override async openLockSession(): Promise<PostgresLockSession> {
    const { postgres } = await this.loadDriver();
    const client = postgres(this.migrationClientOptions());
    return {
      query: async (text, params) =>
        await client.unsafe(text, (params ?? []) as any[]),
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

  /**
   * Client options for the migration-only connection: the app's connection
   * details, pinned to a single session. `max: 1` overrides any configured
   * `POOL_MAX`: that setting sizes the app's pool, and a pool is precisely
   * what must not be used here.
   */
  protected migrationClientOptions(): postgres.Options<any> {
    return { ...this.getClientOptions(), max: 1 };
  }

  // -------------------------------------------------------------------------------------------------------------------

  public async connect(): Promise<void> {
    const options = this.getClientOptions();

    this.log.debug("Connect ..", {
      ...options,
      password: options.password ? "****" : undefined, // hide password
    });

    const { postgres, drizzle } = await this.loadDriver();
    const client = postgres(options);
    await client`SELECT 1`; // test connection

    this.client = client;
    this.pg = drizzle({
      // No in-flight cancel (#Q3746): see `racesStatementSignal`.
      client,
      logger: {
        // forward logs
        logQuery: (query: string, params: unknown[]) => {
          this.log.trace(query, { params });
        },
      },
    });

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

  // -------------------------------------------------------------------------------------------------------------------

  /**
   * Map the DATABASE_URL to postgres client options.
   */
  protected getClientOptions(): postgres.Options<any> {
    const url = new URL(this.url);

    const options: postgres.Options<any> = {
      host: url.hostname,
      user: decodeURIComponent(url.username),
      database: decodeURIComponent(url.pathname.replace("/", "")),
      password: decodeURIComponent(url.password),
      port: Number(url.port || 5432),
      ssl: this.ssl(url),
      onnotice: () => {
        // let drizzle handle logs
      },
    };

    // Pool options: only set when explicitly configured via env vars
    if (this.pgEnv.POOL_MAX != null) options.max = this.pgEnv.POOL_MAX;
    if (this.pgEnv.POOL_IDLE_TIMEOUT != null)
      options.idle_timeout = this.pgEnv.POOL_IDLE_TIMEOUT;
    if (this.pgEnv.POOL_CONNECT_TIMEOUT != null)
      options.connect_timeout = this.pgEnv.POOL_CONNECT_TIMEOUT;

    // Set search_path at connection level so schema-free migration SQL
    // resolves to the correct PostgreSQL schema across all pool connections.
    if (this.schema !== "public") {
      options.connection = { search_path: `${this.schema}, public` };
    }

    return options;
  }

  protected ssl(
    url: URL,
  ): "require" | "allow" | "prefer" | "verify-full" | undefined {
    const mode = url.searchParams.get("sslmode");
    for (const it of NodePostgresProvider.SSL_MODES) {
      if (mode === it) {
        return it;
      }
    }
  }
}
