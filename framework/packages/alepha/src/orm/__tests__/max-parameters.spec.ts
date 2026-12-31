import { Alepha, z } from "alepha";
import { describe, it } from "vitest";

import {
  $entity,
  $repository,
  DatabaseProvider,
  DbTooManyParametersError,
  db,
  sql,
} from "../core/index.ts";

/**
 * `DATABASE_MAX_PARAMETERS` on `node:sqlite`. The same rules on `bun:sqlite`
 * are in `BunSqliteProvider.bun.spec.ts`.
 */
const rows = $entity({
  name: "max_parameters_rows",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    a: z.text(),
    b: z.text(),
  }),
});

class App {
  rows = $repository(rows);
}

describe("DATABASE_MAX_PARAMETERS", () => {
  const boot = async (env: Record<string, unknown> = {}) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", ...env },
    });
    const app = alepha.inject(App);
    await alepha.start();
    return { alepha, app, database: alepha.inject(DatabaseProvider) };
  };

  const list = (length: number) =>
    sql.join(
      Array.from({ length }, (_, index) => sql`${index}`),
      sql`, `,
    );

  it("runs a statement at the limit and refuses the next one", async ({
    expect,
  }) => {
    const { database } = await boot({ DATABASE_MAX_PARAMETERS: 100 });

    await expect(
      database.execute(sql`SELECT 1 AS n WHERE 1 IN (${list(100)})`),
    ).resolves.toEqual([{ n: 1 }]);

    const error = await database
      .execute(sql`SELECT 1 AS n WHERE 1 IN (${list(101)})`)
      .catch((it) => it);
    expect(error).toBeInstanceOf(DbTooManyParametersError);
    expect(String(error.cause.message)).toContain("too many SQL variables");
  });

  it("refuses a repository's own statement with the same error", async ({
    expect,
  }) => {
    const { app } = await boot({ DATABASE_MAX_PARAMETERS: 20 });

    // 21 values: below `inArray`'s own switch to one JSON parameter, at 32.
    const ids = Array.from({ length: 21 }, (_, index) => index);
    await expect(
      app.rows.findMany({ where: { id: { inArray: ids } } }),
    ).rejects.toBeInstanceOf(DbTooManyParametersError);
  });

  it("splits createMany's rows under the limit, as on D1", async ({
    expect,
  }) => {
    const { app, database } = await boot({ DATABASE_MAX_PARAMETERS: 20 });

    expect(database.maxBoundParameters).toBe(20);
    const created = await app.rows.createMany(
      Array.from({ length: 23 }, (_, index) => ({ a: `${index}`, b: "b" })),
    );
    expect(created.map((it) => it.a)).toEqual(
      Array.from({ length: 23 }, (_, index) => `${index}`),
    );
  });

  it("refuses a limit too low for the framework's own batches", ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", DATABASE_MAX_PARAMETERS: 10 },
    });

    expect(() => alepha.inject(DatabaseProvider)).toThrow();
  });

  it("leaves SQLite's own limit when unset", async ({ expect }) => {
    const { database } = await boot();

    expect(database.maxBoundParameters).toBe(32766);
    await expect(
      database.execute(sql`SELECT 1 AS n WHERE 1 IN (${list(101)})`),
    ).resolves.toEqual([{ n: 1 }]);
  });

  it("is ignored outside a test run", ({ expect }) => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        DATABASE_URL: "sqlite://:memory:",
        DATABASE_MAX_PARAMETERS: 20,
      },
    });

    expect(alepha.inject(DatabaseProvider).maxBoundParameters).toBe(32766);
  });
});
