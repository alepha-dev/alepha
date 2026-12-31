import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, z } from "alepha";

import {
  $entity,
  $repository,
  AlephaOrm,
  DatabaseProvider,
  db,
  DbForeignKeyError,
  DbTooManyParametersError,
  sql,
} from "../index.ts";
import {
  BunSqliteProvider,
  bunSqliteOptions,
} from "../providers/drivers/BunSqliteProvider.ts";

// -------------------------------------------------------------------------------------------------------------------

const users = $entity({
  name: "users",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    name: z.text(),
  }),
});

const posts = $entity({
  name: "posts",
  schema: z.object({
    id: db.primaryKey(z.bigint()),
    title: z.text(),
    body: z.text().optional(),
  }),
});

const owners = $entity({
  name: "fk_owners",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    name: z.text(),
  }),
});

const pets = $entity({
  name: "fk_pets",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    ownerId: db.ref(z.integer(), () => owners.cols.id, { onDelete: "cascade" }),
    walkerId: db.ref(z.integer().optional(), () => owners.cols.id, {
      onDelete: "set null",
    }),
  }),
});

class TestApp {
  userRepo = $repository(users);
  postRepo = $repository(posts);
}

class ForeignKeyApp {
  owners = $repository(owners);
  pets = $repository(pets);
}

// -------------------------------------------------------------------------------------------------------------------

