import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { AlephaOrm, databaseDialects } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

/**
 * `db.dialects` in `alepha.config.ts`, baked into the build: the driver
 * refuses to start on a dialect the app keeps no migrations for.
 */
describe("DatabaseProvider: db.dialects", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const sqliteFile = () => {
    const dir = mkdtempSync(join(tmpdir(), "alepha-dialects-"));
    dirs.push(dir);
    return `sqlite://${join(dir, "app.db")}`;
  };

  const start = async (
    env: Record<string, string>,
    dialects?: Array<"sqlite" | "postgres">,
  ) => {
    const alepha = Alepha.create({ env }).with(AlephaOrm);
    if (dialects) {
      alepha.set(databaseDialects, { dialects });
    }
    await alepha.start();
    await alepha.stop();
  };

  it("refuses SQLite when only postgres is listed", async ({ expect }) => {
    await expect(
      start({ NODE_ENV: "development", DATABASE_URL: sqliteFile() }, [
        "postgres",
      ]),
    ).rejects.toThrow(/db\.dialects in alepha\.config\.ts/);
  });

  it("refuses Postgres before connecting when only sqlite is listed", async ({
    expect,
  }) => {
    // Nothing listens there: reaching the connection would fail differently.
    await expect(
      start(
        {
          NODE_ENV: "development",
          DATABASE_URL: "postgres://u:p@127.0.0.1:1/app",
        },
        ["sqlite"],
      ),
    ).rejects.toThrow(/The database is postgres, which db\.dialects/);
  });

  it("starts on a listed dialect, and with no list at all", async ({
    expect,
  }) => {
    await expect(
      start({ NODE_ENV: "development", DATABASE_URL: sqliteFile() }, [
        "sqlite",
      ]),
    ).resolves.toBeUndefined();
    await expect(
      start({ NODE_ENV: "development", DATABASE_URL: sqliteFile() }),
    ).resolves.toBeUndefined();
  });

  it("is not checked in tests, nor on an in-memory database", async ({
    expect,
  }) => {
    await expect(
      start({ NODE_ENV: "test", DATABASE_URL: sqliteFile() }, ["postgres"]),
    ).resolves.toBeUndefined();
    await expect(
      start({ NODE_ENV: "development", DATABASE_URL: "sqlite://:memory:" }, [
        "postgres",
      ]),
    ).resolves.toBeUndefined();
  });

  it("reads the list the build baked when the config store holds none", async ({
    expect,
  }) => {
    // What a built server sees: no alepha.config.ts, only the baked token
    // (a global under alepha dev, a define in the bundle).
    const scope = globalThis as Record<string, unknown>;
    scope.__ALEPHA_DB_DIALECTS__ = JSON.stringify(["postgres"]);
    try {
      await expect(
        start({ NODE_ENV: "development", DATABASE_URL: sqliteFile() }),
      ).rejects.toThrow(/does not list \(postgres\)/);
    } finally {
      delete scope.__ALEPHA_DB_DIALECTS__;
    }
  });
});
