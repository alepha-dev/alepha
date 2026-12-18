import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import type { CloudflareD1QueryResult } from "../schemas/cloudflare.ts";

/**
 * A single discovered D1 migration: the bookkeeping name recorded in
 * `d1_migrations.name`, and the SQL file to run for it.
 */
export interface D1Migration {
  name: string;
  sqlPath: string;
}

/**
 * Discovering, ordering, applying and recording D1 migrations.
 *
 * ⚠️ **The transport is the D1 query API, not wrangler**, which is the whole of
 * #1514. Everything else here is unchanged from when it lived on `WranglerApi`:
 * both migration layouts, the deterministic ordering, wrangler's own
 * `d1_migrations` bookkeeping table, and the loud refusal when a directory
 * holds entries that are not migrations.
 *
 * Two reasons the transport had to move. A Worker cannot spawn a process, and
 * `orchestrator.up()`'s migrate step is the one part of a Cloudflare deploy
 * that shelled out. And reading the applied set back as JSON beats scraping
 * `--json` output with a regular expression, which is what the shell path did.
 *
 * ⚠️ **The transport is an ARGUMENT, not an injected field.** It carries a
 * Cloudflare credential, and inside Lore's Worker that credential belongs to
 * the host being deployed to rather than to the process - the same reason
 * `CloudflareDeployClient` takes its token and account id in its constructor.
 * Injecting a client here also made this service unreachable from a Worker
 * at all, back when the CLI's client (`CloudflareApi`, deleted in #E75)
 * pulled in `WranglerApi` and so `node:child_process`.
 *
 * ⚠️ **The two transports are not interchangeable, and picking the wrong one
 * loses data silently.** A migration FILE goes through
 * `CloudflareProvisionClient.d1Import`, which is what `wrangler d1 execute
 * --remote --file` uses; the bookkeeping statements go through
 * `CloudflareProvisionClient.d1Query`, which is what `--command` uses. Measured
 * 2026-09-07 against a real D1 with a five-row CASCADE child: the query
 * endpoint kept 0 of 5, the import flow kept 5 of 5. `PRAGMA
 * foreign_keys=OFF` is void under the first and honoured under the second.
 *
 * ⚠️ **A table-rebuild import can stay `active` indefinitely on D1 (#Q5642).**
 * Observed on a `PRAGMA foreign_keys=OFF` table rebuild: D1 held every poll
 * open and never left `active`, and every retry of the same SQL found the same
 * stuck import by its md5 (`init` answers it from its bookmark). Because each
 * poll is held open server-side, `CloudflareProvisionClient.pollImport` bounds
 * polling in wall-clock time (5 minutes) and fails with the migration name and
 * D1's last status/messages, and each migration name is logged before its
 * import begins.
 */
export class D1MigrationsService {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * The name wrangler gives its own bookkeeping table, and the shape it
   * creates, so `wrangler d1 migrations list` keeps working against a database
   * this service has migrated.
   */
  protected static readonly BOOKKEEPING =
    "CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);";

