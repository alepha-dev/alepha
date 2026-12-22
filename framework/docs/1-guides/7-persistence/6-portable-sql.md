# Portable SQL

Some expressions are spelled differently on Postgres and on SQLite: the date expressions of analytics work (grouping by day, measuring elapsed time, bounding a rolling window), the larger of two values, a change inside a JSON column. `SqlExpressionProvider` writes them once for every dialect. Its expressions go straight into [`repository.aggregate()`](/docs/guides-persistence-repository#aggregate) as `{ expr }`, or into raw SQL when the query leaves the repository's model.

```typescript check
import { $inject, z } from "alepha";
import {
  $repository,
  DatabaseProvider,
  sql,
  SqlExpressionProvider,
} from "alepha/orm";
```

## Why dates diverge

For dates there is one root cause: **Postgres stores timestamps as native timestamps, SQLite stores them as epoch-millisecond integers.** Cloudflare D1 is SQLite, so any app that develops on Postgres and deploys on D1 hits this on its first chart.

The result is code like this, doubled for every expression:

```typescript
// Don't do this.
const isSqlite = this.database.dialect === "sqlite";
const day = isSqlite
  ? sql`DATE(${this.quests.table.createdAt} / 1000, 'unixepoch')`
  : sql`DATE(${this.quests.table.createdAt})`;
```

Two branches, two chances to get it wrong, and no test catches a divergence until someone compares a local chart against production.

## `SqlExpressionProvider`

Inject it and write the expression once. Each helper returns a typed `SQL` fragment that renders the right form for the dialect the app runs on:

| Helper                           | Returns                          | Postgres form                       | SQLite / D1 form                   |
| -------------------------------- | -------------------------------- | ----------------------------------- | ---------------------------------- |
| `dateDay(column)`                | `'YYYY-MM-DD'` text              | `TO_CHAR(col, 'YYYY-MM-DD')`        | `STRFTIME('%Y-%m-%d', ...)`        |
| `dateHour(column)`               | `'YYYY-MM-DDTHH'` text           | `TO_CHAR(col, 'YYYY-MM-DD"T"HH24')` | `STRFTIME('%Y-%m-%dT%H', ...)`     |
| `dateWeek(column)`               | `'YYYY-Www'` ISO week text       | `TO_CHAR(col, 'IYYY-"W"IW')`        | Thursday rule over `STRFTIME`      |
| `dateDiff(end, start, unit)`     | number, `NULL` propagates        | `EXTRACT(EPOCH ...)` as double      | epoch-millisecond arithmetic       |
| `ago(amount, unit)`              | a timestamp bound                | `NOW() - interval`                  | `STRFTIME('%s', 'now')` arithmetic |
| `greatest(a, b, ...)`            | the largest value                | `GREATEST(a, b)`                    | scalar `MAX(a, b)`                 |
| `least(a, b, ...)`               | the smallest value               | `LEAST(a, b)`                       | scalar `MIN(a, b)`                 |
| `jsonSet(target, path, value)`   | the JSON with one path set       | `jsonb_set(...)`                    | `json_set(...)`                    |
| `jsonArrayAppend(column, value)` | the JSON array with `value` last | `col \|\| jsonb_build_array(...)`   | `json_insert(col, '$[#]', ...)`    |

`dateDay`, `dateHour` and `dateWeek` bucket a timestamp in UTC on every dialect: on Postgres a `timestamptz` is read `AT TIME ZONE 'UTC'`, whatever the session's time zone. A Postgres `date` or `timestamp` without time zone has no zone and is formatted as it is.

`unit` is one of `"seconds"`, `"minutes"`, `"hours"` or `"days"`. The examples below read this entity:

```typescript filename="quests.ts" check
import { z } from "alepha";
import { $entity, db } from "alepha/orm";

export const quests = $entity({
  name: "quests",
  schema: z.object({
    id: db.primaryKey(),
    createdAt: db.createdAt(),
    acceptedAt: z.datetime().optional(),
    completedAt: z.datetime().optional(),
  }),
});
```

Through `aggregate()`, typed from the expression:

```typescript
class CampaignStatsController {
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly quests = $repository(quests);

  questsPerDay = async () => {
    const t = this.quests.table;
    return this.quests.aggregate({
      select: {
        day: { expr: this.sqlx.dateDay(t.createdAt) },
        id: { count: true },
      },
      groupBy: ["day"],
      orderBy: "day",
    });
    // -> Array<{ day: string; id: { count: number } }>
  };
}
```

Or in raw SQL:

```typescript
class CampaignStatsController {
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly quests = $repository(quests);

  questsPerDay = async () => {
    return this.database.run(
      sql`SELECT ${this.sqlx.dateDay(this.quests.table.createdAt)} AS day,
                 COUNT(*) AS total
          FROM ${this.quests.table}
          GROUP BY 1
          ORDER BY 1`,
      z.object({ day: z.text(), total: z.coerce.number() }),
    );
  };
}
```

### `dateDay(column)`

A timestamp truncated to its day, as sortable `'YYYY-MM-DD'` **text**.

Text on both dialects is deliberate. Postgres `DATE(col)` decodes to a `Date` while SQLite yields a string, so a single result schema could not describe both. Returning text means one `z.text()` covers every database.

### `dateHour(column)`

A timestamp truncated to its hour, as sortable `'YYYY-MM-DDTHH'` text (a `T`, not a space). Its day is a prefix of its hour, and it is the bucket key `alepha/api/analytics` stores, so a query can fold a table into analytics buckets with no date arithmetic. Timezone handling is `dateDay`'s, so the two never disagree about which day an hour belongs to.

### `dateWeek(column)`

A sortable ISO year-week label, e.g. `'2026-W11'`.

ISO on both dialects, also deliberate. Postgres `IYYY-IW` and SQLite `%Y-%W` are _different numbering schemes_ - `%W` counts Monday-started weeks from the first Monday of the year (`00` to `53`), ISO weeks run `01` to `53` with different year-boundary rules. Hand-written code that pairs them produces different labels for the same row depending on where it runs.

SQLite has no ISO week function, so this uses the Thursday rule: the ISO week of a date is the week containing the Thursday of that date's Monday-started week, and the ISO year is that Thursday's calendar year.

```typescript
const weekly = await this.database.run(
  sql`SELECT ${this.sqlx.dateWeek(this.quests.table.completedAt)} AS week,
             COUNT(*) AS total
      FROM ${this.quests.table}
      WHERE ${this.quests.table.completedAt} IS NOT NULL
      GROUP BY 1 ORDER BY 1`,
  z.object({ week: z.text(), total: z.coerce.number() }),
);
```

### `dateDiff(end, start, unit)`

Elapsed time between two timestamp columns, as a floating-point count of `"seconds" | "minutes" | "hours" | "days"`.

`NULL` on either side propagates rather than collapsing to zero, so it composes with `AVG` over partially-complete rows - an unfinished row is skipped, not averaged in as `0`.

```typescript
const [cycle] = await this.database.run(
  sql`SELECT AVG(${this.sqlx.dateDiff(
    this.quests.table.completedAt,
    this.quests.table.acceptedAt,
    "hours",
  )}) AS hours
      FROM ${this.quests.table}`,
  z.object({ hours: z.number().nullable() }),
);
```

The Postgres form is cast to `double precision`. Without it, `EXTRACT(EPOCH …)` yields `numeric`, which the Postgres driver returns as a **string** to protect precision - so the same query would decode as a number on SQLite and a string on Postgres. The cast makes both a JS number, which is why the schema above is `z.number()` and not `z.coerce.number()`.

### `ago(amount, unit)`

A timestamp `amount × unit` before now, comparable against a timestamp column.

Prefer a bound computed from `DateTimeProvider` instead:

```typescript
const [recent] = await this.quests.aggregate({
  select: { id: { count: true } },
  where: {
    completedAt: { gte: this.dateTime.now().subtract(7, "day").toISOString() },
  },
});
```

`ago()` reads the database clock (`NOW()` on Postgres, `STRFTIME('%s', 'now')` on SQLite), so `DateTimeProvider.travel()` cannot move it and a "last 7 days" test is not reproducible. A bound from `DateTimeProvider` reads the application clock, which tests control. `ago()` stays for raw SQL that wants the database's own notion of now:

```typescript
const recent = await this.database.run(
  sql`SELECT COUNT(*) AS n FROM ${this.quests.table}
      WHERE ${this.quests.table.completedAt} >= ${this.sqlx.ago(7, "days")}`,
  z.object({ n: z.coerce.number() }),
);
```

Instant-aligned on both dialects, not midnight-aligned. If you want calendar-day boundaries, bucket with `dateDay` instead of reaching for `ago` - mixing the two is how a "last 7 days" window comes to mean different things on different databases.

### `greatest(...values)` and `least(...values)`

The largest, or the smallest, of two or more values in one row. A typical use is an upsert that never lowers the stored value:

```typescript
await repo.upsert(row, {
  target: ["name"],
  set: { value: sqlx.greatest(repo.table.value, repo.excluded("value")) },
});
```

⚠️ `NULL` differs: SQLite answers `NULL` when any argument is `NULL`, Postgres ignores `NULL` arguments. Wrap a nullable operand in `COALESCE` when the two must agree.

### `jsonSet(target, path, value)`

A JSON value with one path set. `path` is the list of keys from the root, each made of letters, digits, `_` or `-`; anything else throws.

`value` is either a plain value, stored as its JSON, or an SQL expression, stored as the JSON scalar it evaluates to. A `NULL` expression stores JSON `null` on both.

```typescript
// A payload whose `fields.total` is counted by the same statement.
const payload = sqlx.jsonSet(
  sql`${JSON.stringify({ fields: {} })}`,
  ["fields", "total"],
  quests.subquery({ projectId: { eq: 1 } }, undefined, { count: true }),
);
```

### `jsonArrayAppend(column, value)`

A JSON array column with `value` added at the end, in one statement, so two concurrent writers both keep their entry. `value` is stored as its JSON, so an object stays an object.

```typescript
await quests.updateById(id, {
  history: sqlx.jsonArrayAppend(quests.table.history, { action: "pinged" }),
});
```

## `COUNT` and `AVG` still need coercion

`aggregate()` coerces `count`, `sum` and `avg` itself. In raw SQL, the helpers cover their own output, not yours. Postgres returns `COUNT(*)` (bigint) and bare `AVG(numeric)` as strings; SQLite returns numbers. For aggregates you write yourself, decode with `z.coerce.number()`:

```typescript
z.object({ total: z.coerce.number() });
```

`dateDiff` is the exception - it casts, so `z.number()` is correct there.

## When to keep writing raw SQL

The test for whether something belongs here is simple: **does it need a `dialect ===` check?** If yes, it is a candidate. If no, write the SQL. These need none:

- `LIKE` / JSON containment scans
- window functions, `CASE` ladders, recursive CTEs

They are portable already, or portable enough that a helper would add indirection without removing a branch. Upserts and counter increments are no longer on this list: `upsert` / `upsertMany` take a typed `set`, and `repository.excluded(key)` reads the incoming value of a column (see [upsertMany](/docs/guides-persistence-repository#upsertmany)).

## Testing

Anything built on these helpers should be tested against both dialects, because that is the whole point. The framework's own suite uses a shared test function run twice:

```typescript
describe("dateWeek", () => {
  it("should return ISO week labels (sqlite)", async () => {
    await testDateWeek(
      Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } }),
    );
  });
  it("should return ISO week labels (postgres)", async () => {
    await testDateWeek(Alepha.create().with(AlephaOrmTestPostgres));
  });
});
```
