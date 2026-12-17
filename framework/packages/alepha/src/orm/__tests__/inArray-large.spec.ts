import { Alepha, AlephaError, z } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import {
  bigint as pgBigint,
  boolean as pgBoolean,
  integer as pgInteger,
  PgDialect,
  pgSchema,
  text as pgText,
  timestamp as pgTimestamp,
  uuid as pgUuid,
} from "drizzle-orm/pg-core";
import {
  integer as sqliteInt,
  SQLiteDialect,
  sqliteTable,
  text as sqliteText,
} from "drizzle-orm/sqlite-core";
import { describe, it } from "vitest";

import { $entity, $relations, $repository, db } from "../core/index.ts";
import { QueryManager } from "../core/services/QueryManager.ts";

const itemEntity = $entity({
  name: "in_array_items",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    code: z.text(),
    uid: z.uuid(),
    bigId: z.int64(),
    active: z.boolean(),
    status: z.enum(["open", "closed", "archived"]),
    at: z.datetime(),
    rank: z.integer(),
  }),
});

const childEntity = $entity({
  name: "in_array_children",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    itemId: db.ref(z.integer(), () => itemEntity.cols.id),
    label: z.text(),
  }),
});

const itemRelations = $relations(
  { items: itemEntity, children: childEntity },
  (r) => ({
    items: {
      children: r.many.children({
        from: r.items.id,
        to: r.children.itemId,
      }),
    },
  }),
);

class App {
  items = $repository(itemEntity);
  children = $repository(childEntity);
  related = $repository(itemRelations, "items");
}

const makeUuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("QueryManager.inArraySql SQL shape", () => {
  it("compiles small lists to IN (...) and large lists to 1 bound param per dialect", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const qm = alepha.inject(QueryManager);

    const pgDialect = new PgDialect();
    const sqliteDialect = new SQLiteDialect();

    const customSchema = pgSchema("custom_ns");
    const statusEnum = customSchema.enum("item_status", ["open", "closed"]);
    const pt = customSchema.table("items", {
      id: pgInteger("id"),
      big: pgBigint("big", { mode: "number" }),
      code: pgText("code"),
      uid: pgUuid("uid"),
      active: pgBoolean("active"),
      at: pgTimestamp("at", { mode: "string", withTimezone: true }),
      status: statusEnum("status"),
    });
    const st = sqliteTable("items", {
      id: sqliteInt("id"),
      code: sqliteText("code"),
    });

    const smallIds = Array.from({ length: 10 }, (_, i) => i + 1);
    const largeIds = Array.from(
      { length: QueryManager.LARGE_IN_ARRAY_THRESHOLD + 20 },
      (_, i) => i + 1,
    );

    // Small list stays plain IN (...)
    const pgSmall = pgDialect.sqlToQuery(
      qm.inArraySql(pt.id, smallIds, "postgresql"),
    );
    expect(pgSmall.sql).toContain(" in (");
    expect(pgSmall.params).toHaveLength(10);

    // forceInline stays plain IN (...) even for large lists (partial indexes)
    const pgForced = pgDialect.sqlToQuery(
      qm.inArraySql(pt.id, largeIds, "postgresql", { forceInline: true }),
    );
    expect(pgForced.sql).toContain(" in (");
    expect(pgForced.params).toHaveLength(largeIds.length);

    // Large Postgres lists bind exactly 1 array parameter with the column's array type
    const pgLargeInt = pgDialect.sqlToQuery(
      qm.inArraySql(pt.id, largeIds, "postgresql"),
    );
    expect(pgLargeInt.sql).toContain("= ANY($1::integer[])");
    expect(pgLargeInt.params).toHaveLength(1);
    expect(pgLargeInt.params[0]).toEqual(largeIds);

    const pgLargeNotIn = pgDialect.sqlToQuery(
      qm.inArraySql(pt.id, largeIds, "postgresql", { negated: true }),
    );
    expect(pgLargeNotIn.sql).toContain("<> ALL($1::integer[])");
    expect(pgLargeNotIn.params).toHaveLength(1);

    const pgLargeEnum = pgDialect.sqlToQuery(
      qm.inArraySql(
        pt.status,
        largeIds.map((i) => (i % 2 === 0 ? "open" : "closed")),
        "postgresql",
      ),
    );
    expect(pgLargeEnum.sql).toContain('= ANY($1::"custom_ns"."item_status"[])');
    expect(pgLargeEnum.params).toHaveLength(1);

    const pgLargeTs = pgDialect.sqlToQuery(
      qm.inArraySql(
        pt.at,
        largeIds.map(
          (i) => `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
        ),
        "postgresql",
      ),
    );
    expect(pgLargeTs.sql).toContain("= ANY($1::timestamptz[])");
    expect(pgLargeTs.params).toHaveLength(1);

    // Large SQLite lists bind exactly 1 JSON string parameter through json_each
    const sqliteLarge = sqliteDialect.sqlToQuery(
      qm.inArraySql(st.id as any, largeIds, "sqlite"),
    );
    expect(sqliteLarge.sql).toContain("IN (SELECT value FROM json_each(?))");
    expect(sqliteLarge.params).toHaveLength(1);
    expect(sqliteLarge.params[0]).toBe(JSON.stringify(largeIds));

    const sqliteLargeNotIn = sqliteDialect.sqlToQuery(
      qm.inArraySql(st.code as any, largeIds.map(String), "sqlite", {
        negated: true,
      }),
    );
    expect(sqliteLargeNotIn.sql).toContain(
      "NOT IN (SELECT value FROM json_each(?))",
    );
    expect(sqliteLargeNotIn.params).toHaveLength(1);
  });
});

const dialects: Array<[string, () => Alepha]> = [
  [
    "sqlite",
    () => Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
  ],
  ["postgres", () => Alepha.create().with(AlephaOrmTestPostgres)],
];

for (const [dialect, create] of dialects) {
  describe(`empty & large inArray / notInArray (${dialect})`, () => {
    it("compiles inArray: [] to 1 = 0 across reads, logical ops, aggregates, subqueries, RQB, and writes", async ({
      expect,
    }) => {
      const alepha = create();
      const app = alepha.inject(App);
      await alepha.start();

      const a = await app.items.create({
        code: "a",
        uid: makeUuid(1),
        bigId: 1001,
        active: true,
        status: "open",
        at: "2026-01-01T00:00:00.000Z",
        rank: 1,
      });
      const b = await app.items.create({
        code: "b",
        uid: makeUuid(2),
        bigId: 1002,
        active: false,
        status: "closed",
        at: "2026-01-02T00:00:00.000Z",
        rank: 2,
      });
      await app.children.create({ itemId: a.id, label: "c1" });

      expect(
        await app.items.findMany({ where: { id: { inArray: [] } } }),
      ).toEqual([]);
      expect(await app.items.count({ id: { inArray: [] } })).toBe(0);

      // Composes inside OR: `id IN () OR code = 'b'` returns 'b'
      const orRows = await app.items.findMany({
        where: {
          or: [{ id: { inArray: [] } }, { code: { eq: "b" } }],
        },
      });
      expect(orRows.map((r) => r.code)).toEqual(["b"]);

      // Composes inside NOT: `NOT (id IN ())` returns all rows
      const notRows = await app.items.findMany({
        where: { not: { id: { inArray: [] } } },
        orderBy: "rank",
      });
      expect(notRows.map((r) => r.code)).toEqual(["a", "b"]);

      // Aggregate returns empty
      const agg = await app.items.aggregate({
        select: { status: true, id: { count: true } },
        where: { id: { inArray: [] } },
        groupBy: ["status"],
      });
      expect(agg).toEqual([]);

      // Subquery with empty inArray
      const subRows = await app.children.findMany({
        where: {
          itemId: {
            inArray: app.items.subquery({ id: { inArray: [] } }, "id"),
          },
        },
      });
      expect(subRows).toEqual([]);

      // Relational query builder (RqbExecutor)
      const rqbRows = await app.related.findMany({
        where: { id: { inArray: [] } },
        include: { children: true },
      });
      expect(rqbRows).toEqual([]);

      // Writes match nothing
      const updated = await app.items.updateMany(
        { id: { inArray: [] } },
        { rank: 99 },
      );
      expect(updated).toEqual([]);
      const deleted = await app.items.deleteMany({ id: { inArray: [] } });
      expect(deleted).toEqual([]);
      expect(await app.items.count()).toBe(2);

      // notInArray: [] still throws to guard against accidental unfiltered writes
      await expect(
        app.items.findMany({ where: { id: { notInArray: [] } } }),
      ).rejects.toThrow(AlephaError);
      await expect(
        app.items.deleteMany({ id: { notInArray: [] } }),
      ).rejects.toThrow(AlephaError);

      expect(b.code).toBe("b");
    });

    it("handles large inArray and notInArray lists across column types in one statement", async ({
      expect,
    }) => {
      const alepha = create();
      const app = alepha.inject(App);
      await alepha.start();

      // Seed 60 rows (> LARGE_IN_ARRAY_THRESHOLD = 32)
      const rows = await app.items.createMany(
        Array.from({ length: 60 }, (_, idx) => {
          const n = idx + 1;
          return {
            code: `code-${n}`,
            uid: makeUuid(n),
            bigId: 10_000 + n,
            active: n % 2 === 0,
            status: (n % 3 === 0
              ? "archived"
              : n % 2 === 0
                ? "closed"
                : "open") as "open" | "closed" | "archived",
            at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
            rank: n,
          };
        }),
      );

      // Build a list of 1,500 IDs (exceeding D1's 100-param ceiling by 15x),
      // containing the first 40 real IDs plus synthetic IDs.
      const realForty = rows.slice(0, 40);
      const largeIds = [
        ...realForty.map((r) => r.id),
        ...Array.from({ length: 1460 }, (_, i) => 100_000 + i),
      ];

      // integer inArray + orderBy + limit
      const byInt = await app.items.findMany({
        where: { id: { inArray: largeIds } },
        orderBy: "rank",
        limit: 10,
      });
      expect(byInt).toHaveLength(10);
      expect(byInt[0].rank).toBe(1);
      expect(byInt[9].rank).toBe(10);

      // integer notInArray (leaves the remaining 20 rows)
      const byNotIn = await app.items.findMany({
        where: { id: { notInArray: largeIds } },
        orderBy: "rank",
      });
      expect(byNotIn).toHaveLength(20);
      expect(byNotIn[0].rank).toBe(41);
      expect(byNotIn[19].rank).toBe(60);

      // text inArray (including quotes/backslashes/empty string)
      const largeCodes = [
        ...realForty.map((r) => r.code),
        'quote"here',
        "back\\slash",
        "",
        ...Array.from({ length: 100 }, (_, i) => `missing-${i}`),
      ];
      expect(await app.items.count({ code: { inArray: largeCodes } })).toBe(40);

      // uuid inArray
      const largeUuids = [
        ...realForty.map((r) => r.uid),
        ...Array.from({ length: 100 }, (_, i) => makeUuid(5000 + i)),
      ];
      expect(await app.items.count({ uid: { inArray: largeUuids } })).toBe(40);

      // bigint (int64) inArray
      const largeBigIds = [
        ...realForty.map((r) => r.bigId),
        ...Array.from({ length: 100 }, (_, i) => 999_000 + i),
      ];
      expect(await app.items.count({ bigId: { inArray: largeBigIds } })).toBe(
        40,
      );

      // boolean inArray (repeated >32 values exercises boolean[] / json_each bool)
      const largeBools = Array.from({ length: 40 }, () => true);
      expect(await app.items.count({ active: { inArray: largeBools } })).toBe(
        30,
      );

      // enum inArray (repeated >32 values exercises pgEnum[] / text)
      const largeStatuses = Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0 ? "open" : "closed",
      ) as Array<"open" | "closed" | "archived">;
      expect(
        await app.items.count({ status: { inArray: largeStatuses } }),
      ).toBe(40);

      // datetime / timestamptz inArray
      const largeDates = [
        ...realForty.map((r) => r.at),
        ...Array.from({ length: 40 }, (_, i) =>
          new Date(Date.UTC(2027, 0, 1, 0, 0, i)).toISOString(),
        ),
      ];
      expect(await app.items.count({ at: { inArray: largeDates } })).toBe(40);

      // OR + aggregate + updateMany + deleteMany with large list
      const orCount = await app.items.count({
        or: [{ id: { inArray: largeIds } }, { rank: { eq: 60 } }],
      });
      expect(orCount).toBe(41);

      const updated = await app.items.updateMany(
        { id: { inArray: largeIds } },
        { rank: 999 },
      );
      expect(updated).toHaveLength(40);

      const deleted = await app.items.deleteMany({
        id: { inArray: largeIds },
      });
      expect(deleted).toHaveLength(40);
      expect(await app.items.count()).toBe(20);
    });
  });
}
