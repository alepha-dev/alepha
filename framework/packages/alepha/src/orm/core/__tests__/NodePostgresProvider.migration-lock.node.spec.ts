import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import {
  AlephaOrm,
  AlephaOrmTestPostgres,
  DatabaseProvider,
  DbMigrationError,
} from "alepha/orm";
import { sql } from "drizzle-orm";
import { connect } from "drizzle-orm/postgres";
import { describe, expect, it } from "vitest";

import { NodePostgresProvider } from "../providers/drivers/NodePostgresProvider.ts";

/**
 * Two instances booting at once on one database: the second waits for the
 * first one's migration instead of crashing on the lock, and never migrates
 * at the same time. Against the compose Postgres, since the lock is the
 * database's own.
 */

const probe = {
  schema: "",
  active: 0,
  maxActive: 0,
  runs: 0,
  applied: 0,
  lockTimeout: 300_000,
};

class LockProbeProvider extends NodePostgresProvider {
  protected override schemaForTesting = probe.schema;
  protected override readonly migrationLockTimeout = probe.lockTimeout;

  /**
   * Stands in for the migrator. Test mode's schema push replays every CREATE
   * from scratch, so it cannot run twice on one schema; production's
   * migrator skips what its table says is applied. This does the same: the
   * second instance, once it holds the lock, finds the work done.
   */
  public override async migrate(): Promise<void> {
    probe.active += 1;
    probe.maxActive = Math.max(probe.maxActive, probe.active);
    try {
      // Long enough that the second instance arrives while this one is still
      // migrating.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await this.execute(
        sql.raw(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`),
      );
      await this.execute(
        sql.raw(
          `CREATE TABLE IF NOT EXISTS "${this.schema}"."applied" (id integer PRIMARY KEY)`,
        ),
      );
      const rows = await this.execute(
        sql.raw(`SELECT id FROM "${this.schema}"."applied"`),
      );
      if (rows.length === 0) {
        await this.execute(
          sql.raw(`INSERT INTO "${this.schema}"."applied" (id) VALUES (1)`),
        );
        probe.applied += 1;
      }
      probe.runs += 1;
    } finally {
      probe.active -= 1;
    }
  }
}

const reset = (lockTimeout = 300_000) => {
  probe.schema = `test_alepha_${Math.floor(new Date().getTime() / 1000)}_${randomBytes(4).toString("hex")}`;
  probe.active = 0;
  probe.maxActive = 0;
  probe.runs = 0;
  probe.applied = 0;
  probe.lockTimeout = lockTimeout;
};

const container = () =>
  Alepha.create()
    .with({ provide: DatabaseProvider, use: LockProbeProvider })
    .with(AlephaOrmTestPostgres);

const causes = (error: unknown): unknown[] => {
  const chain: unknown[] = [];
  let current = error;
  while (current) {
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
};

describe("Postgres migration lock", () => {
  it("lets two containers starting at once both boot, one migration at a time", async () => {
    reset();
    // Test mode creates each container's schema at start, before the lock.
    // Created here, so two containers sharing one do not race on the catalog.
    const admin = await connect(String(process.env.POSTGRES_TEST_URL));
    await admin.query(`CREATE SCHEMA IF NOT EXISTS "${probe.schema}"`);
    await admin.end();
    const first = container();
    const second = container();

    try {
      await Promise.all([first.start(), second.start()]);

      expect(first.isStarted()).toBe(true);
      expect(second.isStarted()).toBe(true);
      expect(probe.runs).toBe(2);
      expect(probe.maxActive).toBe(1);
      expect(probe.applied).toBe(1);
    } finally {
      await second.stop();
      await first.stop();
    }
  });

  it("fails the boot with a DbMigrationError naming the lock when the wait times out", async () => {
    reset(300);
    const key = `alepha:migrate:${probe.schema}`;
    const holder = await connect(String(process.env.POSTGRES_TEST_URL));

    try {
      await holder.query("SELECT pg_advisory_lock(hashtext($1))", [key]);

      const app = container();
      const error = await app.start().then(
        () => undefined,
        (err: unknown) => err,
      );
      await app.stop().catch(() => {});

      const chain = causes(error);
      expect(chain.some((it) => it instanceof DbMigrationError)).toBe(true);
      expect(
        chain.some(
          (it) => it instanceof Error && it.message.includes(`'${key}'`),
        ),
      ).toBe(true);
      expect(probe.runs).toBe(0);
    } finally {
      await holder.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
      await holder.end();
    }
  });
});

/**
 * Production's own migrator, from the migrations folder, on one shared
 * schema: what three replicas of an app do when a multi-replica deploy
 * starts them together on one Postgres.
 */
const replicas = { folder: "" };

class FolderMigrationsProvider extends NodePostgresProvider {
  protected override getMigrationsFolder(): string {
    return replicas.folder;
  }
}

describe("Postgres migration lock across replicas", () => {
  it("applies each migration exactly once when three replicas boot together", async () => {
    const schema = `test_pgrepl_${randomBytes(4).toString("hex")}`;
    replicas.folder = mkdtempSync(join(tmpdir(), "alepha-replica-migrations-"));
    for (const [name, statement] of [
      [
        "20261213000000_baseline",
        `CREATE TABLE "notes" ("id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY, "body" text NOT NULL);`,
      ],
      ["20261213000100_title", `ALTER TABLE "notes" ADD COLUMN "title" text;`],
      [
        "20261213000200_seed",
        `INSERT INTO "notes" ("body", "title") VALUES ('seeded', 'once');`,
      ],
    ]) {
      mkdirSync(join(replicas.folder, name));
      writeFileSync(join(replicas.folder, name, "migration.sql"), statement);
    }
    const replica = () =>
      Alepha.create({
        env: {
          NODE_ENV: "production",
          DATABASE_URL: String(process.env.POSTGRES_TEST_URL),
          POSTGRES_SCHEMA: schema,
        },
      })
        .with({ provide: DatabaseProvider, use: FolderMigrationsProvider })
        .with(AlephaOrm);
    const apps = [replica(), replica(), replica()];
    const admin = await connect(String(process.env.POSTGRES_TEST_URL));
    try {
      await Promise.all(apps.map((app) => app.start()));
      for (const app of apps) expect(app.isStarted()).toBe(true);
      const { rows: journal } = await admin.query(
        `SELECT name FROM drizzle."migrations_${schema}" ORDER BY name`,
        [],
        { mode: "object" },
      );
      expect(journal.map((row) => row.name)).toEqual([
        "20261213000000_baseline",
        "20261213000100_title",
        "20261213000200_seed",
      ]);
      // The seed ran once: a second run would have inserted a second row.
      const { rows: notes } = await admin.query(
        `SELECT body FROM "${schema}"."notes"`,
      );
      expect(notes).toHaveLength(1);
    } finally {
      for (const app of apps) await app.stop().catch(() => {});
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.query(`DROP TABLE IF EXISTS drizzle."migrations_${schema}"`);
      await admin.end();
      rmSync(replicas.folder, { recursive: true, force: true });
    }
  });
});
