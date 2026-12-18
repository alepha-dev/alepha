import { join as nodeJoin } from "node:path";

import { Alepha } from "alepha";
import { describe, it } from "vitest";

import type { CloudflareD1QueryResult } from "../schemas/cloudflare.ts";
import { D1MigrationsService } from "../services/D1MigrationsService.ts";

/**
 * D1 migrations must NOT go through `wrangler d1 migrations apply`.
 *
 * That command runs each migration inside a transaction  -  its own help
 * says "this migration will be rolled back" on error  -  and SQLite
 * **ignores `PRAGMA foreign_keys` inside a transaction**. drizzle-kit
 * opens every generated table-rebuild with `PRAGMA foreign_keys=OFF`
 * precisely so the `DROP TABLE` does not cascade, so under
 * `migrations apply` that pragma is void, constraints stay live, and the
 * implicit `DELETE FROM` behind `DROP TABLE` takes every child row with
 * it. The migration then reports success.
 *
 * Measured against a real D1, same migrations and same database:
 *   wrangler d1 migrations apply  ->  0 of 5 child rows survive
 *   wrangler d1 execute --file    ->  5 of 5 survive
 *
 * It destroyed 2434 rows across five tables in a production deploy before
 * being caught, so this suite asserts the shape of what is sent directly
 * rather than trusting a comment.
 *
 * ⚠️ **The transport is D1's HTTP API now (#1514), and WHICH endpoint is the
 * whole safety property.** Measured 2026-09-07 against a real D1, same
 * rebuild, same five-row CASCADE child:
 *
 * | endpoint | child rows after |
 * | --- | --- |
 * | `POST .../query` | **0 of 5** |
 * | the `.../import` flow | **5 of 5** |
 *
 * `/query` voids `PRAGMA foreign_keys=OFF` exactly as `migrations apply` does.
 * So the assertion is no longer "no transaction was added" - nothing visible in
 * the request said which of the two was safe - it is **a migration file goes
 * through `d1Import` and never through `d1Query`**, with the bookkeeping
 * statements the other way round, which is what wrangler's own `--file` and
 * `--command` do.
 */
const ROOT = "dist/migrations";

/**
 * Models just enough of a real filesystem for migration discovery:
 * `ls(dir)` returns the immediate child names under `dir` (files and
 * directories alike, same as a raw `readdir`), and `exists(path)` is true
 * for both a known file and any directory that has something nested under
 * it. This is what makes the v1 folder-per-migration layout
 * (`<tag>/migration.sql`) distinguishable from a directory that merely
 * *looks* like it might hold one  -  the bug this whole suite guards against
 * was exactly that distinction being made carelessly.
 */
class FakeFs {
  protected readonly paths: Set<string>;

  constructor(paths: Set<string>) {
    this.paths = paths;
  }

  join(...parts: string[]) {
    // Match `NodeFileSystemProvider.join`'s real behavior (`path.join`),
    // which normalizes away a leading `.` segment  -  `join(".", "dist/x")`
    // is `"dist/x"`, not `"./dist/x"`. A naive `parts.join("/")` here would
    // silently desync this fixture's path keys from what the method under
    // test actually looks up.
    return nodeJoin(...parts);
  }

  async exists(path: string) {
    if (this.paths.has(path)) return true;
    return [...this.paths].some((p) => p.startsWith(`${path}/`));
  }

  async ls(dir: string, options?: { hidden?: boolean }) {
    const prefix = `${dir}/`;
    const names = new Set<string>();
    for (const p of this.paths) {
      if (p.startsWith(prefix)) {
        names.add(p.slice(prefix.length).split("/")[0] as string);
      }
    }
    // Match `NodeFileSystemProvider.ls`'s real behavior: dotfiles are
    // hidden unless explicitly requested. A directory holding only
    // `.archive/` must be indistinguishable from a real empty directory
    // ONLY when the caller does not pass `{ hidden: true }`.
    const visible = options?.hidden
      ? [...names]
      : [...names].filter((name) => !name.startsWith("."));
    return visible;
  }

