import {
  $inject,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import {
  $job,
  AlephaApiJobs,
  JobProvider,
  jobRulesOptions,
} from "alepha/api/jobs";
import { AlephaOrm } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { describe, it } from "vitest";

class FakeClockRules extends RuntimeRulesProvider {
  public clockMs = 100_000;

  public override now(): number {
    return this.clockMs;
  }
}

/**
 * Registers the crons and never ticks them (#Q6221). A started app really runs
 * its scheduler, so a minute turning during a test would run the handler once
 * more, beside the test's own `trigger()`.
 */
class SilentCronProvider extends CronProvider {
  protected override run(): void {}
}

describe("job.overrun", () => {
  it("fires when an inline cron $job exceeds its cron interval on a VPS", async ({
    expect,
  }) => {
    class Jobs {
      clock = $inject(RuntimeRulesProvider) as FakeClockRules;

      slow = $job({
        name: "billing.reconcile",
        description: "Reconciles invoices every minute.",
        cron: "* * * * *", // 60s interval
        handler: async () => {
          this.clock.clockMs += 75_000; // 125% of 60s interval
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "development",
        APP_SECRET: "test-secret-for-job-overrun-spec",
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: CronProvider, use: SilentCronProvider });
    alepha.with(AlephaOrm);
    alepha.with(AlephaApiJobs);
    alepha.with(Jobs);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const jobs = alepha.inject(Jobs);

    await alepha.start();
    try {
      await jobs.slow.trigger();
      const violations = recorder.of("job.overrun");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(125);
      expect(violations[0]?.unit).toBe("%");
      expect(violations[0]?.route).toBe("billing.reconcile");
      expect(violations[0]?.context?.durationMs).toBe(75_000);
      expect(violations[0]?.context?.intervalMs).toBe(60_000);
    } finally {
      await alepha.stop();
    }
  });

  it("fires for retry-enabled cron $job executions that overrun their cron interval", async ({
    expect,
  }) => {
    let handlerDone!: () => void;
    const ran = new Promise<void>((resolve) => {
      handlerDone = resolve;
    });

    class Jobs {
      clock = $inject(RuntimeRulesProvider) as FakeClockRules;

      retried = $job({
        name: "billing.sync-invoices",
        description: "Syncs invoices with retry enabled.",
        cron: "* * * * *", // 60s interval
        retry: { retries: 2 },
        handler: async () => {
          this.clock.clockMs += 90_000; // 150% of 60s interval
          handlerDone();
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "development",
        APP_SECRET: "test-secret-for-job-overrun-spec",
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
    alepha.with({ provide: CronProvider, use: SilentCronProvider });
    alepha.with(AlephaOrm);
    alepha.with(AlephaApiJobs);
    alepha.with(Jobs);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const jobs = alepha.inject(Jobs);

    await alepha.start();
    try {
      await jobs.retried.trigger();
      await ran;
      // Allow traceRun's finally block to settle after handler resolves.
      await new Promise((r) => setTimeout(r, 20));
      const violations = recorder.of("job.overrun");
      expect(violations).toHaveLength(1);
      expect(violations[0]?.measured).toBe(150);
      expect(violations[0]?.route).toBe("billing.sync-invoices");
    } finally {
      await alepha.stop();
    }
  });

  it("fires immediately when CronProvider or JobProvider skips an overlapping run and honors $job.rules opt-out", async ({
    expect,
  }) => {
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    class Jobs {
      overlapping = $job({
        name: "reports.build",
        description: "Builds hourly reports.",
        cron: "0 * * * *",
        handler: async () => {
          await firstBlocked;
        },
      });

      optedOut = $job({
        name: "reports.slow-backfill",
        description: "Runs slow backfill.",
        cron: "* * * * *",
        rules: {
          "job.overrun": {
            enabled: false,
            reason: "Intentional long-running backfill",
          },
        },
        handler: async () => {
          await firstBlocked;
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "development",
        APP_SECRET: "test-secret-for-job-overrun-spec",
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
      },
    });
    alepha.with({ provide: CronProvider, use: SilentCronProvider });
    alepha.with(AlephaOrm);
    alepha.with(AlephaApiJobs);
    alepha.with(Jobs);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    const jobs = alepha.inject(Jobs);
    const cron = alepha.inject(CronProvider);

    await alepha.start();
    try {
      const first = jobs.overlapping.trigger();
      const firstOptedOut = jobs.optedOut.trigger();
      // Let both enter execution.
      await new Promise((r) => setTimeout(r, 20));

      // Trigger overlapping runs via JobProvider (runningCrons) and CronProvider (cron:overlap).
      await jobs.overlapping.trigger();
      await jobs.optedOut.trigger();
      await cron.trigger("reports.build");

      releaseFirst();
      await Promise.all([first, firstOptedOut]);

      const violations = recorder.of("job.overrun");
      expect(violations.length).toBeGreaterThanOrEqual(1);
      expect(violations.every((v) => v.route === "reports.build")).toBe(true);
      expect(violations.some((v) => v.context?.overlap === true)).toBe(true);
    } finally {
      await alepha.stop();
    }
  });

  it("no-ops cleanly on serverless and under NODE_ENV=test", async ({
    expect,
  }) => {
    for (const env of [
      {
        NODE_ENV: "development",
        APP_SECRET: "test-secret-for-job-overrun-spec",
        LOG_LEVEL: "error",
        ALEPHA_SERVERLESS: "true",
        DATABASE_URL: ":memory:",
      },
      { NODE_ENV: "test", LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    ]) {
      class Jobs {
        clock = $inject(RuntimeRulesProvider) as FakeClockRules;

        slow = $job({
          name: "maintenance.sweep",
          description: "Sweeps stale data.",
          cron: "* * * * *",
          handler: async () => {
            this.clock.clockMs += 120_000;
          },
        });
      }

      const alepha = Alepha.create({ env });
      alepha.with({ provide: RuntimeRulesProvider, use: FakeClockRules });
      alepha.with({ provide: CronProvider, use: SilentCronProvider });
      alepha.with(AlephaOrm);
      alepha.with(AlephaApiJobs);
      alepha.with(Jobs);
      const recorder = alepha.inject(RuntimeViolationRecorder);
      const jobs = alepha.inject(Jobs);
      alepha.store.get(jobRulesOptions);
      alepha.inject(JobProvider);

      await alepha.start();
      try {
        await jobs.slow.trigger();
        expect(recorder.of("job.overrun")).toHaveLength(0);
      } finally {
        await alepha.stop();
      }
    }
  });
});
