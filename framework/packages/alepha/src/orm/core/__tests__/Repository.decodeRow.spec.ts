import { Alepha, z } from "alepha";
import { $entity, $repository, DatabaseProvider, db } from "alepha/orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { postgresCodecs } from "drizzle-orm/postgres/codecs";
import { describe, it } from "vitest";

import { PostgresProvider } from "../providers/drivers/PostgresProvider.ts";

const records = $entity({
  name: "decode_row_bun_postgres_records",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    count: db.default(z.int64().min(1), 1),
    big: db.default(z.bigint(), "0"),
    meta: z.object({ kind: z.text() }),
    day: z.date().optional(),
    payload: z.binary().optional(),
  }),
});

class MockBunPostgresProvider extends PostgresProvider {
  protected readonly mockDb = {
    dialect: new PgDialect({ codecs: postgresCodecs }),
  };

  public override get db(): any {
    return this.mockDb;
  }

  public async connect(): Promise<void> {}
  public async close(): Promise<void> {}
}

class App {
  repo = $repository(records);
}

describe("Repository.decodeRow on drizzle-orm/postgres codecs (#Q5427)", () => {
  it("normalizes raw int8:string, bigint, jsonb, bytea, and temporal columns when dialect.codecs has no normalize", ({
    expect,
  }) => {
    const alepha = Alepha.create().with({
      provide: DatabaseProvider,
      use: MockBunPostgresProvider,
    });
    const { repo } = alepha.inject(App);
    // Register table metadata without connecting to Postgres.
    const provider = alepha.inject(DatabaseProvider);
    provider.registerEntity(records);

    const decoded = repo.decodeRow({
      id: 7,
      created_at: "2026-12-17 16:13:19.863+00",
      updated_at: "2026-12-17 16:13:19.863+00",
      count: "42",
      big: "9007199254740999",
      meta: { kind: "trusted" },
      day: "2026-12-17",
      payload: Buffer.from("hello"),
    });

    expect(decoded.id).toBe(7);
    expect(decoded.count).toBe(42);
    expect(typeof decoded.count).toBe("number");
    expect(decoded.big).toBe("9007199254740999");
    expect(decoded.meta).toEqual({ kind: "trusted" });
    expect(decoded.day).toBe("2026-12-17");
    expect(decoded.payload).toBe(Buffer.from("hello").toString("base64"));
    expect(typeof decoded.createdAt).toBe("string");
    expect(typeof decoded.updatedAt).toBe("string");
  });
});
