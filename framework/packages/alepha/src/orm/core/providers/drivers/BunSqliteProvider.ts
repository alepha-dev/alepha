import type { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { $env, $hook, $inject, $store, AlephaError } from "alepha";
import { DataDirectory } from "alepha/system";
import type { SQLiteBunDatabase } from "drizzle-orm/bun-sqlite";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";

import {
  type BunSqliteProviderOptions,
  bunSqliteOptions,
} from "../../atoms/bunSqliteOptions.ts";
import { DbError } from "../../errors/DbError.ts";
import type { TransactionOptions } from "../../interfaces/TransactionOptions.ts";
import { databaseEnvSchema } from "../../schemas/databaseEnvSchema.ts";
import { DatabaseUrlParser } from "../../services/DatabaseUrlParser.ts";
import { SqliteModelBuilder } from "../../services/SqliteModelBuilder.ts";
import type { StatementSite } from "../OrmRuntimeRules.ts";
import { DatabaseProvider, type SQLLike } from "./DatabaseProvider.ts";

export { type BunSqliteProviderOptions, bunSqliteOptions };

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Bun SQLite provider using Drizzle ORM with Bun's native SQLite client.
 *
 * This provider uses Bun's built-in `bun:sqlite` for SQLite connections,
 * which provides excellent performance on the Bun runtime.
 *
 * @example
 * ```ts
 * // Set DATABASE_URL environment variable
 * // DATABASE_URL=sqlite://./my-database.db
 *
 * // Or configure programmatically
 * alepha.with({
 *   provide: DatabaseProvider,
 *   use: BunSqliteProvider,
 * });
 *
 * // Or use options atom
 * alepha.store.mut(bunSqliteOptions, (old) => ({
 *   ...old,
 *   path: ":memory:",
 * }));
 * ```
 */
export class BunSqliteProvider extends DatabaseProvider {
  protected readonly env = $env(databaseEnvSchema);
  protected readonly dataDir = $inject(DataDirectory);
  /**
   * @internal Driver plumbing, outside semver.
   */
  protected readonly builder = $inject(SqliteModelBuilder);
  protected readonly urls = $inject(DatabaseUrlParser);
  protected readonly options = $store(bunSqliteOptions);

  protected sqlite?: Database;
  /**
   * @internal Driver plumbing, outside semver.
   */
  protected bunDb?: SQLiteBunDatabase;
  /**
   * Drizzle's factory, imported by {@link connect}: `bun:sqlite` is loaded on
   * Bun only.
   *
   * @internal Driver plumbing, outside semver.
   */
  protected drizzle?: typeof import("drizzle-orm/bun-sqlite").drizzle;

  public get name() {
    return "sqlite";
  }

  public override readonly dialect = "sqlite";

  public override get url(): string {
    const path = this.options.path ?? this.env.DATABASE_URL;
    if (path) {
      const parsed = this.urls.parse(path);
      if (parsed && parsed.kind !== "sqlite") {
        throw new AlephaError(
          `A ${parsed.kind} DATABASE_URL is not supported by the SQLite provider.`,
        );
      }
      return path;
    }

    if (this.alepha.isTest() || this.alepha.isServerless()) {
      return ":memory:";
    }

    // Same guard as `NodeSqliteProvider.url`, for the same reasons: the
    // scratch file lives in `node_modules`, nothing backs it up, and
    // `alepha dev` pushed its schema there with an empty migrations journal.
    // A migration run is let through with a warning.
    if (this.alepha.isProduction()) {
      if (!this.isMigrationRun()) {
        throw new AlephaError(
          `DATABASE_URL is required in production. Without it the SQLite provider falls back to '${this.dataDir.resolve("bun-sqlite.db")}', a development scratch file: it is deleted by 'npm ci', it is not backed up, and it already holds the schema 'alepha dev' pushed with an empty migrations journal, so migrations replay and fail. Set DATABASE_URL to a path outside the bundle (e.g. 'sqlite:///var/lib/myapp/db.sqlite') or to a postgres:// URL.`,
        );
      }

      this.log.warn(
        `Migrating '${this.dataDir.resolve("bun-sqlite.db")}', the development scratch database. Set DATABASE_URL if this was meant to migrate a deployed one.`,
      );
    }

    // `<DATA_DIR>/bun-sqlite.db`, beside the app's other local data.
    return this.dataDir.resolve("bun-sqlite.db");
  }

  /**
   * @internal Driver plumbing, outside semver.
   */
  public override get db(): PgAsyncDatabase<any> {
    if (!this.bunDb) {
      throw new AlephaError("Database not initialized");
    }

    return this.bunDb as unknown as PgAsyncDatabase<any>;
  }

  public override get nativeConnection(): unknown {
    return this.sqlite;
  }

  public override get usesSyncTransactions(): boolean {
    return true;
  }

  /**
   * Same rationale as `NodeSqliteProvider.transactional`: drizzle's bun-sqlite
   * driver wraps a synchronous `BEGIN`/`COMMIT` around the callback, so an
   * async callback would commit before its awaited work finishes and rollback
   * could never happen. Use awaited BEGIN/COMMIT/ROLLBACK on the native
   * connection, serialized on the single shared connection.
   */
  public override async transactional<R>(
    fn: () => Promise<R>,
    options?: TransactionOptions,
  ): Promise<R> {
    const existing = this.alepha.get("alepha.orm.tx");
    if (existing) {
      this.assertJoinable(options);
      return fn();
    }

    // Switched off by a test (`DATABASE_TRANSACTIONS=false`): run bare, as
    // the base class and D1 do.
    if (!this.supportsTransactions) {
      return fn();
    }

    const sqlite = this.sqlite;
    if (!sqlite) {
      throw new AlephaError("Database not initialized");
    }

    return this.runExclusiveNativeTransaction(
      (sql) => sqlite.run(sql),
      fn,
      options,
    );
  }

  protected override async executeStatement(
    query: SQLLike,
  ): Promise<Array<Record<string, unknown>>> {
    return (this.bunDb as SQLiteBunDatabase).all(query);
  }

  /**
   * Always a native exclusive transaction, even with ordinary transactions
   * switched off: that switch emulates D1, whose batch is still atomic.
   */
  protected override runAtomicBatch(
    statements: SQLLike[],
    site?: StatementSite,
  ): Promise<Array<Record<string, unknown>[]>> {
    const sqlite = this.sqlite;
    if (!sqlite) {
      throw new AlephaError("Database not initialized");
    }
    return this.runExclusiveNativeTransaction(
      (sql) => sqlite.run(sql),
      () => this.executeEach(statements, site),
    );
  }

  /**
   * Open the sqlite connection outside the normal `start` lifecycle.
   *
   * CLI commands that load the app via `loadAlephaFromServerEntryFile` set
   * `ALEPHA_CLI_IMPORT`, which makes `run(alepha)` return before
   * `alepha.start()`, so nothing else opens this connection. Those commands
   * (e.g. `db baseline mark`) call this directly, matching the
   * `connect?()`/`close?()` pattern `db push --dry-run` already uses.
   */
  public override async connect(): Promise<void> {
    if (this.sqlite) {
      return;
    }

    // Check if we're running in Bun
    if (typeof Bun === "undefined") {
      throw new AlephaError(
        "BunSqliteProvider requires the Bun runtime. Use NodeSqliteProvider for Node.js.",
      );
    }

    // A specifier bundlers do not resolve: a bundle for another runtime
    // (a jsdom spec, a browser build reaching a server barrel) would
    // otherwise fail on the Bun built-in it can never load.
    const bunSqlite = "bun:sqlite";
    const { Database } = (await import(
      /* @vite-ignore */ bunSqlite
    )) as typeof import("bun:sqlite");
    this.drizzle = (await import("drizzle-orm/bun-sqlite")).drizzle;

    const parsed = this.urls.parse(this.url);
    const filepath = parsed?.kind === "sqlite" ? parsed.path : this.url;

    if (filepath !== ":memory:" && filepath !== "") {
      const dir = dirname(filepath);
      if (dir) {
        await mkdir(dir, { recursive: true }).catch(() => null);
      }
    }

    this.sqlite = new Database(filepath);
    // `bun:sqlite` opens with foreign keys off, where `node:sqlite`, D1 and
    // Postgres enforce them: without this every `db.ref()` (cascade, set
    // null, the refusal of a dangling reference) is inert on Bun.
    this.sqlite.run("PRAGMA foreign_keys = ON");
    // On in Apple's SQLite, which Bun uses on macOS, and off everywhere else:
    // with it, a migration that renames a table leaves the foreign keys of
    // the others on the old name (#Q6741).
    this.sqlite.run("PRAGMA legacy_alter_table = OFF");

    this.initDrizzle();

    this.log.info(`Using Bun SQLite database at ${filepath}`);
  }

  /**
   * Initialize Drizzle on the open connection, called by {@link connect}: the
   * seam of `NodeSqliteProvider.initDrizzle`, for a subclass that watches or
   * limits statements by wrapping `this.sqlite` first. Drizzle's `bun:sqlite`
   * driver prepares them through `query`, where `node:sqlite` has `prepare`.
   */
  protected initDrizzle(): void {
    if (!this.sqlite || !this.drizzle) {
      throw new AlephaError("Database not initialized");
    }
    this.bunDb = this.drizzle({
      client: this.sqlite,
      logger: {
        logQuery: (query: string, params: unknown[]) => {
          this.log.trace(query, { params });
        },
      },
    });
    this.gateSyncSession((this.bunDb as any).session);
  }

  /**
   * Close the connection opened by {@link connect}.
   */
  public override async close(): Promise<void> {
    if (this.sqlite) {
      this.log.debug("Closing Bun SQLite connection...");
      this.sqlite.close();
      this.sqlite = undefined;
      this.bunDb = undefined;
      this.alepha.store.set("alepha.orm.sync", undefined, {
        skipEvents: true,
        skipContext: true,
      });
      this.log.info("Bun SQLite connection closed");
    }
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: async () => {
      await this.connect();

      // Never migrate in serverless mode - migrations should be applied during deployment
      if (!this.alepha.isServerless()) {
        await this.migrate();
        this.keepSqliteStatistics(
          (sql) =>
            this.sqlite?.prepare<Record<string, unknown>, []>(sql).all() ?? [],
        );
      }
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    priority: "last",
    handler: async () => {
      if (this.sqlite) {
        this.releaseSqliteStatistics(
          (sql) =>
            this.sqlite?.prepare<Record<string, unknown>, []>(sql).all() ?? [],
        );
      }
      await this.close();
    },
  });

  protected override async runMigrator(
    migrationsFolder: string,
    options?: { init?: boolean },
  ): Promise<{ exitCode?: string } | void> {
    const { migrate } = await import("drizzle-orm/bun-sqlite/migrator");

    // See NodeSqliteProvider.runMigrator for the full reasoning:
    // SQLite ignores `PRAGMA foreign_keys` inside a transaction, drizzle
    // wraps migrations in one, and `DROP TABLE` performs an implicit
    // `DELETE FROM`, so a generated table-rebuild silently cascades every
    // child row away. The pragma has to be set out here, before drizzle
    // opens its transaction.
    const foreignKeysWereOn =
      (this.sqlite!.query("PRAGMA foreign_keys").get() as any)?.foreign_keys ===
      1;

    if (foreignKeysWereOn) this.sqlite!.run("PRAGMA foreign_keys=OFF");
    try {
      const result = migrate(this.bunDb!, {
        migrationsFolder,
        ...options,
      });

      const violations = this.sqlite!.query("PRAGMA foreign_key_check").all();
      if (violations.length > 0) {
        throw new DbError(
          `Migration left ${violations.length} foreign key violation(s); the database was not migrated cleanly`,
        );
      }

      return result;
    } finally {
      if (foreignKeysWereOn) this.sqlite!.run("PRAGMA foreign_keys=ON");
    }
  }
}
