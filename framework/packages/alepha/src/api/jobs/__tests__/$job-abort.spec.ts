import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $hook, Alepha, AlephaError, TimeoutError, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import {
  QueueCodec,
  QueueProvider,
  queueWorkerOptions,
  WorkerProvider,
} from "alepha/queue";
import { describe, it } from "vitest";

import {
  $job,
  AlephaApiJobs,
  AlephaApiJobsQueue,
  jobConfig,
  jobExecutionEntity,
  JobProvider,
} from "../index.ts";

/**
 * An aborted run is an outcome, not a failure (#E85): a run the framework
 * aborts is never recorded `error`. `cancel()` leaves it `cancelled`; the drain
 * deadline at stop gives it back to be retried while the job has attempts
 * left, and leaves it `cancelled` otherwise (#Q6397). A timeout stays a
 * failure, recorded with its `TimeoutError` (#E87).
 */
describe("$job aborted runs", () => {
  const makeApp = () => {
    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with(AlephaApiJobs)
      .with(AlephaApiJobsQueue);
    alepha.store.mut(jobConfig, (c) => ({ ...c, drainTimeout: 50 }));
    return alepha;
  };

  const waitFor = async (predicate: () => Promise<boolean> | boolean) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("waitFor: condition not met");
  };

  /**
   * A handler that waits for its signal, then rethrows the abort, as any
   * consumer of the signal (`fetch`, a query) does.
   */
  const untilAborted = (signal: AbortSignal) =>
    new Promise<void>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });

  it("records a queue run with no attempt left, aborted at the drain deadline, as cancelled", async ({
    expect,
  }) => {
    const alepha = makeApp();
    const events: string[] = [];
    let attempts = 0;
    let statusAtCancel: string | undefined;

    class App {
      executions = $repository(jobExecutionEntity);
      slow = $job({
        name: "abort.slow",
        description: "A job under test.",
        schema: z.object({ v: z.integer() }),
        handler: async ({ signal }) => {
          attempts++;
          await untilAborted(signal);
        },
      });
      onCancel = $hook({
        on: "job:cancel",
        handler: async ({ executionId }) => {
          events.push("cancel");
          statusAtCancel = (await this.executions.findById(executionId))
            ?.status;
        },
      });
      onError = $hook({
        on: "job:error",
        handler: () => {
          events.push("error");
        },
      });
    }
    const app = alepha.inject(App);
    await alepha.start();

    const id = await app.slow.push({ v: 1 });
    await waitFor(
      async () => (await app.executions.findById(id))?.status === "running",
    );

    await alepha.stop();

    expect(events).toEqual(["cancel"]);
    expect(statusAtCancel).toBe("cancelled");
    expect(attempts).toBe(1);
  });

  /**
   * The row as the database has it once the job module's stop hook is over,
   * read before the ORM closes.
   */
  const makeInterruptedApp = (
    alepha: Alepha,
    handlers: Record<string, (signal: AbortSignal) => Promise<void>>,
    retry?: { retries: number; when?: (error: Error) => boolean },
  ) => {
    const events: string[] = [];
    const rows: Record<
      string,
      { status: string; error?: string; attempt: number }
    > = {};
    const attempts: Record<string, number> = {};
    const logs: string[] = [];
    let last = "";
    class App {
      executions = $repository(jobExecutionEntity);
      work = $job({
        name: "abort.interrupted",
        description: "A job under test.",
        schema: z.object({ kind: z.text() }),
        retry,
        handler: async ({ signal, payload, attempt }) => {
          attempts[payload.kind] = attempt;
          await handlers[payload.kind]!(signal);
        },
      });
      onCancel = $hook({
        on: "job:cancel",
        handler: () => void events.push("cancel"),
      });
      onError = $hook({
        on: "job:error",
        handler: () => void events.push("error"),
      });
      onSuccess = $hook({
        on: "job:success",
        handler: () => void events.push("success"),
      });
      onLog = $hook({
        on: "log:entry",
        handler: ({ entry }) => void logs.push(entry.message),
      });
      // After the jobs' stop hook, before the database's.
      onStop = $hook({
        on: "stop",
        priority: "first",
        after: alepha.inject(JobProvider),
        handler: async () => {
          last = "stop";
          for (const row of await this.executions.findMany({
            where: { jobName: { eq: "abort.interrupted" } },
          })) {
            rows[(row.payload as { kind: string }).kind] = {
              status: row.status,
              error: row.error,
              attempt: row.attempt,
            };
          }
        },
      });
    }
    const app = alepha.inject(App);
    return { app, events, rows, attempts, logs, last: () => last };
  };

  it("stops within its time on the default settings, with the outcome of a long run recorded", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with(AlephaApiJobs);
    const { app, events, rows, attempts, last } = makeInterruptedApp(
      alepha,
      {
        // Never looks at its signal, and outlives the stop.
        deaf: () => new Promise((resolve) => setTimeout(resolve, 12_000)),
      },
      { retries: 3 },
    );
    await alepha.start();
    await app.work.push({ kind: "deaf" });
    await waitFor(() => attempts.deaf === 1);

    await alepha.stop();

    expect(last()).toBe("stop");
    expect(rows.deaf?.status).toBe("scheduled");
    expect(rows.deaf?.error).toContain("job drain timeout reached");
    expect(events).toEqual([]);
  }, 20_000);

  it("stops within its time with a long queue message beside a long job", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with(AlephaOrmTestPostgres)
      .with(AlephaApiJobs)
      .with(AlephaApiJobsQueue);
    alepha.store.mut(queueWorkerOptions, (it) => ({ ...it, concurrency: 2 }));
    const { app, rows, attempts, last } = makeInterruptedApp(
      alepha,
      { deaf: () => new Promise((resolve) => setTimeout(resolve, 12_000)) },
      { retries: 3 },
    );
    const schema = z.object({ v: z.integer() });
    let message: AbortSignal | undefined;
    class Consumer {
      queue = alepha.inject(QueueProvider);
      codec = alepha.inject(QueueCodec);
      worker = alepha.inject(WorkerProvider);
      onStart = $hook({
        on: "start",
        handler: () => {
          this.worker.register({
            name: "beside",
            schema,
            provider: this.queue,
            // Never looks at its signal either.
            handler: async () => {
              message = alepha.context.signal;
              await new Promise((resolve) => setTimeout(resolve, 12_000));
            },
          });
        },
      });
      push = async () => {
        await this.queue.push("beside", this.codec.encode(schema, { v: 1 }));
        this.worker.wakeUp();
      };
    }
    const consumer = alepha.inject(Consumer);
    await alepha.start();
    await app.work.push({ kind: "deaf" });
    await consumer.push();
    await waitFor(() => attempts.deaf === 1 && message !== undefined);

    await alepha.stop();

    expect(last()).toBe("stop");
    expect(rows.deaf?.status).toBe("scheduled");
    expect(message?.aborted).toBe(true);
  }, 20_000);

  it("runs an interrupted job again at the next start, its `retry.when` not asked", async ({
    expect,
  }) => {
    // One file, two containers: the app, then the one that replaces it.
    const dir = await mkdtemp(join(tmpdir(), "alepha-job-abort-"));
    let asked = 0;
    let restarted = false;
    const boot = (sync: boolean) => {
      const alepha = Alepha.create({
        env: {
          DATABASE_URL: `sqlite://${join(dir, "app.db")}`,
          DATABASE_SYNC: sync,
        },
      }).with(AlephaApiJobs);
      alepha.store.mut(jobConfig, (c) => ({ ...c, drainTimeout: 50 }));
      return {
        alepha,
        ...makeInterruptedApp(
          alepha,
          {
            again: (signal) =>
              restarted ? Promise.resolve() : untilAborted(signal),
          },
          {
            retries: 1,
            when: () => {
              asked++;
              return false;
            },
          },
        ),
      };
    };

    const first = boot(true);
    await first.alepha.start();
    await first.app.work.push({ kind: "again" });
    await waitFor(() => first.attempts.again === 1);
    await first.alepha.stop();
    expect(first.rows.again?.status).toBe("scheduled");
    expect(first.events).toEqual([]);

    restarted = true;
    const second = boot(false);
    await second.alepha.start();
    await waitFor(() => second.events.length > 0);
    expect(second.events).toEqual(["success"]);
    expect(second.attempts.again).toBe(2);
    expect(asked).toBe(0);
    await second.alepha.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps the outcome of a handler that finishes on its signal", async ({
    expect,
  }) => {
    const alepha = makeApp();
    const { app, events, attempts } = makeInterruptedApp(
      alepha,
      { saves: (signal) => untilAborted(signal).catch(() => undefined) },
      { retries: 3 },
    );
    await alepha.start();
    await app.work.push({ kind: "saves" });
    await waitFor(() => attempts.saves === 1);
    await alepha.stop();

    expect(events).toEqual(["success"]);
  });

  describe("a claim still being written when the drain ends", () => {
    class SlowClaimJobProvider extends JobProvider {
      public claiming = 0;
      public claimMs = 0;
      protected override async claim(executionId: string) {
        this.claiming++;
        await new Promise((r) => setTimeout(r, this.claimMs));
        return await super.claim(executionId);
      }
    }
    const makeSlowApp = (
      drainTimeout: number,
      handlers: Parameters<typeof makeInterruptedApp>[1],
    ) => {
      const alepha = Alepha.create()
        .with({ provide: JobProvider, use: SlowClaimJobProvider })
        .with(AlephaOrmTestPostgres)
        .with(AlephaApiJobs)
        .with(AlephaApiJobsQueue);
      alepha.store.mut(jobConfig, (c) => ({ ...c, drainTimeout }));
      alepha.store.mut(queueWorkerOptions, (c) => ({ ...c, concurrency: 2 }));
      const jobs = alepha.inject(JobProvider) as SlowClaimJobProvider;
      return { alepha, jobs, ...makeInterruptedApp(alepha, handlers) };
    };

    it("gives the run back unstarted, its attempt not counted, when the time is up", async ({
      expect,
    }) => {
      const { alepha, jobs, app, rows, attempts, events } = makeSlowApp(50, {
        late: () => Promise.resolve(),
      });
      await alepha.start();
      jobs.claimMs = 300;
      const id = await app.work.push({ kind: "late" });
      await waitFor(() => jobs.claiming === 1);
      await alepha.stop();

      expect(id).toBeDefined();
      expect(attempts.late).toBeUndefined();
      expect(rows.late?.status).toBe("scheduled");
      expect(rows.late?.attempt).toBe(0);
      expect(events).toEqual([]);
    });

    it("waits for it when the other runs end first", async ({ expect }) => {
      let release = () => {};
      const { alepha, jobs, app, attempts, events } = makeSlowApp(3000, {
        first: () => new Promise<void>((resolve) => (release = resolve)),
        second: () => Promise.resolve(),
      });
      await alepha.start();
      await app.work.push({ kind: "first" });
      await waitFor(() => attempts.first === 1);
      jobs.claimMs = 300;
      await app.work.push({ kind: "second" });
      await waitFor(() => jobs.claiming === 2);
      const stopped = alepha.stop();
      release();
      await stopped;

      expect(attempts.second).toBe(1);
      expect(events).toEqual(["success", "success"]);
    });

    it("takes no message from the queue once stop began", async ({
      expect,
    }) => {
      let release = () => {};
      const { alepha, app, attempts, rows } = makeSlowApp(3000, {
        first: () => new Promise<void>((resolve) => (release = resolve)),
        next: () => Promise.resolve(),
      });
      alepha.store.mut(queueWorkerOptions, (c) => ({ ...c, concurrency: 1 }));
      await alepha.start();
      await app.work.push({ kind: "first" });
      await waitFor(() => attempts.first === 1);
      await app.work.push({ kind: "next" });
      const stopped = alepha.stop();
      await new Promise((r) => setTimeout(r, 50));
      release();
      await stopped;

      expect(attempts.next).toBeUndefined();
      expect(rows.next?.status).toBe("pending");
    });
  });

  it("shortens a drainTimeout stop() has no time for, and says so at start", async ({
    expect,
  }) => {
    const alepha = makeApp();
    alepha.store.mut(jobConfig, (c) => ({ ...c, drainTimeout: 30_000 }));
    const { logs } = makeInterruptedApp(alepha, {});
    await alepha.start();
    expect(logs.filter((it) => it.includes("drainTimeout"))).toEqual([
      "jobConfig.drainTimeout is 30000ms, but the app stops within 8000ms: in-flight jobs are given 5500ms",
    ]);
    await alepha.stop();

    const quiet = makeApp();
    quiet.store.mut(jobConfig, (c) => ({ ...c, drainTimeout: 5_000 }));
    const other = makeInterruptedApp(quiet, {});
    await quiet.start();
    expect(other.logs.filter((it) => it.includes("drainTimeout"))).toEqual([]);
    await quiet.stop();
  });

  it("records a cron tick aborted at the drain deadline as cancelled", async ({
    expect,
  }) => {
    const alepha = makeApp();
    const events: string[] = [];
    let row: { status: string } | undefined;
    let started = false;

    class App {
      executions = $repository(jobExecutionEntity);
      tick = $job({
        name: "abort.tick",
        description: "A job under test.",
        cron: "0 0 * * *",
        handler: async ({ signal }) => {
          started = true;
          await untilAborted(signal);
        },
      });
      onCancel = $hook({
        on: "job:cancel",
        handler: async () => {
          events.push("cancel");
          const rows = await this.executions.findMany({
            where: { jobName: { eq: "abort.tick" } },
          });
          row = rows[0];
        },
      });
      onError = $hook({
        on: "job:error",
        handler: () => {
          events.push("error");
        },
      });
    }
    const app = alepha.inject(App);
    await alepha.start();

    const run = app.tick.trigger();
    await waitFor(() => started);
    await alepha.stop();
    await run;

    expect(events).toEqual(["cancel"]);
    expect(row?.status).toBe("cancelled");
  });

  it("aborts a cancelled run with an AbortedError naming the cancellation", async ({
    expect,
  }) => {
    const alepha = makeApp();
    let reason: unknown;

    class App {
      executions = $repository(jobExecutionEntity);
      slow = $job({
        name: "abort.cancel",
        description: "A job under test.",
        schema: z.object({ v: z.integer() }),
        handler: async ({ signal }) => {
          try {
            await untilAborted(signal);
          } catch (error) {
            reason = error;
            throw error;
          }
        },
      });
    }
    const app = alepha.inject(App);
    await alepha.start();

    const id = await app.slow.push({ v: 1 });
    await waitFor(
      async () => (await app.executions.findById(id))?.status === "running",
    );
    await app.slow.cancel(id);
    await waitFor(() => reason !== undefined);

    expect(alepha.context.isAbortError(reason)).toBe(true);
    expect((reason as Error).message).toContain(`${id} cancelled`);
  });

  /**
   * `cancel()` writes the row before the handler has ended, so the run itself
   * has to leave its logs there, however its handler ends (#Q6431).
   */
  describe("keeps the logs of a run stopped by cancel()", () => {
    const endings = {
      throws: () => {
        throw new AlephaError("handler threw");
      },
      returns: () => {},
      reschedules: (reschedule: () => void) => reschedule(),
    } as const;

    for (const [ending, end] of Object.entries(endings)) {
      it(`when its handler ${ending}`, async ({ expect }) => {
        const alepha = makeApp();
        let ended = false;

        class App {
          log = $logger();
          executions = $repository(jobExecutionEntity);
          onEnd = $hook({
            on: "job:end",
            handler: () => {
              ended = true;
            },
          });
          slow = $job({
            name: "abort.cancel-logs",
            description: "A job under test.",
            schema: z.object({ v: z.integer() }),
            handler: async ({ signal, reschedule }) => {
              this.log.info("before the cancel");
              await untilAborted(signal).catch(() => {});
              this.log.info("after the cancel");
              end(() => reschedule({ delay: [1, "hour"] }));
            },
          });
        }
        const app = alepha.inject(App);
        await alepha.start();

        const id = await app.slow.push({ v: 1 });
        await waitFor(
          async () => (await app.executions.findById(id))?.status === "running",
        );
        await app.slow.cancel(id, { cancelledByName: "test" });
        await waitFor(() => ended);

        const row = await app.executions.findById(id);
        expect(row?.status).toBe("cancelled");
        expect(row?.cancelledByName).toBe("test");
        const messages = row?.logs?.map((entry) => entry.message) ?? [];
        expect(messages).toContain("before the cancel");
        expect(messages).toContain("after the cancel");
      });
    }

    it("but never on a row another claim holds", async ({ expect }) => {
      const alepha = makeApp();
      let ended = false;

      class App {
        log = $logger();
        executions = $repository(jobExecutionEntity);
        onEnd = $hook({
          on: "job:end",
          handler: () => {
            ended = true;
          },
        });
        slow = $job({
          name: "abort.cancel-logs-fenced",
          description: "A job under test.",
          schema: z.object({ v: z.integer() }),
          handler: async ({ signal, executionId }) => {
            this.log.info("from the stale run");
            await untilAborted(signal).catch(() => {});
            // Another attempt took the row since, and was cancelled too.
            await this.executions.updateById(executionId, { attempt: 2 });
            throw signal.reason;
          },
        });
      }
      const app = alepha.inject(App);
      await alepha.start();

      const id = await app.slow.push({ v: 1 });
      await waitFor(
        async () => (await app.executions.findById(id))?.status === "running",
      );
      await app.slow.cancel(id);
      await waitFor(() => ended);

      const row = await app.executions.findById(id);
      expect(row?.status).toBe("cancelled");
      expect(row?.logs ?? null).toBeNull();
    });
  });

  it("keeps a timed-out run a failure, with a reason naming the timeout", async ({
    expect,
  }) => {
    const alepha = makeApp();
    class App {
      executions = $repository(jobExecutionEntity);
      slow = $job({
        name: "abort.timeout",
        description: "A job under test.",
        cron: "0 0 * * *",
        timeout: [20, "milliseconds"],
        handler: async ({ signal }) => {
          await untilAborted(signal);
        },
      });
    }
    const app = alepha.inject(App);
    await alepha.start();

    await app.slow.trigger();

    const rows = await app.executions.findMany({
      where: { jobName: { eq: "abort.timeout" } },
    });
    expect(rows[0]?.status).toBe("error");
    expect(rows[0]?.error).toBe("Timed out after 20 ms");
  });

  it("fires the timeout under travel(), and records the TimeoutError even when the handler ignores its signal", async ({
    expect,
  }) => {
    const alepha = makeApp();
    let started: () => void = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let reason: unknown;
    let failure: unknown;

    class App {
      dt = alepha.inject(DateTimeProvider);
      executions = $repository(jobExecutionEntity);
      slow = $job({
        name: "abort.travel",
        description: "A job under test.",
        cron: "0 0 * * *",
        timeout: [1, "minutes"],
        handler: async ({ signal }) => {
          signal.addEventListener("abort", () => {
            reason = signal.reason;
          });
          started();
          // Ignores its signal: the run still ends at the deadline.
          await this.dt.wait([1, "hours"]);
        },
      });
      onError = $hook({
        on: "job:error",
        handler: ({ error }) => {
          failure = error;
        },
      });
    }
    const app = alepha.inject(App);
    await alepha.start();
    const time = alepha.inject(DateTimeProvider);
    time.pause();

    const run = app.slow.trigger();
    await running;
    await time.travel([1, "minutes"]);
    await run;

    expect(reason).toBeInstanceOf(TimeoutError);
    expect(failure).toBeInstanceOf(TimeoutError);
    const rows = await app.executions.findMany({
      where: { jobName: { eq: "abort.travel" } },
    });
    expect(rows[0]?.status).toBe("error");
    expect(rows[0]?.error).toBe("Timed out after 60 s");
  });
});
