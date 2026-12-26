import { Alepha, AlephaError, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import { describe, it } from "vitest";

import {
  $job,
  AlephaApiJobs,
  AlephaApiJobsQueue,
  DirectJobDispatcher,
  jobConfig,
  jobExecutionEntity,
  JobProvider,
  JobQueueProvider,
} from "../index.ts";

/**
 * A `pending` row the sweep sees again and again is one of two things: a lost
 * delivery, which has to end, or a job waiting for its turn, which has to run
 * however long it waits (#Q6396).
 */

class TestJobProvider extends JobProvider {
  public testSweep = this.sweep.bind(this);
}

class TestDirectJobDispatcher extends DirectJobDispatcher {
  public testRenewPending = this.renewPending.bind(this);
  public get waiting(): string[] {
    return this.pending.map(([, id]) => id);
  }
}

/**
 * A queue that loses the messages of the executions named in `lost`.
 */
class LossyJobQueueProvider extends JobQueueProvider {
  public loseNext = false;
  public readonly lost = new Set<string>();

  public override async dispatch(
    ...args: Parameters<JobQueueProvider["dispatch"]>
  ): Promise<void> {
    if (this.loseNext) {
      this.loseNext = false;
      this.lost.add(args[1]);
    }
    if (this.lost.has(args[1])) {
      return;
    }
    await super.dispatch(...args);
  }
}

class App {
  public readonly handled: number[] = [];
  public release: () => void = () => {};
  protected readonly gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });

  executions = $repository(jobExecutionEntity);

  work = $job({
    name: "waiting-app.work",
    description: "Waits on the gate for v = 1, ends at once otherwise.",
    schema: z.object({ v: z.integer() }),
    retention: { ok: { last: 10 } },
    handler: async ({ payload }) => {
      if (payload.v === 1) {
        await this.gate;
      }
      this.handled.push(payload.v);
    },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const until = async (label: string, done: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 500; i++) {
    if (await done()) return;
    await sleep(10);
  }
  throw new AlephaError(`Timed out waiting for ${label}`);
};

const boot = async (mode: "direct" | "queue") => {
  const alepha = Alepha.create()
    .with({ provide: JobProvider, use: TestJobProvider })
    .with({ provide: DirectJobDispatcher, use: TestDirectJobDispatcher })
    .with(AlephaOrmTestPostgres)
    .with(AlephaApiJobs);
  if (mode === "queue") {
    alepha
      .with({ provide: JobQueueProvider, use: LossyJobQueueProvider })
      .with(AlephaApiJobsQueue);
  }
  alepha.store.mut(jobConfig, (c) => ({
    ...c,
    directMaxConcurrency: 1,
    // Every pending row is stale the moment it exists.
    staleThreshold: 0,
  }));
  const app = alepha.inject(App);
  const jobs = alepha.inject(JobProvider) as TestJobProvider;
  await alepha.start();

  const statusOf = async (id: string) =>
    (await app.executions.findById(id))?.status;
  const running = (id: string) =>
    until(
      "the first job to run",
      async () => (await statusOf(id)) === "running",
    );

  return { alepha, app, jobs, statusOf, running };
};

describe("$job: a job waiting for its turn", () => {
  for (const mode of ["direct", "queue"] as const) {
    it(`runs once a slot frees, however many sweeps passed (${mode})`, async ({
      expect,
    }) => {
      const { app, jobs, running } = await boot(mode);

      await running(await app.work.push({ v: 1 }));
      const id = await app.work.push({ v: 2 });
      for (let i = 0; i < 6; i++) {
        await jobs.testSweep();
        await sleep(2);
      }

      const waiting = await app.executions.findById(id);
      expect(waiting?.status).toBe("pending");
      expect(waiting?.redispatchCount).toBe(0);

      app.release();
      await until("the second job to run", () => app.handled.length === 2);
      await sleep(50);

      expect(app.handled).toEqual([1, 2]);
    });
  }

  it("keeps one entry per execution, however often it is dispatched", async ({
    expect,
  }) => {
    const { alepha, app, running } = await boot("direct");
    const dispatcher = alepha.inject(
      DirectJobDispatcher,
    ) as TestDirectJobDispatcher;

    await running(await app.work.push({ v: 1 }));
    const id = await app.work.push({ v: 2 });
    await dispatcher.dispatch("waiting-app.work", id);

    expect(dispatcher.waiting).toEqual([id]);
    expect(dispatcher.holds(id)).toBe(true);

    app.release();
    await until("the second job to run", () => app.handled.length === 2);
    expect(dispatcher.holds(id)).toBe(false);
  });

  it("renews the rows it holds, so another replica's sweep leaves them", async ({
    expect,
  }) => {
    const { alepha, app, running } = await boot("direct");
    const dispatcher = alepha.inject(
      DirectJobDispatcher,
    ) as TestDirectJobDispatcher;
    const old = alepha
      .inject(DateTimeProvider)
      .now()
      .subtract(1, "day")
      .toISOString();

    const first = await app.work.push({ v: 1 });
    await running(first);
    const id = await app.work.push({ v: 2 });
    await app.executions.updateMany({}, { attempt: 0 }, { now: old });

    await dispatcher.testRenewPending();

    expect((await app.executions.findById(id))?.updatedAt).not.toBe(old);
    // A running row's lease is its own heartbeat's business.
    expect((await app.executions.findById(first))?.updatedAt).toBe(old);
    app.release();
  });

  it("renews them on its own, on a timer", async ({ expect }) => {
    const { app, running } = await boot("direct");

    await running(await app.work.push({ v: 1 }));
    const id = await app.work.push({ v: 2 });
    const before = (await app.executions.findById(id))?.updatedAt;

    await until(
      "a renewal",
      async () => (await app.executions.findById(id))?.updatedAt !== before,
    );

    expect((await app.executions.findById(id))?.redispatchCount).toBe(0);
    app.release();
  });
});

describe("$job: a sweep in a process that consumes nothing", () => {
  it("does not count a row while another process serves the ones before it", async ({
    expect,
  }) => {
    const { alepha, app, jobs, statusOf } = await boot("queue");
    const queue = alepha.inject(JobQueueProvider) as LossyJobQueueProvider;
    const dt = alepha.inject(DateTimeProvider);

    // Short jobs, each over before the sweep looks: nothing is `running`, and
    // this process claimed none of them.
    queue.loseNext = true;
    const id = await app.work.push({ v: 2 });
    for (let i = 0; i < 6; i++) {
      await sleep(2);
      await app.executions.create({
        jobName: "waiting-app.work",
        status: "ok",
        scheduledAt: dt.now().subtract(1, "hour").toISOString(),
        createdAt: dt.now().subtract(1, "hour").toISOString(),
        startedAt: dt.nowISOString(),
        completedAt: dt.nowISOString(),
      });
      await jobs.testSweep();
    }
    expect(await statusOf(id)).toBe("pending");

    // The other process stops: what is left untouched is lost.
    for (let i = 0; i < 5; i++) {
      await sleep(2);
      await jobs.testSweep();
    }
    expect(await statusOf(id)).toBe("error");
  });
});

describe("$job: a delivery the queue lost", () => {
  it("is ended after maxRedispatch on an idle queue", async ({ expect }) => {
    const { alepha, app, jobs, statusOf } = await boot("queue");
    const queue = alepha.inject(JobQueueProvider) as LossyJobQueueProvider;

    queue.loseNext = true;
    const id = await app.work.push({ v: 2 });
    for (let i = 0; i < 4; i++) {
      await jobs.testSweep();
    }

    expect(await statusOf(id)).toBe("error");
  });

  it("is ended while the queue delivers later jobs", async ({ expect }) => {
    const { alepha, app, jobs, statusOf } = await boot("queue");
    const queue = alepha.inject(JobQueueProvider) as LossyJobQueueProvider;

    queue.loseNext = true;
    const id = await app.work.push({ v: 2 });
    for (let i = 0; i < 4; i++) {
      await sleep(2);
      await app.work.push({ v: 10 + i });
      await until("a later job", () => app.handled.length === i + 1);
      await jobs.testSweep();
    }

    expect(await statusOf(id)).toBe("error");
  });

  it("is not counted while an earlier job holds the queue, then is", async ({
    expect,
  }) => {
    const { alepha, app, jobs, statusOf, running } = await boot("queue");
    const queue = alepha.inject(JobQueueProvider) as LossyJobQueueProvider;

    await running(await app.work.push({ v: 1 }));
    queue.loseNext = true;
    const id = await app.work.push({ v: 2 });
    for (let i = 0; i < 6; i++) {
      await jobs.testSweep();
    }
    expect(await statusOf(id)).toBe("pending");

    app.release();
    await until("the first job to end", () => app.handled.length === 1);
    await sleep(20);
    for (let i = 0; i < 5; i++) {
      await jobs.testSweep();
      await sleep(2);
    }

    expect(await statusOf(id)).toBe("error");
  });
});
