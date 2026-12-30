import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  AlephaOrm,
  DatabaseProvider,
  NodePostgresProvider,
  ormRulesOptions,
} from "alepha/orm";
import { describe, expect, it } from "vitest";

import { BunPostgresProvider } from "../providers/drivers/BunPostgresProvider.ts";

class TestNodePostgresProvider extends NodePostgresProvider {
  public testWrapAcquire(pool: { acquire: () => Promise<unknown> }): void {
    this.wrapPoolAcquire(pool as any);
  }
}

class TestBunPostgresProvider extends BunPostgresProvider {
  public testWrapAcquire(pool: { acquire: () => Promise<unknown> }): void {
    this.wrapPoolAcquire(pool as any);
  }
}

class FakeClockRules extends RuntimeRulesProvider {
  public clockMs = 10_000;

  public override now(): number {
    return this.clockMs;
  }
}

describe("db.pool-wait", () => {
  it.each([
    ["NodePostgresProvider", TestNodePostgresProvider],
    ["BunPostgresProvider", TestBunPostgresProvider],
  ])(
    "measures %s exclusive pool checkout wait via wrapped pool.acquire() in caller ALS",
    async (_, provider) => {
      const alepha = Alepha.create({
        env: {
          NODE_ENV: "production",
          DATABASE_URL: "postgres://user:pass@localhost:5432/app",
        },
      });
      alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
      alepha.with({ provide: DatabaseProvider, use: provider });
      alepha.with(AlephaOrm);
      alepha.store.mut(ormRulesOptions, (c) => ({
        ...c,
        "db.pool-wait": { enabled: true, limit: 80, coldStartLimit: 80 },
      }));

      const clock = alepha.inject(RuntimeRulesProvider) as FakeClockRules;
      const recorder = alepha.inject(RuntimeViolationRecorder);
      const pg = alepha.inject(DatabaseProvider) as TestNodePostgresProvider;

      const fakePool = {
        acquire: async () => {
          clock.clockMs += 135;
          return { pooled: true };
        },
      };
      pg.testWrapAcquire(fakePool);

      await alepha.context.run(async () => {
        await clock.runUnit(
          { kind: "request", route: "/api/checkout" },
          async () => {
            const conn = await fakePool.acquire();
            expect(conn).toEqual({ pooled: true });
          },
        );
      });

      const violations = recorder.of("db.pool-wait");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(135);
      expect(violations[0]?.unit).toBe("ms");
      expect(violations[0]?.route).toBe("/api/checkout");
    },
  );

  it("no-ops cleanly on serverless/workerd and under test", async () => {
    for (const env of [
      {
        NODE_ENV: "production",
        ALEPHA_SERVERLESS: "true",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      },
      {
        NODE_ENV: "test",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      },
    ]) {
      const alepha = Alepha.create({ env });
      alepha.with({ provide: DatabaseProvider, use: TestNodePostgresProvider });
      alepha.with(AlephaOrm);
      const pg = alepha.inject(DatabaseProvider) as TestNodePostgresProvider;
      const acquire = async () => ({ pooled: true });
      const pool = { acquire };
      pg.testWrapAcquire(pool);
      expect(pool.acquire).toBe(acquire);
    }
  });
});