  /**
   * A migration's contents, shaped like a real drizzle table rebuild: the
   * pragma, a statement breakpoint and the `DROP TABLE` the pragma exists to
   * protect. The `-- FILE` marker is what lets an assertion say WHICH file was
   * posted, the way `--file=` used to name it on the command line.
   */
  async readTextFile(path: string) {
    return [
      `-- FILE ${path}`,
      "PRAGMA foreign_keys=OFF;",
      "--> statement-breakpoint",
      "CREATE TABLE `__new_parent` (`id` integer PRIMARY KEY);",
      "--> statement-breakpoint",
      "DROP TABLE `parent`;",
    ].join("\n");
  }
}

/**
 * Every `sql` posted to the D1 query API, in order.
 *
 * The old fixture captured shell command lines; this captures request bodies,
 * which is both closer to what actually reaches Cloudflare and enough to see
 * a wrapper somebody added around a migration.
 */
class FakeD1Transport {
  /**
   * Everything sent through the QUERY endpoint - the bookkeeping.
   */
  public readonly sql: string[] = [];

  /**
   * Everything sent through the IMPORT flow - the migration files.
   *
   * Two lists rather than one with a tag, because the whole property under
   * test is which of the two a given statement went through.
   */
  public readonly imported: string[] = [];

  /**
   * The migration names passed alongside each `d1Import` call (#Q5642).
   */
  public readonly importNames: Array<string | undefined> = [];

  /**
   * The imports D1 holds as `complete`, by content (its md5, in D1): one
   * sent again is answered done and not run, as D1 does (#Q4805).
   */
  public readonly stored = new Set<string>();

  protected readonly appliedNames: string[];

  constructor(appliedNames: string[] = []) {
    this.appliedNames = appliedNames;
  }

  async resolveD1Id(name: string) {
    return `uuid-of-${name}`;
  }

  async d1Import(
    _databaseId: string,
    sql: string,
    options?: { name?: string },
  ) {
    this.imported.push(sql);
    this.importNames.push(options?.name);
    if (this.stored.has(sql)) return;
    this.stored.add(sql);
    this.record(sql);
  }

  async d1Query(_databaseId: string, sql: string) {
    this.sql.push(sql);
    if (sql.includes("SELECT name FROM d1_migrations")) {
      return [
        { results: this.appliedNames.map((name) => ({ name })) },
      ] as CloudflareD1QueryResult[];
    }
    this.record(sql);
    return [] as CloudflareD1QueryResult[];
  }

  /**
   * The rows a statement writes, the way the database would keep them.
   */
  protected record(sql: string) {
    for (const match of sql.matchAll(
      /INSERT INTO d1_migrations \(name\) VALUES \('([^']+)'\)/g,
    )) {
      this.appliedNames.push(match[1] as string);
    }
  }
}

/**
 * The migration files that were applied, named by path.
 */
const appliedFiles = (sql: string[]): string[] =>
  sql.flatMap((it) =>
    [...it.matchAll(/^-- FILE (.+)$/gm)].map((match) => match[1] as string),
  );

