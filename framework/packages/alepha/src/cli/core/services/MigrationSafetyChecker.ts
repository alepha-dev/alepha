import { $inject } from "alepha";
import { CommandError } from "alepha/command";
import { FileSystemProvider } from "alepha/system";

/**
 * Migration SQL safety checks shared by `alepha db migrations check` and
 * `alepha db migrations create`:
 * - Resolves migration SQL paths across both pre-v1 flat `.sql` files and v1 `<tag>/migration.sql` folders.
 * - Detects unexcused `DROP TABLE` statements (which silently cascade-wipe child rows on Cloudflare D1).
 * - Detects unmatched custom migrations across `migrations/sqlite` and `migrations/postgres`.
 */
export class MigrationSafetyChecker {
  /**
   * The comment drizzle-kit writes at the top of a `--custom` migration.
   */
  public static readonly CUSTOM_MIGRATION_HEADER =
    "Custom SQL migration file, put your code below!";

  protected readonly fs = $inject(FileSystemProvider);

  /**
   * The opt-out marker that lets a deliberate drop through.
   *
   * It has to carry a reason, and it has to sit in the comment block
   * directly above the statement it excuses.
   */
  protected readonly allowDropTableMarker =
    /^--\s*alepha-allow-drop-table\s*:\s*\S/i;

  /**
   * Resolve a migrations-directory entry to the actual `.sql` file it
   * represents, across both drizzle-kit layouts:
   *
   * - pre-v1: the entry itself IS the SQL file (`<name>.sql`).
   * - v1: the entry is a folder holding `migration.sql`
   *   (`<tag>/migration.sql`): drizzle-kit v1 never produces a flat file.
   *
   * Returns `null` for anything that isn't a migration under either layout
   * (e.g. `meta/`, `.archive/`), so callers can skip it without guessing.
   */
  public async resolveMigrationSqlPath(
    migrationsDir: string,
    entry: string,
  ): Promise<string | null> {
    if (entry.endsWith(".sql")) {
      return this.fs.join(migrationsDir, entry);
    }

    const nestedSqlPath = this.fs.join(migrationsDir, entry, "migration.sql");
    return (await this.fs.exists(nestedSqlPath)) ? nestedSqlPath : null;
  }

  /**
   * Custom migrations (`migrations create --custom`) whose SQL exists in one
   * folder and not in the other, with no marker saying why.
   */
  public async findUnmatchedCustomMigrations(
    rootDir: string,
  ): Promise<string[]> {
    const read = async (folder: string) => {
      const dir = this.fs.join(rootDir, "migrations", folder);
      const found = new Map<string, { entry: string; sql: string }>();
      for (const entry of await this.fs.ls(dir).catch(() => [])) {
        const sqlPath = await this.resolveMigrationSqlPath(dir, entry);
        if (!sqlPath) continue;
        const sql = await this.fs.readTextFile(sqlPath);
        if (!sql.includes(MigrationSafetyChecker.CUSTOM_MIGRATION_HEADER)) {
          continue;
        }
        const name = entry.replace(/\.sql$/, "").replace(/^\d+_/, "");
        found.set(name, { entry, sql });
      }
      return found;
    };
    const isEmpty = (sql: string | undefined) =>
      sql === undefined ||
      sql
        .split("\n")
        .map((line) => line.replace(/--> statement-breakpoint/g, "").trim())
        .filter((line) => line !== "" && !line.startsWith("--")).length === 0;
    const marked = (...sqls: Array<string | undefined>) =>
      sqls.some(
        (sql) =>
          sql !== undefined &&
          /--\s*alepha-(sqlite|postgres)-only:\s*\S/.test(sql),
      );

    const sqlite = await read("sqlite");
    const postgres = await read("postgres");
    const offenders: string[] = [];
    for (const name of new Set([...sqlite.keys(), ...postgres.keys()])) {
      const a = sqlite.get(name);
      const b = postgres.get(name);
      if (isEmpty(a?.sql) === isEmpty(b?.sql)) continue;
      if (marked(a?.sql, b?.sql)) continue;
      const written = isEmpty(a?.sql)
        ? `postgres/${b!.entry}`
        : `sqlite/${a!.entry}`;
      const empty = isEmpty(a?.sql)
        ? a
          ? `sqlite/${a.entry} is empty`
          : "sqlite/ has no twin"
        : b
          ? `postgres/${b.entry} is empty`
          : "postgres/ has no twin";
      offenders.push(`${written}: ${empty}`);
    }
    return offenders;
  }

  /**
   * Refuse a freshly generated migration that drops a table.
   *
   * The generated file is left on disk on purpose: the point is to force a
   * human to read it.
   */
  public async assertNoDestructiveMigrations(
    migrationsDir: string,
    files: string[],
  ): Promise<void> {
    const offenders = await this.findDestructiveMigrations(
      migrationsDir,
      files,
    );

    if (offenders.length === 0) {
      return;
    }

    throw new CommandError(
      [
        `Refusing to generate a destructive migration: DROP TABLE found in ${offenders.length} statement(s).`,
        "",
        ...offenders,
        "",
        "On Cloudflare D1, dropping a table that CASCADE children reference wipes those child rows silently.",
        "Review the generated file above. If the drop is NOT intentional, delete the file and adjust your schema",
        "(e.g. keep the column, or drop it in a hand-written migration).",
        "",
        "If it IS intentional, say so in the file, on the line above the statement:",
        "",
        "  -- alepha-allow-drop-table: <why this drop is safe here>",
        "",
        "Keeping the file without a marker no longer works: `alepha db migrations check` re-reads every",
        "migration on every run, so the reason has to be written down where the next reader finds it.",
      ].join("\n"),
    );
  }

  /**
   * Extract the `DROP TABLE` statements a migration is NOT allowed to make:
   * skipping any that sit inside a `--` line comment, and any excused by an
   * {@link allowDropTableMarker} in the comment block directly above.
   */
  public findDropTableStatements(sql: string): string[] {
    const statements: string[] = [];
    let comments: string[] = [];

    for (const rawLine of sql.split(/\r?\n/)) {
      const line = rawLine.trim();

      if (line.startsWith("--")) {
        comments.push(line);
        continue;
      }
      if (line === "") {
        comments = [];
        continue;
      }

      // Drop the trailing comment so `DROP TABLE x; -- ...` still matches on
      // the statement itself and a commented-out tail can't add a false hit.
      const code = line.split("--")[0];

      if (
        /\bDROP\s+TABLE\b/i.test(code) &&
        !comments.some((comment) => this.allowDropTableMarker.test(comment))
      ) {
        statements.push(code.trim());
      }

      // A statement ends the block, so one marker excuses one statement.
      comments = [];
    }

    return statements;
  }

  /**
   * Every unexcused `DROP TABLE` across the given migration entries, as
   * ready-to-print `<entry>: <statement>` lines.
   */
  public async findDestructiveMigrations(
    migrationsDir: string,
    entries: string[],
  ): Promise<string[]> {
    const offenders: string[] = [];

    for (const entry of entries) {
      const sqlPath = await this.resolveMigrationSqlPath(migrationsDir, entry);
      if (!sqlPath) continue;

      const content = await this.fs.readTextFile(sqlPath);
      const drops = this.findDropTableStatements(content);

      for (const drop of drops) {
        offenders.push(`  ${entry}: ${drop}`);
      }
    }

    return offenders;
  }
}
