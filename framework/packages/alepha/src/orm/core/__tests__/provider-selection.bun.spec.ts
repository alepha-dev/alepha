import { describe, expect, it } from "bun:test";

import { Alepha } from "alepha";
import { AlephaOrm, DatabaseProvider, DbUrlError } from "alepha/orm";

import { BunPostgresProvider } from "../providers/drivers/BunPostgresProvider.ts";
import { BunSqliteProvider } from "../providers/drivers/BunSqliteProvider.ts";

describe("AlephaOrm on Bun: DATABASE_URL selects the provider", () => {
  const providerFor = (url: string | undefined) =>
    Alepha.create({ env: { DATABASE_URL: url } })
      .with(AlephaOrm)
      .inject(DatabaseProvider);

  it("refuses hyperdrive:// by name, instead of picking SQLite (#Q6738)", () => {
    let caught: unknown;
    try {
      providerFor("hyperdrive://HYPERDRIVE");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DbUrlError);
    expect((caught as DbUrlError).message).toContain("hyperdrive://");
    expect((caught as DbUrlError).message).toContain("Bun");
  });

  it("refuses an unknown scheme", () => {
    expect(() => providerFor("mysql://u:p@localhost/app")).toThrow(DbUrlError);
  });

  it("selects SQLite for a path and when no URL is set", () => {
    for (const url of [undefined, "", "sqlite://:memory:", "./data/app.db"]) {
      expect(providerFor(url)).toBeInstanceOf(BunSqliteProvider);
    }
  });

  it("selects Postgres for postgres:// and postgresql:// alike", () => {
    for (const scheme of ["postgres", "postgresql"]) {
      expect(providerFor(`${scheme}://u:p@localhost:5432/app`)).toBeInstanceOf(
        BunPostgresProvider,
      );
    }
  });
});