  protected async discoverD1Migrations(dir: string): Promise<D1Migration[]> {
    // `ls` is a raw readdir and throws ENOENT for a missing directory  -  an
    // app with no migrations folder is a valid state, not an error.
    // `{ hidden: true }`: `ls` hides dotfiles by default, so a directory
    // holding only `.archive/` (baselining's own output, alongside the
    // empty `meta/` it leaves behind) would otherwise read back as an
    // EMPTY directory rather than an unusable one  -  indistinguishable from
    // "nothing to do" instead of failing the guard below.
    const entries = (await this.fs.exists(dir))
      ? await this.fs.ls(dir, { hidden: true })
      : [];

    const migrations: D1Migration[] = [];
    const unrecognized: string[] = [];

    for (const raw of entries) {
      const entry = raw.split("/").pop() as string;

      // Pre-v1 drizzle-kit: flat `<name>.sql` files directly in the
      // directory. Still real for any project not yet baselined onto v1.
      if (entry.endsWith(".sql")) {
        migrations.push({ name: entry, sqlPath: this.fs.join(dir, entry) });
        continue;
      }

      // drizzle-kit v1: one folder per migration, `<tag>/migration.sql`.
      // The recorded name is the folder name  -  the only stable,
      // unambiguous identifier a v1 migration has (there is no longer a
      // `meta/_journal.json` `idx`/`tag` to key off).
      const nestedSqlPath = this.fs.join(dir, entry, "migration.sql");
      if (await this.fs.exists(nestedSqlPath)) {
        migrations.push({ name: entry, sqlPath: nestedSqlPath });
        continue;
      }

      // `meta/` is the pre-v1 layout's journal + snapshots directory  -  it
      // carries no migration SQL by design, not a sign anything is wrong.
      // `.archive/` is baselining's own output (see `archiveMigrations` in
      // `db.ts`)  -  visible now that `ls` above is called with
      // `{ hidden: true }`, and equally not a sign anything is wrong.
      if (entry === "meta" || entry === ".archive") {
        continue;
      }

      unrecognized.push(entry);
    }

    // The bug this guards against: an empty *discovery result* used to be
    // indistinguishable from an empty *directory*. drizzle-kit v1's folder
    // layout made that ambiguity real  -  every entry in the directory got
    // silently filtered out by the old flat-`.sql`-only filter, "0 pending
    // migrations" was reported, and a deploy would apply nothing while
    // claiming success. If there's something here and none of it looks
    // like a migration, that must be loud, not a cheerful no-op.
    //
    // This must fire whenever ANY entry is unrecognized, not only when
    // NOTHING was recognized. A directory with one valid migration next to
    // one corrupt folder (an aborted `generate`, a bad merge, a partial
    // checkout) used to pass silently  -  `migrations.length` was 1, so the
    // old `migrations.length === 0 &&` guard never fired, and the corrupt
    // folder was quietly dropped from the deploy while it reported success.
    if (unrecognized.length > 0) {
      throw new AlephaError(
        `'${dir}' contains ${unrecognized.length} ${unrecognized.length === 1 ? "entry" : "entries"} (${unrecognized.join(", ")}) not recognizable as migrations (expected '*.sql' or '<name>/migration.sql'). Refusing to read the migrations without ${unrecognized.length === 1 ? "it" : "them"}: fix or remove ${unrecognized.length === 1 ? "it" : "them"} before deploying or baselining.`,
      );
    }

    // Deploy order depends on this. `localeCompare` with no locale pinned
    // uses the host's default locale and ICU collation, which orders case
    // and punctuation differently from plain code-unit order  -  the wrong
    // instrument for a deterministic ordering that decides whether a table
    // rebuild runs before its table exists. An explicit code-unit
    // comparator is locale-independent by construction.
    migrations.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return migrations;
  }

  /**
   * The names already recorded in `d1_migrations`.
   *
   * Read out of the API's own JSON. The shell path scraped `--json` output
   * with `/"name":\s*"([^"]+)"/g`, which would have matched a `name` column of
   * any other table that happened to be in the same output.
   */
  protected async appliedNames(
    api: D1MigrationTransport,
    databaseId: string,
  ): Promise<string[]> {
    const answer = await api.d1Query(
      databaseId,
      `${D1MigrationsService.BOOKKEEPING} SELECT name FROM d1_migrations;`,
    );
    return answer
      .flatMap((it) => it.results ?? [])
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string");
  }

