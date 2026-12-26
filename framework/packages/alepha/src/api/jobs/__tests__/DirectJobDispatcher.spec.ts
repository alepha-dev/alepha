import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import { DirectJobDispatcher } from "../providers/DirectJobDispatcher.ts";
import { JobProvider } from "../providers/JobProvider.ts";
import { jobConfig } from "../schemas/jobConfigAtom.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Counts how many executions are in flight at once, which is the only thing
 * this dispatcher's bound is about.
 */
class ConcurrencyProbe {
  public inFlight = 0;
  public peak = 0;
  public completed: string[] = [];

  async run(executionId: string): Promise<void> {
    this.inFlight++;
    this.peak = Math.max(this.peak, this.inFlight);
    await sleep(5);
    this.inFlight--;
    this.completed.push(executionId);
  }
}

/**
 * Substituting the whole `JobProvider` keeps this a unit test of the
 * dispatcher: no database, no outbox, no sweep, just "how many handlers did
 * it start at once".
 */
const dispatcherWith = (probe: ConcurrencyProbe, maxConcurrency: number) => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "silent", DATABASE_URL: "sqlite://:memory:" },
  });
  alepha.with({
    provide: JobProvider,
    use: class extends JobProvider {
      processExecution = async (_jobName: string, executionId: string) => {
        await probe.run(executionId);
      };
    },
  });
  alepha.store.set(jobConfig, {
    ...alepha.store.get(jobConfig),
    directMaxConcurrency: maxConcurrency,
  });
  return { alepha, dispatcher: alepha.inject(DirectJobDispatcher) };
};

/**
 * Wait for every dispatched execution to have run.
 */
const drained = async (probe: ConcurrencyProbe, expected: number) => {
  for (let i = 0; i < 200 && probe.completed.length < expected; i++) {
    await sleep(10);
  }
};

