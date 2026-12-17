import { afterEach, describe, expect, it } from "bun:test";

import { AbortedError, Alepha, z } from "alepha";
import { $entity, $repository, DatabaseProvider, db, sql } from "alepha/orm";

import { BunPostgresProvider } from "../providers/drivers/BunPostgresProvider.ts";

// -------------------------------------------------------------------------------------------------------------------

const users = $entity({
  name: "users",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    name: z.text(),
    role: db.default(z.text(), "user"),
  }),
  indexes: [{ column: "name", unique: true }],
});

const documents = $entity({
  name: "bun_jsonb_documents",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    links: z.array(z.object({ url: z.text() })).optional(),
  }),
});

const counters = $entity({
  name: "bun_decode_row_counters",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    count: db.default(z.int64().min(1), 1),
    big: db.default(z.bigint(), "0"),
    meta: z.object({ kind: z.text() }),
    day: z.date().optional(),
  }),
});

class TestApp {
  userRepo = $repository(users);
  documentRepo = $repository(documents);
  counterRepo = $repository(counters);
}

// -------------------------------------------------------------------------------------------------------------------

describe("BunPostgresProvider", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
  });

  const setup = () => {
    alepha = Alepha.create({
      env: {
        DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:15432/postgres",
      },
    }).with({
      provide: DatabaseProvider,
      use: BunPostgresProvider,
    });

    return alepha.inject(TestApp);
  };

  it("should connect and disconnect cleanly", async () => {
    setup();
    await alepha.start();
    await alepha.stop();
  });

  it("should create and query entities", async () => {
    const app = setup();
    await alepha.start();

    const created = await app.userRepo.create({ name: "Alice" });
    expect(created.name).toBe("Alice");
    expect(created.role).toBe("user");
    expect(created.id).toBeDefined();
    expect(created.createdAt).toBeDefined();

    const found = await app.userRepo.findOne({
      where: { name: { eq: "Alice" } },
    });
    expect(found?.name).toBe("Alice");
  });

  it("should update entities with timestamp tracking", async () => {
    const app = setup();
    await alepha.start();

    const created = await app.userRepo.create({ name: "Bob" });

    await new Promise((r) => setTimeout(r, 5));

    const updated = await app.userRepo.updateOne(
      { name: { eq: "Bob" } },
      { role: "admin" },
    );

    expect(updated.role).toBe("admin");
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).not.toBe(created.updatedAt);
  });

  it("should delete entities", async () => {
    const app = setup();
    await alepha.start();

    await app.userRepo.create({ name: "Charlie" });

    await app.userRepo.deleteMany({ name: { eq: "Charlie" } });

    const found = await app.userRepo.findOne({
      where: { name: { eq: "Charlie" } },
    });
    expect(found).toBeFalsy();
  });

  it("should execute raw SQL", async () => {
    setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);
    const result = await db.execute("SELECT 1 as value");
    expect(result[0].value).toBe(1);
  });

  it("should report postgresql dialect", async () => {
    setup();
    await alepha.start();

    const db = alepha.inject(DatabaseProvider);
    expect(db.dialect).toBe("postgresql");
  });

  /**
   * A read inherits the unit's signal (#E85). Drizzle Postgres cannot cancel
   * a statement already sent, so on Bun a read is refused, or raced, never
   * cut short in flight.
   */
  it("refuses a read when the ambient signal already fired", async () => {
    const app = setup();
    await alepha.start();

    const unit = new AbortController();
    const reason = new AbortedError("client gone");
    unit.abort(reason);

    const error = await alepha.context
      .run(() => app.userRepo.count(sql`pg_sleep(3) is not null`), {
        signal: unit.signal,
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBe(reason);
  });

  /**
   * Bun.SQL encoded a jsonb parameter the column had already encoded, so a
   * document landed as a JSON string scalar and SQL reading into it failed
   * (#Q5127). Drizzle Postgres stores the document itself, on create and on
   * update.
   */
  it("stores a json document, never a JSON string of it", async () => {
    const app = setup();
    await alepha.start();

    const created = await app.documentRepo.create({ links: [{ url: "a" }] });
    await app.documentRepo.create({ links: [{ url: "b" }] });
    await app.documentRepo.updateById(created.id, {
      links: [{ url: "a" }, { url: "c" }],
    });

    const rows = await alepha
      .inject(DatabaseProvider)
      .execute(
        sql`SELECT jsonb_typeof(links) AS type, jsonb_array_length(links) AS count FROM bun_jsonb_documents ORDER BY id`,
      );
    expect(rows).toEqual([
      { type: "array", count: 2 },
      { type: "array", count: 1 },
    ]);
  });

  /**
   * Raw RETURNING rows from `atomicBatch` arrive with `int8: "string"` and
   * `temporal: "string"` on `drizzle-orm/postgres`, whose `dialect.codecs`
   * omits `normalize` (mapped queries use `shapeGenerator` instead).
   * `Repository.decodeRow` must decode `z.int64()`, `z.bigint()`, `jsonb` and
   * temporal columns identically to `NodePostgresProvider` (#Q5427).
   */
  it("decodes raw atomicBatch RETURNING rows with z.int64(), z.bigint(), jsonb and temporal columns (#Q5427)", async () => {
    const app = setup();
    await alepha.start();

    const created = await app.counterRepo.create({
      count: Number.MAX_SAFE_INTEGER - 1,
      big: "9007199254740993",
      meta: { kind: "error" },
      day: "2026-12-17",
    });

    const database = alepha.inject(DatabaseProvider);
    const [rows] = await database.atomicBatch([
      app.counterRepo.updateStatement(
        { id: created.id },
        {
          count: 42,
          big: "9007199254740999",
          meta: { kind: "trusted" },
        },
      ),
    ]);

    const decoded = app.counterRepo.decodeRow(rows[0]);
    expect(decoded.id).toBe(created.id);
    expect(decoded.count).toBe(42);
    expect(typeof decoded.count).toBe("number");
    expect(decoded.big).toBe("9007199254740999");
    expect(decoded.meta).toEqual({ kind: "trusted" });
    expect(decoded.day).toBe("2026-12-17");
    expect(decoded.createdAt).toBe(created.createdAt);
    expect(typeof decoded.updatedAt).toBe("string");
  });
});
