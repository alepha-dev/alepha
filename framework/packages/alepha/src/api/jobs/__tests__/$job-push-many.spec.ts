import { Alepha, z } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $repository, AlephaOrmTestPostgres } from "alepha/orm";
import { describe, it } from "vitest";

import {
  $job,
  AlephaApiJobs,
  DirectJobDispatcher,
  type JobDispatchOptions,
  JobProvider,
  jobExecutionEntity,
} from "../index.ts";

/**
 * Records what it is handed and runs nothing.
 */
class RecordingDispatcher extends DirectJobDispatcher {
  public calls: Array<{ ids: string[]; options?: JobDispatchOptions }> = [];

  public override async dispatch(
    _jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void> {
    this.calls.push({ ids: [executionId], options });
  }

  public override async dispatchMany(
    items: Array<{ jobName: string; executionId: string }>,
    options?: JobDispatchOptions,
  ): Promise<void> {
    this.calls.push({ ids: items.map((it) => it.executionId), options });
  }
}

/**
 * Runs `between` after the keys are read and before the rows are inserted:
 * where another push can take a key.
 */
class RacedJobProvider extends JobProvider {
  public between?: (read: number) => Promise<void>;
  public reads = 0;

  protected override async findKeyHolders(name: string, keys: string[]) {
    const holders = await super.findKeyHolders(name, keys);
    await this.between?.(++this.reads);
    return holders;
  }
}

class App {
  executions = $repository(jobExecutionEntity);
  work = $job({
    name: "push-many.work",
    description: "A job under test.",
    schema: z.object({ v: z.integer() }),
    handler: async () => {},
  });
}

/**
 * On SQLite with D1's ceiling of 100 bound values, unless told otherwise.
 */
const boot = async (driver: "sqlite" | "postgres" = "sqlite") => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "trace",
      ...(driver === "sqlite"
        ? {
            DATABASE_URL: "sqlite://:memory:",
            DATABASE_MAX_PARAMETERS: 100,
          }
        : {}),
    },
  })
    .with({ provide: LogDestinationProvider, use: MemoryDestinationProvider })
    .with({ provide: DirectJobDispatcher, use: RecordingDispatcher })
    .with({ provide: JobProvider, use: RacedJobProvider });
  if (driver === "postgres") {
    alepha.with(AlephaOrmTestPostgres);
  }
  const app = alepha.with(AlephaApiJobs).inject(App);
  await alepha.start();
  return {
    alepha,
    app,
    jobs: alepha.inject(JobProvider) as RacedJobProvider,
    dispatcher: alepha.inject(DirectJobDispatcher) as RecordingDispatcher,
    /**
     * The statements on the executions since the last call, from the log.
     */
    statements: () => {
      const memory = alepha.inject(MemoryDestinationProvider);
      const { logs } = memory;
      memory.clear();
      return logs
        .map((it) => it.message)
        .filter((it) => /^(select|insert|update|delete)\b/i.test(it))
        .filter((it) => it.includes("job_executions"));
    },
  };
};

const keyed = (count: number, prefix = "k") =>
  Array.from({ length: count }, (_, v) => ({
    payload: { v },
    key: `${prefix}${v}`,
  }));

