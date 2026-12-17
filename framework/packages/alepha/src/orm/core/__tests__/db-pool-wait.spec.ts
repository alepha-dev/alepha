import dc from "node:diagnostics_channel";

import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  AlephaOrm,
  DatabaseProvider,
  NodePostgresProvider,
  ormRulesOptions,
} from "alepha/orm";
import { describe, it } from "vitest";

import { BunPostgresProvider } from "../providers/drivers/BunPostgresProvider.ts";

class TestNodePostgresProvider extends NodePostgresProvider {
  public async testAttach(): Promise<void> {
    await this.attachPoolWaitDiagnostics();
  }

  public testDetach(): void {
    this.detachPoolWaitDiagnostics();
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
  it("measures NodePostgresProvider pool wait (sent - queued) via postgres:query channel in caller ALS without double-reporting across providers", async ({
    expect,
  }) => {
    const alepha1 = Alepha.create({
      env: {
        NODE_ENV: "production",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app1",
      },
    });
    alepha1.with({ provide: DatabaseProvider, use: TestNodePostgresProvider });
    alepha1.with(AlephaOrm);
    alepha1.store.mut(ormRulesOptions, (c) => ({
      ...c,
      "db.pool-wait": { enabled: true, limit: 50, coldStartLimit: 50 },
    }));

    const alepha2 = Alepha.create({
      env: {
        NODE_ENV: "production",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app2",
      },
    });
    alepha2.with({ provide: DatabaseProvider, use: TestNodePostgresProvider });
    alepha2.with(AlephaOrm);
    alepha2.store.mut(ormRulesOptions, (c) => ({
      ...c,
      "db.pool-wait": { enabled: true, limit: 50, coldStartLimit: 50 },
    }));

    const rec1 = alepha1.inject(RuntimeViolationRecorder);
    const rec2 = alepha2.inject(RuntimeViolationRecorder);
    const rules1 = alepha1.inject(RuntimeRulesProvider);
    const pg1 = alepha1.inject(DatabaseProvider) as TestNodePostgresProvider;
    const pg2 = alepha2.inject(DatabaseProvider) as TestNodePostgresProvider;

    await pg1.testAttach();
    await pg2.testAttach();
    try {
      const channel = dc.tracingChannel("postgres:query");

      // Simulate a query queued in alepha1's request unit, finishing later
      // outside the caller's ALS context (like postgres.js socket release).
      const ctx = {
        database: "app1",
        queued: 1000,
        sent: null as number | null,
      };
      await alepha1.context.run(async () => {
        await rules1.runUnit(
          { kind: "request", route: "/api/orders" },
          async () => {
            channel.start.publish(ctx);
          },
        );
      });

      // Connection leased and sent 140ms later outside the caller's ALS.
      ctx.sent = 1140;
      channel.asyncEnd.publish(ctx);

      const v1 = rec1.of("db.pool-wait");
      expect(v1).toHaveLength(1);
      expect(v1[0]?.measured).toBe(140);
      expect(v1[0]?.unit).toBe("ms");
      expect(v1[0]?.route).toBe("/api/orders");
      // Second provider in the same process must NOT double-report!
      expect(rec2.of("db.pool-wait")).toHaveLength(0);
    } finally {
      pg1.testDetach();
      pg2.testDetach();
    }
  });

  it("measures BunPostgresProvider exclusive pool checkout wait via wrapped pool.acquire() in caller ALS", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      },
    });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: DatabaseProvider, use: TestBunPostgresProvider });
    alepha.with(AlephaOrm);
    alepha.store.mut(ormRulesOptions, (c) => ({
      ...c,
      "db.pool-wait": { enabled: true, limit: 80, coldStartLimit: 80 },
    }));

    const clock = alepha.inject(RuntimeRulesProvider) as FakeClockRules;
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const bunPg = alepha.inject(DatabaseProvider) as TestBunPostgresProvider;

    const fakePool = {
      acquire: async () => {
        clock.clockMs += 135;
        return { pooled: true };
      },
    };
    bunPg.testWrapAcquire(fakePool);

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
  });

  it("no-ops cleanly on serverless/workerd and under test", async ({
    expect,
  }) => {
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
      const recorder = alepha.inject(RuntimeViolationRecorder);
      const pg = alepha.inject(DatabaseProvider) as TestNodePostgresProvider;
      await pg.testAttach();
      const channel = dc.tracingChannel("postgres:query");
      const ctx = { database: "app", queued: 0, sent: 500 };
      channel.start.publish(ctx);
      channel.asyncEnd.publish(ctx);
      pg.testDetach();
      expect(recorder.of("db.pool-wait")).toHaveLength(0);
    }
  });
});