describe("DirectJobDispatcher", () => {
  it("never runs more executions at once than the configured cap", async () => {
    const probe = new ConcurrencyProbe();
    const { alepha, dispatcher } = dispatcherWith(probe, 3);
    await alepha.start();

    // The shape that used to take the database pool down: one pushMany of
    // many rows, dispatched back to back with nothing in between.
    for (let i = 0; i < 25; i++) {
      await dispatcher.dispatch("notify", `exec-${i}`);
    }

    await drained(probe, 25);

    expect(probe.completed).toHaveLength(25);
    expect(probe.peak).toBeLessThanOrEqual(3);
    // Guards the opposite failure: a cap of 1 would also satisfy the bound
    // while serialising everything and making a blast take 25x longer.
    expect(probe.peak).toBeGreaterThan(1);
  });

  it("picks up a dispatch that arrives while the queue is draining", async () => {
    const probe = new ConcurrencyProbe();
    const { alepha, dispatcher } = dispatcherWith(probe, 2);
    await alepha.start();

    await dispatcher.dispatch("notify", "first");
    // Lands mid-drain, the window where a naive `draining` flag drops the
    // work until something else happens to arrive.
    await sleep(2);
    await dispatcher.dispatch("notify", "second");

    await drained(probe, 2);

    expect(probe.completed.sort()).toEqual(["first", "second"]);
  });

  it("starts what is dispatched beside a long run at once, up to the cap", async () => {
    const started: string[] = [];
    const releases = new Map<string, () => void>();
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", DATABASE_URL: "sqlite://:memory:" },
    });
    alepha.with({
      provide: JobProvider,
      use: class extends JobProvider {
        processExecution = async (_jobName: string, executionId: string) => {
          started.push(executionId);
          await new Promise<void>((resolve) => {
            releases.set(executionId, resolve);
          });
        };
      },
    });
    alepha.store.set(jobConfig, {
      ...alepha.store.get(jobConfig),
      directMaxConcurrency: 3,
    });
    const dispatcher = alepha.inject(DirectJobDispatcher);
    await alepha.start();
    const settle = async () => {
      for (let turn = 0; turn < 20; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    await dispatcher.dispatch("notify", "long");
    await settle();
    expect(started).toEqual(["long"]);

    // One execution waiting beside one run.
    await dispatcher.dispatch("notify", "second");
    await settle();
    expect(started).toEqual(["long", "second"]);

    // A pushMany beside two runs: one place is left.
    await dispatcher.dispatchMany([
      { jobName: "notify", executionId: "third" },
      { jobName: "notify", executionId: "fourth" },
      { jobName: "notify", executionId: "fifth" },
    ]);
    await settle();
    expect(started).toEqual(["long", "second", "third"]);

    // A place freed goes to the next one, and to one only.
    releases.get("second")?.();
    await settle();
    expect(started).toEqual(["long", "second", "third", "fourth"]);

    for (const id of ["long", "third", "fourth"]) releases.get(id)?.();
    await settle();
    releases.get("fifth")?.();
    await alepha.stop();
    expect(started).toHaveLength(5);
  });

  it("starts no new run once stop began, and leaves the rest to the sweep", async () => {
    const started: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", DATABASE_URL: "sqlite://:memory:" },
    });
    alepha.with({
      provide: JobProvider,
      use: class extends JobProvider {
        processExecution = async (_jobName: string, executionId: string) => {
          started.push(executionId);
          await gate;
        };
      },
    });
    alepha.store.set(jobConfig, {
      ...alepha.store.get(jobConfig),
      directMaxConcurrency: 1,
    });
    const dispatcher = alepha.inject(DirectJobDispatcher);
    await alepha.start();

    for (let i = 0; i < 5; i++) {
      await dispatcher.dispatch("notify", `exec-${i}`);
    }
    // The one worker holds the first run; four wait behind it.
    for (let turn = 0; turn < 1000 && started.length === 0; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(started).toEqual(["exec-0"]);

    // Stop begins while the first run is in flight, then that run ends.
    const stopped = alepha.stop();
    expect(alepha.isStopping()).toBe(true);
    release();
    await stopped;
    for (let turn = 0; turn < 20; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(started).toEqual(["exec-0"]);
  });

  it("starts no new run after a stop that timed out", async () => {
    // `Alepha.stop()` resets `isStopping()` in its `finally`, timed out or
    // not: a run that outlived the stop left the pool alive, and the worker then started the next one on a
    // stopped app.
    const started: string[] = [];
    const statics = Alepha as unknown as { STOP_TIMEOUT: number };
    const previous = statics.STOP_TIMEOUT;
    statics.STOP_TIMEOUT = 100;
    try {
      const alepha = Alepha.create({
        env: { LOG_LEVEL: "silent", DATABASE_URL: "sqlite://:memory:" },
      });
      alepha.with({
        provide: JobProvider,
        use: class extends JobProvider {
          processExecution = async (_jobName: string, executionId: string) => {
            started.push(executionId);
            // Tracked like a real run, so the stop hook's drain waits on it.
            const run: Promise<void> = sleep(400).then(() => undefined);
            this.inFlight.add(run);
            await run;
            this.inFlight.delete(run);
          };
        },
      });
      alepha.store.set(jobConfig, {
        ...alepha.store.get(jobConfig),
        directMaxConcurrency: 1,
      });
      const dispatcher = alepha.inject(DirectJobDispatcher);
      await alepha.start();

      await dispatcher.dispatch("notify", "a");
      await dispatcher.dispatch("notify", "b");
      for (let turn = 0; turn < 1000 && started.length === 0; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
      }

      await expect(alepha.stop()).rejects.toThrow(/timed out/);
      await sleep(500);

      expect(started).toEqual(["a"]);
    } finally {
      statics.STOP_TIMEOUT = previous;
    }
  });

  it("keeps draining after a handler throws", async () => {
    const probe = new ConcurrencyProbe();
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "silent", DATABASE_URL: "sqlite://:memory:" },
    });
    alepha.with({
      provide: JobProvider,
      use: class extends JobProvider {
        processExecution = async (_jobName: string, executionId: string) => {
          if (executionId === "exec-0") {
            throw new Error("handler blew up");
          }
          await probe.run(executionId);
        };
      },
    });
    const dispatcher = alepha.inject(DirectJobDispatcher);
    await alepha.start();

    for (let i = 0; i < 5; i++) {
      await dispatcher.dispatch("notify", `exec-${i}`);
    }

    await drained(probe, 4);

    // The failed one is left to the sweep; the other four still ran.
    expect(probe.completed.sort()).toEqual([
      "exec-1",
      "exec-2",
      "exec-3",
      "exec-4",
    ]);
  });
});