describe("BunSqliteProvider", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
  });

  const setup = () => {
    alepha = Alepha.create().with({
      provide: DatabaseProvider,
      use: BunSqliteProvider,
    });

    alepha.store.mut(bunSqliteOptions, (old) => ({
      ...old,
      path: ":memory:",
    }));

    return alepha.inject(TestApp);
  };

  it("refuses a statement past DATABASE_MAX_PARAMETERS, and splits createMany under it", async () => {
    alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", DATABASE_MAX_PARAMETERS: 20 },
    }).with({ provide: DatabaseProvider, use: BunSqliteProvider });
    const app = alepha.inject(TestApp);
    await alepha.start();
    const database = alepha.inject(DatabaseProvider);
    const select = (length: number) =>
      database.execute(
        sql`SELECT 1 AS n WHERE 1 IN (${sql.join(
          Array.from({ length }, (_, index) => sql`${index}`),
          sql`, `,
        )})`,
      );

    expect(await select(20)).toEqual([{ n: 1 }]);
    expect(await select(21).catch((error) => error)).toBeInstanceOf(
      DbTooManyParametersError,
    );

    expect(database.maxBoundParameters).toBe(20);
    const created = await app.userRepo.createMany(
      Array.from({ length: 23 }, (_, index) => ({ name: `${index}` })),
    );
    expect(created).toHaveLength(23);
  });

  it("runs an atomic batch all or nothing", async () => {
    setup();
    await alepha.start();
    const database = alepha.inject(DatabaseProvider);
    await database.execute(
      sql`CREATE TABLE atomic_bun (id INTEGER PRIMARY KEY, n INTEGER NOT NULL UNIQUE)`,
    );
    const rows = await database.atomicBatch([
      sql`INSERT INTO atomic_bun (id, n) VALUES (1, 1) RETURNING n`,
      sql`INSERT INTO atomic_bun (id, n) VALUES (2, 2) RETURNING n`,
    ]);
    expect(rows.map((it) => Number(it[0].n))).toEqual([1, 2]);
    const failed = await database
      .atomicBatch([
        sql`INSERT INTO atomic_bun (id, n) VALUES (3, 3)`,
        sql`INSERT INTO atomic_bun (id, n) VALUES (4, 1)`,
      ])
      .then(
        () => false,
        () => true,
      );
    expect(failed).toBe(true);
    const [{ n }] = await database.execute(
      sql`SELECT COUNT(*) AS n FROM atomic_bun`,
    );
    expect(Number(n)).toBe(2);
  });

  it("throws the error that made SQLite roll back by itself", async () => {
    setup();
    await alepha.start();
    const database = alepha.inject(DatabaseProvider);
    await database.execute(sql`CREATE TABLE self_rollback (n INTEGER UNIQUE)`);

    const error = await database
      .transactional(async () => {
        await database.execute(sql`INSERT INTO self_rollback VALUES (1)`);
        await database.execute(
          sql`INSERT OR ROLLBACK INTO self_rollback VALUES (1)`,
        );
      })
      .then(
        () => undefined,
        (cause: Error) => cause,
      );

    const messages = `${error?.message} ${(error?.cause as Error)?.message}`;
    expect(messages).toContain("UNIQUE constraint failed");
    expect(messages).not.toContain("cannot rollback");
    // The connection takes the next transaction.
    await database.transactional(() =>
      database.execute(sql`INSERT INTO self_rollback VALUES (2)`),
    );
    const rows = await database.execute(sql`SELECT n FROM self_rollback`);
    expect(rows.map((it) => Number(it.n))).toEqual([2]);
  });

  it("lets a subclass see every statement from initDrizzle (#Q6742)", async () => {
    const seen: string[] = [];
    class Watched extends BunSqliteProvider {
      protected override initDrizzle(): void {
        const database = this.sqlite!;
        const query = database.query.bind(database);
        database.query = ((text: string) => {
          seen.push(text);
          return query(text);
        }) as typeof database.query;
        super.initDrizzle();
      }
    }
    alepha = Alepha.create().with({ provide: DatabaseProvider, use: Watched });
    alepha.store.mut(bunSqliteOptions, (old) => ({ ...old, path: ":memory:" }));
    const app = alepha.inject(TestApp);
    await alepha.start();
    const verbs = async (work: () => Promise<unknown>) => {
      seen.length = 0;
      await work();
      return seen.map((it) => it.trim().split(" ")[0]!.toLowerCase());
    };

    expect(await verbs(() => app.userRepo.create({ name: "a" }))).toEqual([
      "insert",
    ]);
    expect(await verbs(() => app.userRepo.findMany())).toEqual(["select"]);
    expect(
      await verbs(() =>
        app.userRepo.updateMany({ name: { eq: "a" } }, { name: "b" }),
      ),
    ).toEqual(["update"]);
    expect(
      await verbs(() => app.userRepo.deleteMany({ name: { eq: "b" } })),
    ).toEqual(["delete"]);
    expect(
      await verbs(() =>
        alepha.inject(DatabaseProvider).execute(sql`SELECT 1 AS one`),
      ),
    ).toEqual(["select"]);
  });

  it("should start and stop cleanly", async () => {
    setup();
    await alepha.start();
    await alepha.stop();
  });

  it("gives SQLite's planner its statistics at start and on stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alepha-bun-statistics-"));
    const path = join(dir, "app.db");
    const run = async (work: (database: DatabaseProvider) => Promise<void>) => {
      alepha = Alepha.create({ env: { DATABASE_SYNC: false } })
        .with({ provide: DatabaseProvider, use: BunSqliteProvider })
        .with(AlephaOrm);
      alepha.store.mut(bunSqliteOptions, (old) => ({ ...old, path }));
      await alepha.start();
      await work(alepha.inject(DatabaseProvider));
      await alepha.stop();
    };
    const counted = () => {
      const file = new Database(path);
      const row = file
        .query("SELECT stat FROM sqlite_stat1 WHERE tbl = 'measured'")
        .get() as { stat: string } | null;
      file.close();
      return row?.stat;
    };

    try {
      await run(async (database) => {
        await database.execute(sql`CREATE TABLE measured (n INTEGER)`);
        await database.execute(sql`CREATE INDEX measured_n ON measured (n)`);
        await database.execute(
          sql`INSERT INTO measured VALUES (1), (2), (3), (4)`,
        );
      });
      expect(counted()).toBe("4 1");

      const file = new Database(path);
      file.run("DELETE FROM sqlite_stat1");
      file.close();
      await run(async () => {
        expect(counted()).toBe("4 1");
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("should create and query entities", async () => {
    const app = setup();
    await alepha.start();

    await app.userRepo.create({ name: "Alice" });
    await app.userRepo.create({ name: "Bob" });

    const alice = await app.userRepo.findOne({
      where: { name: { eq: "Alice" } },
    });

    expect(alice).toEqual({ id: 1, name: "Alice" } as any);

    const all = await app.userRepo.findMany();
    expect(all).toHaveLength(2);
  });

  it("should support bigint primary keys", async () => {
    const app = setup();
    await alepha.start();

    await app.postRepo.create({ title: "First" });
    await app.postRepo.create({ title: "Second" });

    const post = await app.postRepo.findOne({
      where: { title: { eq: "First" } },
    });

    // bigint returns as string
    expect(post?.id).toBe("1");
    expect(post?.title).toBe("First");
  });

  it("should support update and delete", async () => {
    const app = setup();
    await alepha.start();

    await app.userRepo.create({ name: "Alice" });

    await app.userRepo.updateMany(
      { name: { eq: "Alice" } },
      { name: "Alice Updated" },
    );

    const updated = await app.userRepo.findOne({
      where: { name: { eq: "Alice Updated" } },
    });
    expect(updated?.name).toBe("Alice Updated");

    await app.userRepo.deleteMany({ name: { eq: "Alice Updated" } });

    const deleted = await app.userRepo.findOne({
      where: { name: { eq: "Alice Updated" } },
    });
    expect(deleted).toBeFalsy();
  });

  it("should roll back async transactional work", async () => {
    const app = setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);

    // Async callbacks must run entirely INSIDE the transaction: drizzle's
    // sync bun-sqlite driver would otherwise COMMIT before the awaited work
    // finishes, making rollback impossible.
    const error = await db
      .transactional(async () => {
        await app.userRepo.create({ name: "will-rollback" });
        await new Promise((resolve) => setTimeout(resolve, 10));
        await app.userRepo.create({ name: "will-rollback-too" });
        throw new Error("boom");
      })
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect((error as Error | undefined)?.message).toBe("boom");

    expect(await app.userRepo.findMany()).toHaveLength(0);
  });

  it("should roll back async Repository.transaction work", async () => {
    const app = setup();
    await alepha.start();

    const error = await app.userRepo
      .transaction(async (tx) => {
        await app.userRepo.create({ name: "will-rollback" }, { tx: tx });
        await new Promise((resolve) => setTimeout(resolve, 10));
        throw new Error("boom");
      })
      .then(
        () => undefined,
        (reason: unknown) => reason,
      );
    expect((error as Error | undefined)?.message).toBe("boom");

    expect(await app.userRepo.findMany()).toHaveLength(0);
  });

  describe("foreign keys", () => {
    const boot = async () => {
      setup();
      const app = alepha.inject(ForeignKeyApp);
      await alepha.start();
      return app;
    };

    it("should open the connection with foreign keys enforced", async () => {
      await boot();
      const rows = await alepha
        .inject(DatabaseProvider)
        .execute("PRAGMA foreign_keys");
      expect(rows).toEqual([{ foreign_keys: 1 }]);
    });

    it("should refuse a reference to a row that does not exist", async () => {
      const app = await boot();

      const error = await app.pets.create({ ownerId: 999 }).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(DbForeignKeyError);
      expect(await app.pets.count()).toBe(0);
    });

    /**
     * Apple's SQLite, which Bun uses on macOS, has `legacy_alter_table` on:
     * the child kept a reference to a table that no longer exists (#Q6741).
     */
    it("should follow a table that a migration renames", async () => {
      class Migrating extends BunSqliteProvider {
        public runFrom(folder: string) {
          return this.runMigrator(folder);
        }
      }
      alepha = Alepha.create()
        .with({ provide: DatabaseProvider, use: Migrating })
        .with(AlephaOrm);
      alepha.store.mut(bunSqliteOptions, (old) => ({
        ...old,
        path: ":memory:",
      }));
      await alepha.start();
      const database = alepha.inject(Migrating);
      const folder = mkdtempSync(join(tmpdir(), "alepha-bun-rename-"));
      const migration = (name: string, statement: string) => {
        mkdirSync(join(folder, name));
        writeFileSync(join(folder, name, "migration.sql"), statement);
      };
      try {
        migration(
          "20260101000000_init",
          "CREATE TABLE p (id INTEGER PRIMARY KEY);--> statement-breakpoint\nCREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES p(id));",
        );
        migration("20260102000000_rename", "ALTER TABLE p RENAME TO p2;");
        await database.runFrom(folder);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }

      expect(
        await database.execute(
          sql`SELECT "table" FROM pragma_foreign_key_list('c')`,
        ),
      ).toEqual([{ table: "p2" }]);
      await database.execute(sql`INSERT INTO p2 VALUES (1)`);
      await database.execute(sql`INSERT INTO c VALUES (1, 1)`);
    });

    it("should cascade a delete and null an optional reference", async () => {
      const app = await boot();
      const owner = await app.owners.create({ name: "owner" });
      const walker = await app.owners.create({ name: "walker" });
      const other = await app.owners.create({ name: "other" });
      await app.pets.create({ ownerId: owner.id, walkerId: walker.id });
      await app.pets.create({ ownerId: other.id });

      await app.owners.deleteById(walker.id);
      expect((await app.pets.findMany({ orderBy: "id" }))[0]).toEqual({
        id: 1,
        ownerId: owner.id,
      } as any);

      await app.owners.deleteById(owner.id);
      expect((await app.pets.findMany()).map((it) => it.ownerId)).toEqual([
        other.id,
      ]);
    });
  });

  describe("url", () => {
    const provider = (env: Record<string, string>) =>
      Alepha.create({ env }).with(AlephaOrm).inject(BunSqliteProvider);

    it("should use an in-memory database under test", () => {
      expect(provider({ DATABASE_URL: "" }).url).toBe(":memory:");
    });

    it("should fall back to the scratch path in development", () => {
      expect(
        provider({ DATABASE_URL: "", NODE_ENV: "development", VITEST: "" }).url,
      ).toBe("node_modules/.alepha/bun-sqlite.db");
    });

    it("should refuse the scratch path in production", () => {
      expect(
        () =>
          provider({ DATABASE_URL: "", NODE_ENV: "production", VITEST: "" })
            .url,
      ).toThrow(/DATABASE_URL is required in production/);
    });

    it("should accept an explicit DATABASE_URL in production", () => {
      expect(
        provider({
          DATABASE_URL: "/var/lib/myapp/db.sqlite",
          NODE_ENV: "production",
          VITEST: "",
        }).url,
      ).toBe("/var/lib/myapp/db.sqlite");
    });

    it("should allow the scratch path for a migration run", () => {
      expect(
        provider({
          DATABASE_URL: "",
          NODE_ENV: "production",
          VITEST: "",
          MIGRATE: "true",
        }).url,
      ).toBe("node_modules/.alepha/bun-sqlite.db");
    });
  });

  it("should execute raw SQL", async () => {
    setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);
    const result = await db.execute("SELECT 1 as value");
    expect(result).toEqual([{ value: 1 }]);
  });

  it("should expose native connection", async () => {
    setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);
    expect(db.nativeConnection).toBeDefined();
  });

  it("should report sqlite dialect", async () => {
    setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);
    expect(db.dialect).toBe("sqlite");
  });
  /**
   * #Q2516: one shared connection, so a statement from another request run
   * while a transaction awaited used to run inside it, and its rollback took
   * that write with it.
   */
  it("keeps a write made during a rolled-back transaction", async () => {
    const app = setup();
    await alepha.start();
    const provider = alepha.inject(DatabaseProvider);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let began!: () => void;
    const begun = new Promise<void>((resolve) => {
      began = resolve;
    });

    const a = alepha.context
      .run(() =>
        provider.transactional(async () => {
          await app.userRepo.create({ name: "from-a" });
          began();
          await held;
          throw new Error("A rolls back");
        }),
      )
      .catch(() => "rolled back");
    await begun;
    const bWrite = alepha.context.run(() =>
      app.userRepo.create({ name: "from-b" }),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    release();
    expect(await a).toBe("rolled back");
    await bWrite;

    const names = (await app.userRepo.findMany()).map((row) => row.name);
    expect(names).toEqual(["from-b"]);
  });
});
