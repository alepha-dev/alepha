import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  AlephaOrmTestPostgres,
  DatabaseProvider,
  NodePostgresProvider,
  sql,
} from "alepha/orm";
import { describe, it, onTestFinished } from "vitest";

import {
  $job,
  AlephaApiJobs,
  JobProvider,
  jobCronClaimEntity,
} from "../index.ts";

class TestJobProvider extends JobProvider {
  public testClaim = this.claimCronInstant.bind(this);
  public testTrimCronClaims = this.trimCronClaims.bind(this);
}

class App {
  claims = $repository(jobCronClaimEntity);
  tick = $job({
    name: "app.tick",
    description: "A job under test.",
    cron: "0 0 * * *",
    handler: async () => {},
  });
}

const boot = async (driver: "postgres" | "sqlite" = "postgres") => {
  const base =
    driver === "sqlite"
      ? Alepha.create({ env: { DATABASE_URL: "sqlite://:memory:" } })
      : Alepha.create().with(AlephaOrmTestPostgres);
  const alepha = base
    .with({ provide: JobProvider, use: TestJobProvider })
    .with(AlephaApiJobs);
  alepha.inject(DateTimeProvider).pause();
  const app = alepha.inject(App);
  await alepha.start();
  const jobs = alepha.inject(TestJobProvider);
  const registration = jobs.getRegisteredJobs().get("app.tick")!;
  return { alepha, app, jobs, registration };
};

describe("$job cron claims", () => {
  it("claims an instant once, in the database, and the next instant again", async ({
    expect,
  }) => {
    const { alepha, app, jobs, registration } = await boot();
    const dt = alepha.inject(DateTimeProvider);
    const instant = dt.of("2026-01-01T00:00:00.000Z");

    expect(await jobs.testClaim(registration, instant)).toBe(true);
    expect(await jobs.testClaim(registration, instant)).toBe(false);
    expect(
      await jobs.testClaim(registration, dt.of("2026-01-02T00:00:00.000Z")),
    ).toBe(true);

    const rows = await app.claims.findMany({
      where: { jobName: { eq: "app.tick" } },
    });
    expect(rows.map((r) => r.id).sort()).toEqual([
      "app.tick@2026-01-01T00:00:00.000Z",
      "app.tick@2026-01-02T00:00:00.000Z",
    ]);
  });

  it("lets one of two replicas claim a tick, and the other stands down without a database error (#Q6388)", async ({
    expect,
  }) => {
    const schema = `test_alepha_claims_${crypto.randomUUID().slice(0, 8)}`;
    // Both containers on one schema, as two replicas of one deploy are.
    class SharedSchemaProvider extends NodePostgresProvider {
      protected override schemaForTesting = schema;
    }
    const inserts = { sent: 0, accepted: 0 };
    const boot = async (sync: boolean) => {
      const alepha = Alepha.create({ env: { DATABASE_SYNC: sync } })
        .with({ provide: DatabaseProvider, use: SharedSchemaProvider })
        .with(AlephaOrmTestPostgres)
        .with({ provide: JobProvider, use: TestJobProvider })
        .with(AlephaApiJobs);
      alepha.inject(App);
      // `after` only comes once the database took the statement: a refused
      // insert is one Postgres writes to its log as an error.
      alepha.events.on("repository:create:before", (event) => {
        if (event.tableName === "job_cron_claims") inserts.sent++;
      });
      alepha.events.on("repository:create:after", (event) => {
        if (event.tableName === "job_cron_claims") inserts.accepted++;
      });
      await alepha.start();
      onTestFinished(() => alepha.stop());
      const jobs = alepha.inject(TestJobProvider);
      const registration = jobs.getRegisteredJobs().get("app.tick")!;
      const dt = alepha.inject(DateTimeProvider);
      return (iso: string) => jobs.testClaim(registration, dt.of(iso));
    };
    // The second finds the schema the first one pushed.
    const first = await boot(true);
    const second = await boot(false);

    for (let day = 1; day <= 5; day++) {
      const instant = `2026-01-0${day}T00:00:00.000Z`;
      const claims = await Promise.all([first(instant), second(instant)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await first(instant)).toBe(false);
    }
    expect(inserts).toEqual({ sent: 15, accepted: 15 });
  });

  for (const driver of ["postgres", "sqlite"] as const) {
    it(`runs the tick when the claim fails for another reason (${driver})`, async ({
      expect,
    }) => {
      const { alepha, app, jobs, registration } = await boot(driver);
      const instant = alepha
        .inject(DateTimeProvider)
        .of("2026-01-01T00:00:00.000Z");
      await alepha
        .inject(DatabaseProvider)
        .execute(sql`DROP TABLE ${app.claims.table}`);

      expect(await jobs.testClaim(registration, instant)).toBe(true);
      expect(await jobs.testClaim(registration, instant)).toBe(true);
    });

    it(`trims claims more than a day old and keeps recent ones (${driver})`, async ({
      expect,
    }) => {
      const { alepha, app, jobs, registration } = await boot(driver);
      const dt = alepha.inject(DateTimeProvider);
      const recent = dt.now().subtract(1, "hour");

      await jobs.testClaim(registration, dt.now().subtract(2, "day"));
      await jobs.testClaim(registration, recent);

      await jobs.testTrimCronClaims();

      const rows = await app.claims.findMany({
        where: { jobName: { eq: "app.tick" } },
      });
      expect(rows.map((r) => r.id)).toEqual([
        `app.tick@${recent.toISOString()}`,
      ]);
    });
  }
});