  /**
   * Apply pending D1 migrations, and answer how many it applied: what a
   * deployer records so a later rollback knows whether it crosses a schema
   * change (#Q3479).
   */
  public async apply(
    api: D1MigrationTransport,
    dbName: string,
    root?: string,
    migrationsDir = "migrations/sqlite",
  ): Promise<number> {
    const databaseId = await api.resolveD1Id(dbName);
    // ⚠️ The bookkeeping table and the names in it, in ONE query (#Q3386):
    // two round trips on every deploy, nothing changed or not. Read from the
    // database itself, never from a record kept elsewhere, so a time-travel
    // restore or a `baseline` that dropped `d1_migrations` is still seen.
    const applied = new Set(await this.appliedNames(api, databaseId));

    const dir = this.fs.join(root ?? ".", migrationsDir);
    const migrations = await this.discoverD1Migrations(dir);

    const pending = migrations.filter((it) => !applied.has(it.name));
    if (pending.length === 0) {
      this.log.info("No pending D1 migrations");
      return 0;
    }

    if (applied.size === 0 && pending.length > 1) {
      const batch = await this.freshBatch(pending);
      if (batch) {
        const names = pending.map((it) => it.name);
        this.log.info(
          `Applying ${pending.length} D1 migration(s) to an empty database in one import (${names.join(", ")}) ...`,
        );
        await this.importRecorded(api, databaseId, batch, names);
        this.log.info(`Applied ${pending.length} D1 migration(s)`);
        return pending.length;
      }
    }

    for (const migration of pending) {
      this.log.info(`Applying ${migration.name} ...`);
      // ⚠️ The whole file, as one request. Splitting on statement boundaries
      // here would separate a rebuild's `PRAGMA foreign_keys=OFF` from the
      // `DROP TABLE` it exists to protect.
      const sql = await this.fs.readTextFile(migration.sqlPath);
      if (this.endsTerminated(sql)) {
        // Its row inside the same import (#Q4805), as `freshBatch` does: the
        // file and the record of it land together or not at all, and two
        // files of identical content are two different imports.
        await this.importRecorded(
          api,
          databaseId,
          `${sql.endsWith("\n") ? sql : `${sql}\n`}${this.rowOf(migration)}`,
          [migration.name],
        );
        continue;
      }
      // Joined to the row, an unterminated last statement would swallow it.
      this.log.warn(
        `${migration.name} does not end on a terminated statement: its row is recorded apart`,
      );
      await api.d1Import(databaseId, sql, { name: migration.name });
      await api.d1Query(databaseId, this.rowOf(migration).trim());
    }

    this.log.info(`Applied ${pending.length} D1 migration(s)`);
    return pending.length;
  }

  /**
   * The bookkeeping row of a migration, as a statement of its own line.
   */
  protected rowOf(migration: D1Migration): string {
    return `INSERT INTO d1_migrations (name) VALUES ('${this.escape(migration.name)}');\n`;
  }

  /**
   * Imports SQL that records its own rows, then reads them back (#Q4805).
   *
   * D1 keeps every import under its file's md5, and answers a stored
   * `complete` for one it holds without saying whether it ran it again. After
   * a time-travel restore to before a migration, that answer is stale: the
   * database no longer holds the schema change, and the import was taken
   * as applied. The rows are the proof: they travel in the same import, so
   * they are present only if the database holds what the import did. Absent,
   * the import is sent once more under a salt of its own, a new md5 D1
   * cannot have stored, and a second absence is an error rather than a
   * migration recorded as applied when it is not.
   */
  protected async importRecorded(
    api: D1MigrationTransport,
    databaseId: string,
    sql: string,
    names: string[],
  ): Promise<void> {
    const label = names.join(", ");
    await api.d1Import(databaseId, sql, { name: label });
    let missing = await this.missingNames(api, databaseId, names);
    if (missing.length === 0) return;
    this.log.warn(
      `D1 answered the import of ${missing.join(", ")} as done, but the database does not hold it (a restore to before it?): running it again`,
    );
    await api.d1Import(
      databaseId,
      `${sql}-- alepha-import rerun ${crypto.randomUUID()}\n`,
      { name: label },
    );
    missing = await this.missingNames(api, databaseId, names);
    if (missing.length > 0) {
      throw new AlephaError(
        `D1 reported the migration import done, but d1_migrations does not record ${missing.join(", ")}: the database does not hold it.`,
      );
    }
  }

  protected async missingNames(
    api: D1MigrationTransport,
    databaseId: string,
    names: string[],
  ): Promise<string[]> {
    const recorded = new Set(await this.appliedNames(api, databaseId));
    return names.filter((name) => !recorded.has(name));
  }

  /**
   * Every pending migration of a database that has none applied, as ONE
   * import: each file verbatim, in order, each followed by its own bookkeeping
   * row.
   *
   * ## Why, and why only here
   *
   * An import is five round trips (init, upload, ingest, poll, and the
   * bookkeeping query), about 1.2 s. A first deploy of a fresh copy carried 26
   * migrations and spent 31.7 s of its 45 s run in this loop, so a new copy
   * paid most of its deploy time for round trips rather than for SQL.
   *
   * ⚠️ **Only for a database with nothing applied**, which is a first deploy.
   * Concatenation keeps every statement in its file's order and every file in
   * sorted order, so a rebuild's `PRAGMA foreign_keys=OFF` still runs before
   * the `DROP TABLE` it protects, inside the same import flow the class doc
   * says is the safe one. That is the argument, and it has not been measured
   * against a live database holding rows. A database with no migration
   * applied holds no application rows, so the incident this file is shaped
   * around cannot happen there, and every later deploy keeps the per-file path
   * it was measured on.
   *
   * The bookkeeping rows travel inside the same import, so the files and the
   * record of them land together or, since D1 rolls a failed import back, not
   * at all.
   *
   * `undefined` when a file does not end on a terminated statement: joined to
   * the next one it would merge two statements into one, so that set goes
   * the per-file way instead.
   */
  protected async freshBatch(
    pending: D1Migration[],
  ): Promise<string | undefined> {
    const parts: string[] = [];
    for (const migration of pending) {
      const sql = await this.fs.readTextFile(migration.sqlPath);
      if (!this.endsTerminated(sql)) {
        return undefined;
      }
      parts.push(sql.endsWith("\n") ? sql : `${sql}\n`, this.rowOf(migration));
    }
    return parts.join("");
  }