describe("d1MigrationsApply", () => {
  const capture = (relativePaths: string[], appliedNames: string[] = []) => {
    const paths = new Set(relativePaths.map((p) => `${ROOT}/${p}`));
    const alepha = Alepha.create();
    const service = alepha.inject(D1MigrationsService);
    const api = new FakeD1Transport(appliedNames);
    // Swap the collaborators the method actually uses.
    Object.assign(service as unknown as Record<string, unknown>, {
      api,
      fs: new FakeFs(paths),
    });

    const call = () => service.apply(api, "mydb", ".", ROOT);

    return { sql: api.imported, bookkeeping: api.sql, call, api };
  };

  it("reads the bookkeeping in ONE query when nothing is pending (#Q3386)", async ({
    expect,
  }) => {
    const { sql, bookkeeping, call } = capture(
      ["0001_init/migration.sql"],
      ["0001_init"],
    );

    await call();

    // The create-if-missing and the select travel together: one round trip
    // on a deploy that changed no migration, read from the database itself.
    expect(bookkeeping).toHaveLength(1);
    expect(bookkeeping[0]).toMatch(
      /CREATE TABLE IF NOT EXISTS d1_migrations.*SELECT name FROM d1_migrations;$/s,
    );
    expect(sql).toEqual([]);
  });

  it("sends a migration file through the import flow, never the query one", async ({
    expect,
  }) => {
    // ⚠️ The measured property, and the only one that separates a working
    // deploy from the 2434-row incident. Nothing in the request itself says
    // which endpoint is safe; the endpoint IS the answer.
    const { sql, bookkeeping, call } = capture([
      "0001_init.sql",
      "0002_rebuild.sql",
    ]);
    await call();

    expect(appliedFiles(sql)).toEqual([
      "dist/migrations/0001_init.sql",
      "dist/migrations/0002_rebuild.sql",
    ]);
    expect(appliedFiles(bookkeeping)).toEqual([]);
  });

  it("keeps the bookkeeping on the query endpoint", async ({ expect }) => {
    // Which is what wrangler's own `--command` uses. They are single
    // statements with no pragma to void, and routing them through an import
    // would upload a file per row written.
    const { bookkeeping, call } = capture(["0001_init.sql"]);
    await call();

    expect(
      bookkeeping.some((it) =>
        it.includes("CREATE TABLE IF NOT EXISTS d1_migrations"),
      ),
    ).toBe(true);
    expect(
      bookkeeping.some((it) => it.includes("SELECT name FROM d1_migrations")),
    ).toBe(true);
  });

  it("sends each pending file whole, verbatim", async ({ expect }) => {
    const { sql, call } = capture(["0001_init.sql", "0002_rebuild.sql"]);
    await call();

    // ⚠️ One import for the whole file. Splitting on
    // `--> statement-breakpoint` would put the pragma and the `DROP TABLE` it
    // protects in separate executions, which is the same data loss by another
    // route.
    const rebuild = sql.find((it) => it.includes("0002_rebuild.sql")) as string;
    expect(rebuild).toContain("PRAGMA foreign_keys=OFF;");
    expect(rebuild).toContain("DROP TABLE `parent`;");
  });

  it("records each applied migration in wrangler's own table, inside its own import", async ({
    expect,
  }) => {
    const { sql, bookkeeping, call } = capture(["0001_init.sql"]);
    await call();

    expect(
      bookkeeping.some((it) =>
        it.includes("CREATE TABLE IF NOT EXISTS d1_migrations"),
      ),
    ).toBe(true);
    // The row travels with the file (#Q4805): applied and recorded are one
    // fact, and it lands after the file's last statement.
    expect(sql).toHaveLength(1);
    expect(sql[0]).toMatch(
      /DROP TABLE `parent`;\nINSERT INTO d1_migrations \(name\) VALUES \('0001_init\.sql'\);\n$/,
    );
    expect(
      bookkeeping.some((it) => it.includes("INSERT INTO d1_migrations")),
    ).toBe(false);
  });

  /**
   * D1 answers a file it already holds as `complete` (#Q4805). Two cases took
   * that for applied while the database did not hold it.
   */
  describe("an import D1 already holds", () => {
    it("runs two files of identical content, each its own import", async ({
      expect,
    }) => {
      class SameFs extends FakeFs {
        override async readTextFile() {
          return "CREATE TABLE `t` (`id` integer);\n";
        }
      }
      const alepha = Alepha.create();
      const service = alepha.inject(D1MigrationsService);
      const api = new FakeD1Transport(["0000_base.sql"]);
      Object.assign(service as unknown as Record<string, unknown>, {
        fs: new SameFs(
          new Set([
            `${ROOT}/0000_base.sql`,
            `${ROOT}/0001_a.sql`,
            `${ROOT}/0002_b.sql`,
          ]),
        ),
      });

      expect(await service.apply(api, "mydb", ".", ROOT)).toBe(2);
      expect(api.imported).toHaveLength(2);
      expect(api.imported[0]).not.toBe(api.imported[1]);
    });

    it("runs a migration again after a restore to before it, rather than record it unapplied", async ({
      expect,
    }) => {
      const { api, call } = capture(
        ["0001_init.sql", "0002_rebuild.sql"],
        ["0001_init.sql"],
      );
      // 0002 was imported once, then the database was restored to before
      // it: D1 still holds its import as complete.
      const first = new FakeD1Transport(["0001_init.sql"]);
      const service = Alepha.create().inject(D1MigrationsService);
      Object.assign(service as unknown as Record<string, unknown>, {
        fs: new FakeFs(
          new Set([`${ROOT}/0001_init.sql`, `${ROOT}/0002_rebuild.sql`]),
        ),
      });
      await service.apply(first, "mydb", ".", ROOT);
      for (const held of first.stored) api.stored.add(held);

      await call();

      // The stored answer applied nothing; the salted one ran the file.
      expect(api.imported).toHaveLength(2);
      expect(api.imported[1]).toMatch(/-- alepha-import rerun [0-9a-f-]+\n$/);
      expect(appliedFiles(api.imported)).toEqual([
        "dist/migrations/0002_rebuild.sql",
        "dist/migrations/0002_rebuild.sql",
      ]);
    });

    it("refuses to report applied what the database still does not record", async ({
      expect,
    }) => {
      class SilentD1 extends FakeD1Transport {
        override async d1Import(_databaseId: string, sql: string) {
          this.imported.push(sql);
        }
      }
      const service = Alepha.create().inject(D1MigrationsService);
      Object.assign(service as unknown as Record<string, unknown>, {
        fs: new FakeFs(new Set([`${ROOT}/0001_init.sql`])),
      });

      await expect(
        service.apply(new SilentD1(), "mydb", ".", ROOT),
      ).rejects.toThrow(/does not record 0001_init\.sql/);
    });

    it("checks the rows of a first deploy's single import the same way", async ({
      expect,
    }) => {
      const { api, call } = capture(["0001_init.sql", "0002_rebuild.sql"]);
      const fresh = new FakeD1Transport();
      const service = Alepha.create().inject(D1MigrationsService);
      Object.assign(service as unknown as Record<string, unknown>, {
        fs: new FakeFs(
          new Set([`${ROOT}/0001_init.sql`, `${ROOT}/0002_rebuild.sql`]),
        ),
      });
      await service.apply(fresh, "mydb", ".", ROOT);
      // Restored to empty: the batch's import is still held complete.
      for (const held of fresh.stored) api.stored.add(held);

      expect(await call()).toBe(2);
      expect(api.imported).toHaveLength(2);
      expect(api.imported[1]).toContain("-- alepha-import rerun");
    });
  });

  it("applies migrations in sorted order regardless of directory order", async ({
    expect,
  }) => {
    const { sql, call } = capture(["0002_second.sql", "0001_first.sql"]);
    await call();

    const applied = appliedFiles(sql);
    expect(applied).toHaveLength(2);
    expect(applied[0]).toContain("0001_first.sql");
    expect(applied[1]).toContain("0002_second.sql");
  });

  /**
   * A first deploy of a fresh copy carried 26 migrations and spent 31.7 s of a
   * 45 s run importing them one by one, about five round trips each.
   */
  describe("an empty database", () => {
    it("takes every pending migration in one import, each followed by its row", async ({
      expect,
    }) => {
      const { sql, bookkeeping, call } = capture([
        "0002_rebuild.sql",
        "0001_init.sql",
      ]);
      await call();

      expect(sql).toHaveLength(1);
      const batch = sql[0] as string;
      expect(appliedFiles(sql)).toEqual([
        "dist/migrations/0001_init.sql",
        "dist/migrations/0002_rebuild.sql",
      ]);
      // Each file keeps its pragma before the DROP it protects, and its row
      // lands right after it, in the same import.
      const order = [
        batch.indexOf("-- FILE dist/migrations/0001_init.sql"),
        batch.indexOf("VALUES ('0001_init.sql')"),
        batch.indexOf("-- FILE dist/migrations/0002_rebuild.sql"),
        batch.lastIndexOf("PRAGMA foreign_keys=OFF;"),
        batch.lastIndexOf("DROP TABLE `parent`;"),
        batch.indexOf("VALUES ('0002_rebuild.sql')"),
      ];
      expect(order.every((at) => at >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      // No row is written a second time through the query endpoint.
      expect(
        bookkeeping.some((it) => it.includes("INSERT INTO d1_migrations")),
      ).toBe(false);
    });

    it("keeps one import per file once anything is applied", async ({
      expect,
    }) => {
      const { sql, call } = capture(
        ["0001_init.sql", "0002_second.sql", "0003_third.sql"],
        ["0001_init.sql"],
      );
      await call();

      expect(sql).toHaveLength(2);
      expect(appliedFiles(sql)).toEqual([
        "dist/migrations/0002_second.sql",
        "dist/migrations/0003_third.sql",
      ]);
    });

    it("goes file by file when a file does not end on a terminated statement", async ({
      expect,
    }) => {
      // Joined as it is, the unterminated last statement would swallow the
      // first statement of the next file.
      class UnterminatedFs extends FakeFs {
        override async readTextFile(path: string) {
          return `-- FILE ${path}\nCREATE TABLE \`t\` (\`id\` integer)\n-- trailing note\n`;
        }
      }
      const alepha = Alepha.create();
      const service = alepha.inject(D1MigrationsService);
      const api = new FakeD1Transport();
      Object.assign(service as unknown as Record<string, unknown>, {
        fs: new UnterminatedFs(
          new Set([`${ROOT}/0001_a.sql`, `${ROOT}/0002_b.sql`]),
        ),
      });

      await service.apply(api, "mydb", ".", ROOT);

      expect(api.imported).toHaveLength(2);
      expect(
        api.sql.filter((it) => it.includes("INSERT INTO d1_migrations")),
      ).toHaveLength(2);
    });
  });

  /**
   * A stray non-migration file used to be silently ignored. Now that the
   * anti-silence guard fires on ANY unrecognized entry (see below), a
   * directory that genuinely holds one has to fail loudly instead  -  the
   * same reasoning that makes a corrupt migration folder unsafe to ignore
   * applies equally to a README nobody meant to leave there.
   */
  it("refuses when the directory holds a non-migration file", async ({
    expect,
  }) => {
    const { call } = capture(["0001_first.sql", "README.md"]);

    await expect(call()).rejects.toThrow(/not recognizable as migrations/);
  });

  /**
   * drizzle-kit v1 never produces the flat `<name>.sql` layout above  -  it
   * writes one folder per migration (`<tag>/migration.sql`), and
   * `drizzle-orm@1`'s own runtime migrator refuses to even read the old
   * layout. Discovery must recognise this shape too, or (as happened before
   * this fix) every entry in the directory gets filtered out, "0 pending
   * migrations" is reported, and a deploy silently applies nothing.
   */
  describe("drizzle-kit v1 folder-per-migration layout", () => {
    it("applies a v1 migration, recording the folder name (not 'migration.sql')", async ({
      expect,
    }) => {
      const { sql, bookkeeping, call } = capture([
        "20260729013337_baseline/migration.sql",
        "20260729013337_baseline/snapshot.json",
      ]);
      await call();

      expect(appliedFiles(sql)).toEqual([
        "dist/migrations/20260729013337_baseline/migration.sql",
      ]);

      // The row travels in the file's import (#Q4805).
      expect(sql[0]).toContain(
        "INSERT INTO d1_migrations (name) VALUES ('20260729013337_baseline')",
      );
      // The bookkeeping name must be the folder, never the literal
      // filename  -  `baseline` must record the exact same string for the two
      // methods to ever agree on "already applied".
      expect(
        [...sql, ...bookkeeping].some((it) => it.includes("'migration.sql'")),
      ).toBe(false);
    });

    it("applies pre-v1 and v1 migrations together, in chronological order", async ({
      expect,
    }) => {
      const { sql, call } = capture([
        "0000_old.sql",
        "20260729013337_baseline/migration.sql",
      ]);
      await call();

      const applied = appliedFiles(sql);
      expect(applied).toHaveLength(2);
      expect(applied[0]).toContain("0000_old.sql");
      expect(applied[1]).toContain("20260729013337_baseline/migration.sql");
    });

    it("does not re-run a v1 migration already recorded under its folder name", async ({
      expect,
    }) => {
      const { sql, call } = capture(
        ["20260729013337_baseline/migration.sql"],
        ["20260729013337_baseline"],
      );
      await call();

      expect(appliedFiles(sql)).toEqual([]);
      expect(sql.some((it) => it.includes("INSERT INTO d1_migrations"))).toBe(
        false,
      );
    });

    it("ignores a bare 'meta/' directory (pre-v1 journal/snapshots, no SQL)", async ({
      expect,
    }) => {
      // `meta/_journal.json` existing but nothing else in the directory  -
      // legitimately nothing to apply, not an error.
      const { sql, call } = capture(["meta/_journal.json"]);
      await call();

      expect(appliedFiles(sql)).toEqual([]);
    });

    it("refuses to silently apply nothing when the directory holds unrecognisable entries", async ({
      expect,
    }) => {
      // A folder that looks like a v1 migration but has no migration.sql
      // inside it (corrupt/partial), and nothing else recognisable.
      const { call } = capture(["20260729013337_baseline/snapshot.json"]);

      await expect(call()).rejects.toThrow(/not recognizable as migrations/);
    });

    /**
     * The guard above only fired when discovery found ZERO recognisable
     * migrations. One valid migration alongside one corrupt folder (an
     * aborted `generate`, a bad merge, a partial checkout) left
     * `migrations.length === 1`, so the guard stayed quiet and the corrupt
     * folder was silently dropped from the production deploy while the run
     * reported success  -  the exact bug class this whole file guards
     * against, one abstraction layer up.
     */
    it("refuses to silently drop a corrupt migration alongside a valid one", async ({
      expect,
    }) => {
      const { call } = capture([
        "20260729013337_baseline/migration.sql",
        "20260801000000_addcol/snapshot.json",
      ]);

      await expect(call()).rejects.toThrow(/not recognizable as migrations/);
    });

    /**
     * `.archive/` is baselining's own output (`archiveMigrations` in
     * `db.ts`) and never a sign anything is wrong  -  a directory holding
     * only `.archive/` (plus the empty `meta/` that `archiveMigrations`
     * leaves in place) legitimately has zero pending migrations, the same
     * as a bare `meta/` above. `ls` must be able to SEE `.archive` to make
     * that determination deliberately rather than by the accident of it
     * being invisible either way.
     */
    it("ignores a directory holding only .archive/ (legitimately nothing pending)", async ({
      expect,
    }) => {
      const { sql, call } = capture([".archive/0000_old.sql"]);
      await call();

      expect(appliedFiles(sql)).toEqual([]);
    });

    it("ignores .archive/ when real migrations are present", async ({
      expect,
    }) => {
      const { sql, call } = capture([
        ".archive/0000_old.sql",
        "20260729013337_baseline/migration.sql",
      ]);
      await call();

      expect(appliedFiles(sql)).toEqual([
        "dist/migrations/20260729013337_baseline/migration.sql",
      ]);
    });

    /**
     * Before `ls` was called with `{ hidden: true }`, ANY dotfile  -  not
     * just `.archive`  -  was invisible to discovery, not only the ones this
     * method explicitly recognises. A stray hidden entry that is neither
     * `.archive` nor `meta` (a leftover `.env.local`, an editor swap dir,
     * anything unexpected) used to be silently invisible right alongside a
     * real migration, rather than failing the same anti-silence guard a
     * visible unrecognisable entry already triggers.
     */
    it("refuses on a stray hidden entry that isn't .archive or meta", async ({
      expect,
    }) => {
      const { call } = capture([
        "20260729013337_baseline/migration.sql",
        ".mystery/leftover",
      ]);

      await expect(call()).rejects.toThrow(/not recognizable as migrations/);
    });
  });

  it("passes the migration name(s) into d1Import for both single migrations and fresh batches (#Q5642)", async ({
    expect,
  }) => {
    const batch = capture(["0001_init.sql", "0002_rebuild.sql"]);
    await batch.call();
    expect(batch.api.importNames).toEqual(["0001_init.sql, 0002_rebuild.sql"]);

    const single = capture(
      ["0001_init.sql", "0002_rebuild.sql"],
      ["0001_init.sql"],
    );
    await single.call();
    expect(single.api.importNames).toEqual(["0002_rebuild.sql"]);
  });
});

/**
 * The baseline file is pure CREATE TABLE. Recording it must insert a
 * bookkeeping row and run no migration SQL  -  otherwise the first deploy
 * after a baseline would try to recreate every table on a live database.
 */
describe("d1MigrationsBaseline", () => {
  const capture = (relativePaths: string[], appliedNames: string[]) => {
    const paths = new Set(relativePaths.map((p) => `${ROOT}/${p}`));
    const alepha = Alepha.create();
    const service = alepha.inject(D1MigrationsService);
    const api = new FakeD1Transport(appliedNames);
    Object.assign(service as unknown as Record<string, unknown>, {
      api,
      fs: new FakeFs(paths),
    });

    const call = (opts?: { reset?: boolean }) =>
      service.baseline(api, "mydb", ".", ROOT, opts);

    return { sql: api.sql, call };
  };

  it("inserts the baseline row and executes no migration file", async ({
    expect,
  }) => {
    const { sql, call } = capture(["0000_baseline.sql"], []);
    await call();

    expect(
      sql.some((it) =>
        it.includes(
          "INSERT INTO d1_migrations (name) VALUES ('0000_baseline.sql')",
        ),
      ),
    ).toBe(true);
    expect(appliedFiles(sql)).toEqual([]);
  });

  it("refuses to replace an existing history without reset", async ({
    expect,
  }) => {
    const { call } = capture(["0000_baseline.sql"], ["0001_old.sql"]);

    await expect(call()).rejects.toThrow(/--reset/);
  });

  it("replaces an existing history when reset is given", async ({ expect }) => {
    const { sql, call } = capture(
      ["0000_baseline.sql"],
      ["0001_old.sql", "0002_old.sql"],
    );

    const result = await call({ reset: true });

    expect(result.replaced).toBe(2);
    expect(sql.some((it) => it.includes("DELETE FROM d1_migrations"))).toBe(
      true,
    );
    expect(appliedFiles(sql)).toEqual([]);
  });

  it("refuses when more than one local migration exists", async ({
    expect,
  }) => {
    const { call } = capture(["0000_baseline.sql", "0001_extra.sql"], []);

    await expect(call()).rejects.toThrow(/exactly one/);
  });

  /**
   * This is the exact command the (corrected) production runbook now runs
   * against Lore: one v1 baseline folder, nothing previously recorded.
   */
  describe("drizzle-kit v1 folder-per-migration layout", () => {
    it("baselines a v1 migration, recording the folder name", async ({
      expect,
    }) => {
      const { sql, call } = capture(
        [
          "20260729013337_baseline/migration.sql",
          "20260729013337_baseline/snapshot.json",
        ],
        [],
      );
      await call();

      expect(
        sql.some((it) =>
          it.includes(
            "INSERT INTO d1_migrations (name) VALUES ('20260729013337_baseline')",
          ),
        ),
      ).toBe(true);
      expect(appliedFiles(sql)).toEqual([]);
    });

    it("agrees with apply on the recorded name for the same layout", async ({
      expect,
    }) => {
      // Baseline it first, and read back the exact string it recorded.
      const baselineRun = capture(
        ["20260729013337_baseline/migration.sql"],
        [],
      );
      await baselineRun.call();
      const insert = baselineRun.sql.find((it) =>
        it.includes("INSERT INTO d1_migrations"),
      ) as string;
      const recordedName = /VALUES \('([^']+)'\)/.exec(insert)?.[1];

      // Then confirm a fresh `apply` run, seeded with that exact recorded
      // name as "already applied", treats it as nothing pending. If the two
      // methods ever disagreed on the name, this would re-run the baseline
      // SQL against a live, already-baselined database.
      const alepha = Alepha.create();
      const service = alepha.inject(D1MigrationsService);
      const api = new FakeD1Transport([recordedName as string]);
      Object.assign(service as unknown as Record<string, unknown>, {
        api,
        fs: new FakeFs(
          new Set([`${ROOT}/20260729013337_baseline/migration.sql`]),
        ),
      });
      await service.apply(api, "mydb", ".", ROOT);

      expect(recordedName).toBe("20260729013337_baseline");
      expect(appliedFiles(api.sql)).toEqual([]);
    });

    it("refuses to baseline a directory with no recognisable migrations", async ({
      expect,
    }) => {
      const { call } = capture(["README.md"], []);

      await expect(call()).rejects.toThrow(/not recognizable as migrations/);
    });
  });
});
