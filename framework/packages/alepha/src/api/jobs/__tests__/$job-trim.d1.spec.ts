import { Alepha, AlephaError, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { MemoryDestinationProvider } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  BunSqliteProvider,
  nodeSqliteOptions,
} from "alepha/orm";
import { describe, it } from "vitest";

import {
  $job,
  AlephaApiJobs,
  JobProvider,
  jobExecutionEntity,
} from "../index.ts";

/**
 * SQLite that refuses a statement binding more than 100 values, which is
 * what Cloudflare D1 does (`too many SQL variables`). Counts the refusals, so
 * a spec can tell a trim that never tried from one that stayed under.
 */
class D1CeilingProvider extends BunSqliteProvider {
  public override readonly maxBoundParameters = 100;

  public refused = 0;

  public override async connect(): Promise<void> {
    await super.connect();
    // Drizzle's `bun:sqlite` driver prepares through `query`.
    const database = this.sqlite as unknown as {
      query: (text: string) => unknown;
    };
    const query = database.query.bind(database);
    database.query = (text: string) => {
      const bound = text.split("?").length - 1;
      if (bound > this.maxBoundParameters) {
        this.refused += 1;
        throw new AlephaError(`too many SQL variables (${bound})`);
      }
      return query(text);
    };
  }
}

class TestJobProvider extends JobProvider {
  public testTrimRingBuffers = this.trimRingBuffers.bind(this);
  public get testTrimChunkSize(): number {
    return this.trimChunkSize;
  }
}

class TrimApp {
  executions = $repository(jobExecutionEntity);

  counted = $job({
    name: "trim-d1.counted",
    description: "A job keeping its last five successes.",
    schema: z.object({ v: z.integer() }),
    retention: { ok: { last: 5 } },
    handler: async () => {},
  });

  aged = $job({
    name: "trim-d1.aged",
    description: "A job keeping a day of successes.",
    schema: z.object({ v: z.integer() }),
    retention: { ok: { days: 1 } },
    handler: async () => {},
  });
}

const boot = async () => {
  const alepha = Alepha.create()
    .with({ provide: DatabaseProvider, use: D1CeilingProvider })
    .with({ provide: JobProvider, use: TestJobProvider })
    .with(AlephaApiJobs);
  alepha.store.mut(nodeSqliteOptions, (old) => ({
    ...old,
    path: "sqlite://:memory:",
  }));
  // Paused so no cron arms a timer against the wall clock.
  alepha.inject(DateTimeProvider).pause();
  const app = alepha.with(TrimApp).inject(TrimApp);
  await alepha.start();
  return {
    alepha,
    app,
    jobs: alepha.inject(JobProvider) as TestJobProvider,
    database: alepha.inject(DatabaseProvider) as D1CeilingProvider,
    logs: alepha.inject(MemoryDestinationProvider),
  };
};

const rows = (
  count: number,
  row: (i: number) => { jobName: string; at: string },
) =>
  Array.from({ length: count }, (_, i) => {
    const { jobName, at } = row(i);
    return {
      jobName,
      status: "ok" as const,
      maxAttempts: 1,
      createdAt: at,
      updatedAt: at,
      completedAt: at,
    };
  });

describe("$job trim on D1's 100-parameter ceiling", () => {
  it("chunks ids by 90 on D1", async ({ expect }) => {
    const { jobs } = await boot();
    expect(jobs.testTrimChunkSize).toBe(90);
  });

  it("trims more than 100 rows past a job's last, and past its days", async ({
    expect,
  }) => {
    const { alepha, app, jobs, database, logs } = await boot();
    const now = alepha.inject(DateTimeProvider).now();

    await app.executions.createMany(
      rows(250, (i) => ({
        jobName: "trim-d1.counted",
        at: now.subtract(i, "minute").toISOString(),
      })),
    );
    await app.executions.createMany(
      rows(240, (i) => ({
        jobName: "trim-d1.aged",
        at: now.subtract(48 + i, "hour").toISOString(),
      })),
    );
    await app.executions.createMany(
      rows(3, (i) => ({
        jobName: "trim-d1.aged",
        at: now.subtract(i + 1, "hour").toISOString(),
      })),
    );

    await jobs.testTrimRingBuffers();

    const counted = await app.executions.findMany({
      where: { jobName: { eq: "trim-d1.counted" } },
      columns: ["id"],
    });
    expect(counted).toHaveLength(5);
    const aged = await app.executions.findMany({
      where: { jobName: { eq: "trim-d1.aged" } },
      columns: ["id"],
    });
    expect(aged).toHaveLength(3);
    expect(database.refused).toBe(0);
    expect(logs.wasLogged(/Failed to (trim|purge)/)).toBe(false);
  });

  it("purges rows under more than 100 unregistered names", async ({
    expect,
  }) => {
    const { alepha, app, jobs, database, logs } = await boot();
    const now = alepha.inject(DateTimeProvider).now().toISOString();

    await app.executions.createMany(
      rows(260, (i) => ({ jobName: `trim-d1.gone-${i % 130}`, at: now })),
    );

    await jobs.testTrimRingBuffers();

    const left = await app.executions.findMany({
      where: { jobName: { like: "trim-d1.gone-%" } },
      columns: ["id"],
    });
    expect(left).toHaveLength(0);
    expect(database.refused).toBe(0);
    expect(logs.wasLogged(/Failed to (trim|purge)/)).toBe(false);
  });
});