  /**
   * Whether the last statement of a file ends with `;`, trailing blank lines
   * and `--` comment lines aside. A file ending on a block comment reads as
   * unterminated, which costs it the batch and nothing else.
   */
  protected endsTerminated(sql: string): boolean {
    const lines = sql.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = (lines[i] as string).trim();
      if (line === "" || line.startsWith("--")) {
        continue;
      }
      return line.endsWith(";");
    }
    return false;
  }

  /**
   * Record the baseline migration as applied on D1, without executing it.
   *
   * Mirrors drizzle's `migrate({ init: true })` guardrails for the wrangler
   * bookkeeping path: exactly one local migration, and an empty history
   * unless `reset` is explicitly given.
   *
   * `reset` rewrites bookkeeping rows only. No table data is read or written,
   * so it cannot lose application data  -  but it does discard the record of
   * which migrations were previously applied, which is why it is opt-in.
   */
  public async baseline(
    api: D1MigrationTransport,
    dbName: string,
    root?: string,
    migrationsDir = "migrations/sqlite",
    opts: { reset?: boolean } = {},
  ): Promise<{ replaced: number }> {
    const databaseId = await api.resolveD1Id(dbName);
    await api.d1Query(databaseId, D1MigrationsService.BOOKKEEPING);

    const dir = this.fs.join(root ?? ".", migrationsDir);
    const migrations = await this.discoverD1Migrations(dir);

    if (migrations.length !== 1) {
      throw new AlephaError(
        `Expected exactly one migration in '${dir}' to baseline, found ${migrations.length}. Run 'alepha db baseline create' first.`,
      );
    }
    const baseline = (migrations[0] as D1Migration).name;

    const applied = await this.appliedNames(api, databaseId);

    if (applied.length > 0 && !opts.reset) {
      throw new AlephaError(
        `Database '${dbName}' already has ${applied.length} recorded migration(s). Pass --reset to replace that history with the baseline (bookkeeping rows only; table data is never touched).`,
      );
    }

    if (applied.length > 0) {
      this.log.warn(
        `Replacing ${applied.length} recorded migration(s) on '${dbName}' with '${baseline}'`,
      );
      this.log.warn(`Previously recorded: ${applied.join(", ")}`);
      await api.d1Query(databaseId, "DELETE FROM d1_migrations;");
    }

    await api.d1Query(
      databaseId,
      `INSERT INTO d1_migrations (name) VALUES ('${this.escape(baseline)}');`,
    );

    this.log.info(`Baseline '${baseline}' recorded as applied on '${dbName}'`);
    return { replaced: applied.length };
  }

  /**
   * A migration name is a filename, so it cannot contain a quote in practice;
   * doubling one is what keeps that a fact rather than an assumption.
   */
  protected escape(value: string): string {
    return value.replace(/'/g, "''");
  }
}

/**
 * What a migration run needs from a Cloudflare client, and nothing else.
 *
 * Named as an interface so this service can be driven by whichever client the
 * runtime has. Since #E75 that is `CloudflareProvisionClient` on a laptop and
 * inside a Worker alike; a spec's fake satisfies it structurally.
 *
 * ⚠️ The two methods are not interchangeable - see the class doc. `d1Import` is
 * for a migration file, `d1Query` for the bookkeeping.
 */
export interface D1MigrationTransport {
  resolveD1Id(name: string): Promise<string>;
  d1Query(databaseId: string, sql: string): Promise<CloudflareD1QueryResult[]>;
  d1Import(
    databaseId: string,
    sql: string,
    options?: { name?: string },
  ): Promise<void>;
}
