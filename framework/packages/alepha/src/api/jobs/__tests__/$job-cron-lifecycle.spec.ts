import { $hook, Alepha, AlephaError } from "alepha";
import { type DateTime, DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  DatabaseProvider,
  NodeSqliteProvider,
  PostgresProvider,
} from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { describe, it } from "vitest";

import {
  $job,
  AlephaApiJobs,
  JobProvider,
  type JobRuntimeRegistration,
  jobExecutionEntity,
} from "../index.ts";

describe("$job cron lifecycle", () => {
  it("does not fire a cron job before an async database onStart completes even when CronProvider is injected first", async ({
    expect,
  }) => {
    let releaseConnect!: () => void;
    const connectGate = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });
    let connectEntered!: () => void;
    const onConnectEntered = new Promise<void>((resolve) => {
      connectEntered = resolve;
    });

    class SlowSqliteProvider extends NodeSqliteProvider {
      public override async connect(): Promise<void> {
        connectEntered();
        await connectGate;
        await super.connect();
      }
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with({ provide: DatabaseProvider, use: SlowSqliteProvider })
      .with(AlephaApiJobs);

    // Inject CronProvider before the app / database provider to mirror
    // JobProvider's DI order.
    alepha.inject(CronProvider);
    const dt = alepha.inject(DateTimeProvider);
    dt.pause();

    let runs = 0;
    const errors: unknown[] = [];

    class App {
      executions = $repository(jobExecutionEntity);
      tick = $job({
        name: "lifecycle.tick",
        description: "A cron job that reads the database.",
        cron: "* * * * *",
        handler: async () => {
          await this.executions.findMany({ limit: 1 });
          runs++;
        },
      });
      onError = $hook({
        on: "job:error",
        handler: ({ error }) => {
          errors.push(error);
        },
      });
    }

    alepha.inject(App);

    const starting = alepha.start();
    await onConnectEntered;

    // Cross two minute boundaries while the database driver is still connecting.
    await dt.travel([2, "minute"]);
    expect(runs).toBe(0);
    expect(errors).toEqual([]);

    // Finish connecting; CronProvider.start ("last") now arms timers.
    releaseConnect();
    await starting;

    await dt.travel([2, "minute"]);
    expect(runs).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);

    await alepha.stop();
  });

  it("does not invoke the cron handler when alepha.stop() runs during claimCronInstant", async ({
    expect,
  }) => {
    let releaseClaim!: () => void;
    const claimGate = new Promise<void>((resolve) => {
      releaseClaim = resolve;
    });
    let claimEntered!: () => void;
    const onClaimEntered = new Promise<void>((resolve) => {
      claimEntered = resolve;
    });

    const events: string[] = [];

    class TrackingSqliteProvider extends NodeSqliteProvider {
      protected readonly onStop = $hook({
        on: "stop",
        priority: "last",
        handler: async () => {
          await this.close();
        },
      });

      public override async close(): Promise<void> {
        events.push("db:close");
        await super.close();
      }
    }

    class GatedClaimJobProvider extends JobProvider {
      public testRunCron = this.runCron.bind(this);

      protected override async claimCronInstant(
        registration: JobRuntimeRegistration,
        instant: DateTime,
      ): Promise<boolean> {
        events.push("claim:begin");
        claimEntered();
        await claimGate;
        const result = await super.claimCronInstant(registration, instant);
        events.push("claim:end");
        return result;
      }
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with({ provide: DatabaseProvider, use: TrackingSqliteProvider })
      .with({ provide: JobProvider, use: GatedClaimJobProvider })
      .with(AlephaApiJobs);

    const dt = alepha.inject(DateTimeProvider);
    dt.pause();

    let handlerCalls = 0;

    class App {
      tick = $job({
        name: "lifecycle.claim-stop",
        description: "Cron job interrupted during claim.",
        cron: "* * * * *",
        handler: async () => {
          handlerCalls++;
        },
      });
    }

    alepha.inject(App);
    await alepha.start();

    const jobs = alepha.inject(GatedClaimJobProvider);
    const tickRun = jobs.testRunCron(
      "lifecycle.claim-stop",
      dt.of("2026-01-01T00:01:00.000Z"),
    );

    await onClaimEntered;

    // Begin shutdown while claimCronInstant is still awaiting.
    const stopping = alepha.stop();
    await Promise.resolve();
    expect(events).toEqual(["claim:begin"]);

    // Release the claim; runCronLocked must see this.stopping and bail out
    // before acquireCronLock or executeInline, and DB closes only after.
    releaseClaim();
    await Promise.all([stopping, tickRun]);

    expect(handlerCalls).toBe(0);
    expect(events).toEqual(["claim:begin", "claim:end", "db:close"]);
  });

  it("does not invoke the cron handler when alepha.stop() runs during acquireCronLock and releases the lock", async ({
    expect,
  }) => {
    let releaseLockAcquire!: () => void;
    const lockGate = new Promise<void>((resolve) => {
      releaseLockAcquire = resolve;
    });
    let lockEntered!: () => void;
    const onLockEntered = new Promise<void>((resolve) => {
      lockEntered = resolve;
    });

    const events: string[] = [];

    class GatedLockJobProvider extends JobProvider {
      public testRunCron = this.runCron.bind(this);

      protected override async acquireCronLock(
        registration: JobRuntimeRegistration,
      ): Promise<boolean> {
        events.push("lock:acquire:begin");
        lockEntered();
        await lockGate;
        const ok = await super.acquireCronLock(registration);
        events.push("lock:acquire:end");
        return ok;
      }

      protected override async releaseCronLock(
        registration: JobRuntimeRegistration,
      ): Promise<void> {
        await super.releaseCronLock(registration);
        events.push("lock:release");
      }
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with({ provide: JobProvider, use: GatedLockJobProvider })
      .with(AlephaApiJobs);

    const dt = alepha.inject(DateTimeProvider);
    dt.pause();

    let handlerCalls = 0;

    class App {
      tick = $job({
        name: "lifecycle.lock-stop",
        description: "Cron job interrupted during lock acquisition.",
        cron: "* * * * *",
        handler: async () => {
          handlerCalls++;
        },
      });
    }

    alepha.inject(App);
    await alepha.start();

    const jobs = alepha.inject(GatedLockJobProvider);
    const tickRun = jobs.testRunCron(
      "lifecycle.lock-stop",
      dt.of("2026-01-01T00:02:00.000Z"),
    );

    await onLockEntered;

    const stopping = alepha.stop();
    await Promise.resolve();

    releaseLockAcquire();
    await Promise.all([stopping, tickRun]);

    expect(handlerCalls).toBe(0);
    expect(events).toEqual([
      "lock:acquire:begin",
      "lock:acquire:end",
      "lock:release",
    ]);
  });

  it("closes PostgresProvider after first and normal stop hooks drain", async ({
    expect,
  }) => {
    const order: string[] = [];

    class StubPostgresProvider extends PostgresProvider {
      public override get db(): any {
        throw new AlephaError("Database not initialized");
      }

      public override async connect(): Promise<void> {
        order.push("postgres:connect");
      }

      public override async close(): Promise<void> {
        order.push("postgres:close");
      }

      protected override async generateTestSchema(): Promise<void> {}
      protected override async dropTestSchema(): Promise<void> {}
      protected override async migrateUnderLock(): Promise<void> {}
    }

    class AppStopObserver {
      onFirstStop = $hook({
        on: "stop",
        priority: "first",
        handler: () => {
          order.push("stop:first");
        },
      });

      onNormalStop = $hook({
        on: "stop",
        handler: () => {
          order.push("stop:normal");
        },
      });
    }

    const alepha = Alepha.create();
    // Register PostgresProvider BEFORE AppStopObserver so registration order
    // alone would have closed Postgres first.
    alepha.inject(StubPostgresProvider);
    alepha.inject(AppStopObserver);

    await alepha.start();
    await alepha.stop();

    expect(order).toEqual([
      "postgres:connect",
      "stop:first",
      "stop:normal",
      "postgres:close",
    ]);
  });

  it("drains a CronProvider-triggered $job cleanly without leaking aborted tick signal into hooks or DB bookkeeping", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with({
        provide: DatabaseProvider,
        use: NodeSqliteProvider,
      })
      .with(AlephaApiJobs);

    let enteredHandler!: () => void;
    const onHandlerEntered = new Promise<void>((r) => {
      enteredHandler = r;
    });
    let releaseHandler!: () => void;
    const handlerGate = new Promise<void>((r) => {
      releaseHandler = r;
    });

    const hookSignals: Record<string, AbortSignal> = {};
    let dbRowsInSuccessHook = -1;

    class App {
      executions = $repository(jobExecutionEntity);

      tick = $job({
        name: "lifecycle.cron-drain-signal",
        description: "Cron job running when stop() aborts CronProvider.",
        cron: "* * * * * *",
        handler: async () => {
          enteredHandler();
          await handlerGate;
        },
      });

      onSuccess = $hook({
        on: "job:success",
        handler: async ({ name }) => {
          if (name !== "lifecycle.cron-drain-signal") return;
          hookSignals.success = alepha.context.signal;
          const rows = await this.executions.findMany({
            where: { jobName: { eq: "lifecycle.cron-drain-signal" } },
          });
          dbRowsInSuccessHook = rows.length;
        },
      });

      onEnd = $hook({
        on: "job:end",
        handler: ({ name }) => {
          if (name !== "lifecycle.cron-drain-signal") return;
          hookSignals.end = alepha.context.signal;
        },
      });
    }

    alepha.inject(App);
    await alepha.start();

    await onHandlerEntered;

    // CronProvider.stop (priority "first") aborts cron.tick.signal before
    // JobProvider.onStop finishes draining the in-flight run.
    const stopping = alepha.stop();
    await Promise.resolve();

    releaseHandler();
    await stopping;

    expect(hookSignals.success).toBe(alepha.context.appSignal);
    expect(hookSignals.end).toBe(alepha.context.appSignal);
    expect(dbRowsInSuccessHook).toBe(1);
  }, 5000);
});