describe("$job.pushMany with keys", () => {
  it("reads the keys once, inserts once and dispatches once", async ({
    expect,
  }) => {
    const { app, dispatcher, statements } = await boot();
    statements();

    const ids = await app.work.pushMany([
      ...keyed(8),
      { payload: { v: 100 } },
      { payload: { v: 101 } },
    ]);

    expect(statements().map((it) => it.split(" ")[0].toLowerCase())).toEqual([
      "select",
      "insert",
    ]);
    expect(dispatcher.calls).toEqual([{ ids, options: undefined }]);
  });

  it("splits a large batch under D1's bound parameters, in one dispatch", async ({
    expect,
  }) => {
    const { app, dispatcher, statements } = await boot();
    await app.work.push({ v: -1 }, { key: "k150" });
    statements();
    dispatcher.calls = [];

    const ids = await app.work.pushMany(keyed(200));

    const ran = statements();
    expect(ran.filter((it) => /^select/i.test(it))).toHaveLength(3);
    // Far from the 600 statements of 200 pushes.
    expect(ran.length).toBeLessThan(30);
    expect(new Set(ids).size).toBe(200);
    expect(dispatcher.calls).toHaveLength(1);
    expect(dispatcher.calls[0].ids).toEqual(
      ids.filter((_, index) => index !== 150),
    );
    for (const index of [0, 42, 199]) {
      const row = await app.executions.findById(ids[index]);
      expect(row).toMatchObject({ key: `k${index}`, payload: { v: index } });
    }
    expect(await app.executions.findById(ids[150])).toMatchObject({
      payload: { v: -1 },
    });
  });

  it("dispatches delayed items due together in one call", async ({
    expect,
  }) => {
    const { app, dispatcher } = await boot();

    const ids = await app.work.pushMany([
      { payload: { v: 0 }, key: "a", delay: [1, "hour"] },
      { payload: { v: 1 }, key: "b", delay: [1, "hour"] },
      { payload: { v: 2 }, delay: [1, "hour"] },
      { payload: { v: 3 }, key: "d", delay: [2, "hour"] },
    ]);

    expect(dispatcher.calls.map((it) => it.ids)).toEqual([
      ids.slice(0, 3),
      ids.slice(3),
    ]);
    const [first, second] = dispatcher.calls;
    expect(Math.round(first.options!.delaySeconds! / 60)).toBe(60);
    expect(Math.round(second.options!.delaySeconds! / 60)).toBe(120);
    expect((await app.executions.findById(ids[0]))?.status).toBe("scheduled");
  });

  it("gives one execution to a key already pushed, or twice in the batch", async ({
    expect,
  }) => {
    const { app, dispatcher } = await boot();
    const held = await app.work.push({ v: 0 }, { key: "held" });
    dispatcher.calls = [];

    const ids = await app.work.pushMany([
      { payload: { v: 1 }, key: "twice" },
      { payload: { v: 2 }, key: "held" },
      { payload: { v: 3 } },
      { payload: { v: 4 }, key: "twice" },
    ]);

    expect(ids[1]).toBe(held);
    expect(ids[3]).toBe(ids[0]);
    expect((await app.executions.findById(ids[0]))?.payload).toEqual({ v: 1 });
    expect(await app.executions.findMany({})).toHaveLength(3);
    expect(dispatcher.calls.map((it) => it.ids)).toEqual([[ids[0], ids[2]]]);

    dispatcher.calls = [];
    expect(
      await app.work.pushMany([{ payload: { v: 5 }, key: "held" }]),
    ).toEqual([held]);
    expect(dispatcher.calls).toEqual([]);
  });

  it("reads a key with spaces around it as the one the database holds", async ({
    expect,
  }) => {
    const { app, dispatcher } = await boot();

    const ids = await app.work.pushMany([
      { payload: { v: 1 }, key: "a@example.com " },
      { payload: { v: 2 }, key: "b@example.com" },
      { payload: { v: 3 }, key: " a@example.com" },
    ]);

    expect(ids[2]).toBe(ids[0]);
    expect(dispatcher.calls.map((it) => it.ids)).toEqual([ids.slice(0, 2)]);
    expect(await app.work.push({ v: 4 }, { key: "a@example.com " })).toBe(
      ids[0],
    );
    expect(await app.executions.findMany({})).toHaveLength(2);
  });

  it("returns the winner of a key taken between its read and its insert", async ({
    expect,
  }) => {
    const { app, jobs, dispatcher } = await boot();
    let winner = "";
    jobs.between = async (read) => {
      if (read === 1) {
        winner = await app.work.push({ v: 9 }, { key: "k1" });
      }
    };

    const ids = await app.work.pushMany([...keyed(3), { payload: { v: 50 } }]);

    expect(ids[1]).toBe(winner);
    expect(await app.executions.findMany({})).toHaveLength(4);
    // The winner's push dispatched it, and nobody else.
    expect(dispatcher.calls.map((it) => it.ids)).toEqual([
      [winner],
      [ids[0], ids[2], ids[3]],
    ]);
  });

  it("writes the item whose key was taken, then released, in between", async ({
    expect,
  }) => {
    const { app, jobs } = await boot();
    let winner = "";
    jobs.between = async (read) => {
      if (read === 1) {
        winner = await app.work.push({ v: 9 }, { key: "k0" });
      }
    };
    // The winner ends before the second read: its row goes, and its key.
    const provider = jobs as unknown as {
      executions: { createMany: (...args: any[]) => Promise<unknown> };
    };
    const createMany = provider.executions.createMany.bind(provider.executions);
    provider.executions.createMany = async (...args) => {
      const created = await createMany(...args);
      if (winner) {
        await app.executions.deleteById(winner);
        winner = "";
      }
      return created;
    };

    const [id] = await app.work.pushMany(keyed(1));

    expect((await app.executions.findById(id))?.payload).toEqual({ v: 0 });
    expect(await app.executions.findMany({})).toHaveLength(1);
  });

  it("gives one execution per key to batches pushed at once, whatever their order", async ({
    expect,
  }) => {
    const { app, dispatcher } = await boot("postgres");
    for (let round = 0; round < 5; round++) {
      dispatcher.calls = [];
      const items = keyed(60, `r${round}-`);

      const [a, b, c] = await Promise.all([
        app.work.pushMany(items),
        app.work.pushMany(items.toReversed()),
        app.work.pushMany(items),
      ]);

      expect(new Set(a).size).toBe(60);
      expect(b.toReversed()).toEqual(a);
      expect(c).toEqual(a);
      expect(dispatcher.calls.flatMap((it) => it.ids).sort()).toEqual(
        [...a].sort(),
      );
    }
    expect(await app.executions.count()).toBe(300);
  });
});
