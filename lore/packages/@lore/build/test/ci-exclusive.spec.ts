import {
  HostJobQueueService,
  HostJobs,
  HostJobService,
  MachineCommandTransport,
  ProjectController,
} from "@lore/core/api";
import { hostJobs, machines } from "@lore/core/schemas";
import {
  ackMachineCommand,
  ConnectedMachineTransport,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  CiSchedulerService,
  codeCiJobs,
  codeCiRuns,
  codeRepositories,
} from "../src/api/index.ts";
import type { CiPipelineJob } from "../src/api/schemas/ciPipelineJobSchema.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class ExclusiveProbe {
  public readonly runs = $repository(codeCiRuns);
  public readonly ciJobs = $repository(codeCiJobs);
  public readonly repositories = $repository(codeRepositories);
  public readonly hostJobs = $repository(hostJobs);
  public readonly machines = $repository(machines);
}

const steps = [{ name: "Measure", run: "echo measure" }];
const measure: CiPipelineJob = {
  name: "measure",
  steps,
  machine: "builder",
  exclusive: true,
};
const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();

describe("an exclusive CI job (#Q6816)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  const boot = async (
    options: { width?: number; exclusive?: boolean } = {},
  ) => {
    ctx = await bootCodeRepo({
      probes: [ExclusiveProbe],
      providers: [
        { provide: MachineCommandTransport, use: ConnectedMachineTransport },
      ],
    });
    const world = ctx;
    const { alepha } = world;
    const probe = alepha.inject(ExclusiveProbe);
    const scheduler = alepha.inject(CiSchedulerService);
    const orchestrator = alepha.inject(CiOrchestratorService);
    const jobs = alepha.inject(HostJobService);

    const other = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: {
            title: `Acme ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "build" as const }],
          },
        },
        { user: world.owner },
      )
    ).data;
    const builder = await createTestMachine(alepha, {
      projectId: world.projectId,
      slug: "builder",
      lendTo: [other.id],
      runners: {
        lanes: { write: options.width ?? 2, read: 2, chat: 2 },
        ...(options.exclusive === false ? {} : { exclusive: true }),
      },
    });

    let number = 0;
    /**
     * A queued run, as a dispatch leaves it.
     */
    const queue = async (
      snapshot: Record<string, CiPipelineJob>,
      projectId = world.projectId,
    ) => {
      const repo = (await probe.repositories.findOne({
        where: { projectId: { eq: projectId } },
      }))!;
      const run = await probe.runs.create({
        projectId,
        repositoryId: repo.id,
        runNumber: ++number,
        pipelineSlug: "nightly",
        pipelineName: "Nightly",
        event: "schedule",
        ref: "main",
        sha: "a".repeat(40),
        snapshot,
        status: "queued",
      });
      const rows = await probe.ciJobs.createMany(
        Object.entries(snapshot).map(([jobKey, job]) => ({
          runId: run.id,
          jobKey,
          name: job.name ?? jobKey,
          ...(job.needs ? { needs: job.needs } : {}),
          status: "queued" as const,
          ...(job.exclusive ? { exclusive: true } : {}),
        })),
      );
      return { run, ids: rows.map((it) => it.id) };
    };
    const agent = (
      lane: "write" | "read" | "chat",
      options: { machineId?: string | null; projectId?: number } = {},
    ) =>
      jobs.start({
        projectId: options.projectId ?? world.projectId,
        ...(options.machineId === null
          ? {}
          : { machineId: options.machineId ?? builder.id }),
        kind: "agent",
        input: {
          agent: "claude",
          hostLogin: true,
          workspace: `w${++number}`,
          lane,
          prompt: "work",
          timeoutSeconds: 600,
        },
      });
    const end = async (hostJobId: string) => {
      const row = await probe.hostJobs.getById(hostJobId);
      for (const status of ["running", "done"] as const) {
        await ackMachineCommand(alepha, row.machineId!, {
          id: row.commandId!,
          status,
        });
      }
    };
    const ci = (id: string) => probe.ciJobs.getById(id);
    const host = (id: string) => probe.hostJobs.getById(id);
    return {
      alepha,
      world,
      probe,
      scheduler,
      orchestrator,
      jobs,
      other,
      builder,
      queue,
      agent,
      end,
      ci,
      host,
    };
  };

  it("needs a machine, and is refused to a child run", async ({ expect }) => {
    const { world, alepha, orchestrator, agent, host } = await boot();
    const pipelines = alepha.inject(CiPipelineService);
    const pipeline = (job: CiPipelineJob) =>
      pipelines.create(
        world.projectId,
        {
          slug: "nightly",
          name: "Nightly",
          triggers: { pull_request: {}, dispatch: {} },
          jobs: { measure: job },
        },
        world.owner,
      );
    await expect(pipeline({ steps, exclusive: true })).rejects.toThrow(
      /exclusive and names no machine/,
    );
    await pipeline(measure);

    world.history.commit("init", { "README.md": "v1\n" });
    world.history.checkout("-b", "feat/x");
    world.history.commit("x", { "x.txt": "x\n" });
    world.history.push();
    const parent = await agent("write");
    expect((await host(parent.id)).status).toBe("running");
    const queued = await orchestrator.dispatch(
      world.projectId,
      "nightly",
      { ref: "feat/x" },
      world.owner,
    );
    expect(queued.status).toBe("queued");
    await expect(
      orchestrator.runChild({
        projectId: world.projectId,
        pipelineSlug: "nightly",
        ref: "feat/x",
        parentJobId: parent.id,
        user: world.owner,
      }),
    ).rejects.toThrow(/is exclusive/);
    expect(
      (await orchestrator.getRun(world.projectId, queued.id)).parentJobId,
    ).toBeNull();
  });

  it("waits for the write jobs there to end, holds new ones back from every project, and leaves the read and chat lanes alone", async ({
    expect,
  }) => {
    const w = await boot();
    const first = await w.agent("write");
    const second = await w.agent("write", { projectId: w.other.id });
    const { run, ids } = await w.queue({ measure });
    await w.scheduler.schedule();
    expect((await w.ci(ids[0]!)).status).toBe("queued");
    const detail = await w.orchestrator.getRun(w.world.projectId, run.id);
    expect(detail.queueReason).toMatch(
      /every other job changing code on builder to end \(2 running\).*2 hours/,
    );

    // One slot is free: nothing takes it.
    await w.end(first.id);
    const held = await w.agent("write", { projectId: w.other.id });
    const ordinary = await w.queue({ test: { steps } }, w.other.id);
    await w.scheduler.schedule();
    expect((await w.host(held.id)).status).toBe("queued");
    expect(await w.jobs.waitReasonOf(await w.host(held.id))).toMatch(
      /kept for the exclusive job "measure" of Code .*waits for it/,
    );
    expect((await w.ci(ordinary.ids[0]!)).status).toBe("queued");
    expect(
      (await w.orchestrator.getRun(w.other.id, ordinary.run.id)).queueReason,
    ).toMatch(/builder \(kept for the exclusive job "measure" of Code /);
    expect((await w.host((await w.agent("read")).id)).status).toBe("running");

    await w.end(second.id);
    const started = await w.ci(ids[0]!);
    expect(started.status).toBe("running");
    const row = await w.host(started.hostJobId!);
    expect(row.status).toBe("running");
    expect(row.input.exclusive).toBe(true);
    expect((await w.host(held.id)).status).toBe("queued");
    for (const lane of ["read", "chat"] as const) {
      expect((await w.host((await w.agent(lane)).id)).status).toBe("running");
    }
    const elsewhere = await createTestMachine(w.alepha, {
      projectId: w.world.projectId,
      slug: "elsewhere",
      runners: { exclusive: true },
    });
    await expect(w.jobs.move(row.id, elsewhere.id)).rejects.toThrow(
      /is exclusive/,
    );

    await w.end(row.id);
    expect((await w.host(held.id)).status).toBe("running");
    expect((await w.ci(ordinary.ids[0]!)).status).toBe("running");
  });

  it("sends an agent job that names no machine to another free one", async ({
    expect,
  }) => {
    const w = await boot();
    await w.agent("write");
    await w.queue({ measure });
    await w.scheduler.schedule();
    const waiting = await w.agent("write", { machineId: null });
    expect(waiting.machineId).toBeUndefined();
    expect(waiting.waits).toMatch(/kept for the exclusive job "measure"/);

    const spare = await createTestMachine(w.alepha, {
      projectId: w.world.projectId,
      slug: "spare",
      runners: { lanes: { write: 2, read: 1, chat: 1 } },
    });
    const next = await w.agent("write", { machineId: null });
    expect(next.machineId).toBe(spare.id);
  });

  it("runs four of them one by one, the oldest first whatever the project, then reopens the slots", async ({
    expect,
  }) => {
    const w = await boot();
    const writer = await w.agent("write");
    const ids: string[] = [];
    for (const projectId of [
      w.world.projectId,
      w.other.id,
      w.world.projectId,
      w.other.id,
    ]) {
      ids.push((await w.queue({ measure }, projectId)).ids[0]!);
    }
    await w.scheduler.schedule();
    const held = await w.agent("write");
    await w.end(writer.id);
    for (const [at, id] of ids.entries()) {
      const states = await Promise.all(
        ids.map(async (it) => (await w.ci(it)).status),
      );
      expect(states).toEqual(
        ids.map((_, i) =>
          i < at ? "succeeded" : i === at ? "running" : "queued",
        ),
      );
      expect((await w.host(held.id)).status).toBe("queued");
      await w.end((await w.ci(id)).hostJobId!);
    }
    expect((await w.host(held.id)).status).toBe("running");
  });

  it("never starts beside another write job, with several passes and starts at once", async ({
    expect,
  }) => {
    const w = await boot({ width: 3 });
    for (let round = 0; round < 3; round++) {
      const { ids } = await w.queue({ measure });
      await Promise.all([
        w.scheduler.schedule(),
        w.agent("write"),
        w.scheduler.schedule(),
        w.agent("write"),
        w.queue({ test: { steps } }).then(() => w.scheduler.schedule()),
      ]);
      for (;;) {
        const running = (
          await w.probe.hostJobs.findMany({
            where: { status: { eq: "running" } },
          })
        ).filter((it) => HostJobService.laneOf(it) === "write");
        if (running.some((it) => it.input.exclusive)) {
          expect(running).toHaveLength(1);
        }
        if (running.length === 0) break;
        await w.end(running[0]!.id);
        await w.scheduler.schedule();
      }
      expect((await w.ci(ids[0]!)).status).toBe("succeeded");
    }
  });

  it("gives up every job of the line after two hours, and reopens the slots", async ({
    expect,
  }) => {
    const w = await boot();
    await w.agent("write");
    const first = await w.queue({
      measure,
      report: { needs: ["measure"], steps },
    });
    const second = await w.queue({ measure }, w.other.id);
    await w.scheduler.schedule();
    const held = await w.agent("write");
    const since = (await w.ci(first.ids[0]!)).waitingSince;
    expect(since).toBeTruthy();
    await w.scheduler.schedule();
    expect((await w.ci(first.ids[0]!)).waitingSince).toBe(since);

    await w.probe.ciJobs.updateById(first.ids[0]!, {
      waitingSince: hours(1.9),
    });
    await w.scheduler.schedule();
    expect((await w.ci(first.ids[0]!)).status).toBe("queued");
    expect((await w.host(held.id)).status).toBe("queued");

    await w.probe.ciJobs.updateById(first.ids[0]!, { waitingSince: hours(2) });
    await w.scheduler.schedule();
    for (const id of [first.ids[0]!, second.ids[0]!]) {
      const job = await w.ci(id);
      expect(job.status).toBe("timed_out");
      expect(job.reason).toMatch(/still ran on builder after 2 hours/);
    }
    expect((await w.ci(first.ids[1]!)).status).toBe("skipped");
    const detail = await w.orchestrator.getRun(w.world.projectId, first.run.id);
    expect(detail.status).toBe("failed");
    expect(detail.jobs[0]!.reason).toMatch(/Given up/);
    expect((await w.host(held.id)).status).toBe("running");
  });

  it("reopens the slots when the waiting job is cancelled or its machine goes offline, its clock stopped meanwhile", async ({
    expect,
  }) => {
    const w = await boot();
    await w.agent("write");
    const { run, ids } = await w.queue({ measure });
    await w.scheduler.schedule();
    const held = await w.agent("write");
    const port = w.alepha.inject(HostJobs);
    expect((await port.writeHolds([w.builder.id])).size).toBe(1);

    // Offline: nothing is held, and the clock keeps what it counted.
    await w.probe.ciJobs.updateById(ids[0]!, { waitingSince: hours(1) });
    await w.probe.machines.updateById(w.builder.id, {
      offlineSince: new Date().toISOString(),
    });
    expect((await port.writeHolds([w.builder.id])).size).toBe(0);
    await w.scheduler.schedule();
    const paused = await w.ci(ids[0]!);
    expect(paused.waitingSince).toBeUndefined();
    expect(Math.round(paused.waitedMs! / 60_000)).toBe(60);

    // A pending upgrade goes first: kept, the clock stopped.
    await w.probe.machines.updateById(w.builder.id, {
      offlineSince: null as never,
      pendingUpgradeVersion: "1.9.0",
    });
    await w.scheduler.schedule();
    expect((await port.writeHolds([w.builder.id])).size).toBe(1);
    expect((await w.ci(ids[0]!)).waitingSince).toBeUndefined();

    // Back: it counts on from there.
    await w.probe.machines.updateById(w.builder.id, {
      pendingUpgradeVersion: null as never,
    });
    await w.scheduler.schedule();
    expect((await w.ci(ids[0]!)).waitingSince).toBeTruthy();
    expect((await w.host(held.id)).status).toBe("queued");

    await w.orchestrator.cancel(w.world.projectId, run.id, w.world.owner);
    expect((await w.ci(ids[0]!)).status).toBe("cancelled");
    expect((await w.host(held.id)).status).toBe("running");
  });

  it("goes back to the queue when the machine answers busy, and starts once it is free", async ({
    expect,
  }) => {
    const w = await boot();
    const { ids } = await w.queue({ measure });
    await w.scheduler.schedule();
    const row = await w.host((await w.ci(ids[0]!)).hostJobId!);
    await ackMachineCommand(w.alepha, w.builder.id, {
      id: row.commandId!,
      status: "failed",
      step: "busy",
      reason: "an exclusive job starts once no job changing code runs",
    });
    expect((await w.ci(ids[0]!)).status).toBe("queued");
    await w.scheduler.schedule();
    expect((await w.ci(ids[0]!)).status).toBe("running");
  });

  it("counts the time a machine answers busy for a job Lore counts as ended, and gives up too", async ({
    expect,
  }) => {
    const w = await boot();
    const { ids } = await w.queue({ measure });
    const refuse = async () => {
      const row = await w.host((await w.ci(ids[0]!)).hostJobId!);
      await ackMachineCommand(w.alepha, w.builder.id, {
        id: row.commandId!,
        status: "failed",
        step: "busy",
        reason: "an exclusive job starts once no job changing code runs",
      });
    };
    await w.scheduler.schedule();
    await refuse();
    expect((await w.ci(ids[0]!)).waitingSince).toBeTruthy();

    // The next pass offers it again, and keeps what was counted.
    await w.probe.ciJobs.updateById(ids[0]!, { waitingSince: hours(1) });
    await w.scheduler.schedule();
    await refuse();
    expect(
      Math.round((await w.ci(ids[0]!)).waitedMs! / 60_000),
    ).toBeGreaterThanOrEqual(60);

    await w.probe.ciJobs.updateById(ids[0]!, { waitingSince: hours(1) });
    await w.scheduler.schedule();
    await refuse();
    expect((await w.ci(ids[0]!)).status).toBe("timed_out");
  });

  it("starts though more write jobs than one page of the queue were waiting before it", async ({
    expect,
  }) => {
    const w = await boot();
    const writer = await w.agent("write");
    const { ids } = await w.queue({ measure });
    await w.scheduler.schedule();
    const held = await w.agent("write");
    const row = await w.host(held.id);
    await w.probe.hostJobs.createMany(
      Array.from({ length: HostJobQueueService.PUMP_PAGE }, (_, i) => ({
        projectId: row.projectId,
        machineId: row.machineId,
        kind: row.kind,
        input: { ...row.input, workspace: `more${i}` },
        queuedAt: row.queuedAt,
      })),
    );

    await w.end(writer.id);

    const started = await w.ci(ids[0]!);
    expect(started.status).toBe("running");
    expect((await w.host(started.hostJobId!)).status).toBe("running");
  });

  it("is never given to a machine whose Bay is too old, holds nothing there, and says why", async ({
    expect,
  }) => {
    const w = await boot({ exclusive: false });
    const { run, ids } = await w.queue({ measure });
    const ordinary = await w.queue({ test: { steps } });
    await w.scheduler.schedule();
    expect((await w.ci(ids[0]!)).status).toBe("queued");
    expect((await w.ci(ordinary.ids[0]!)).status).toBe("running");
    const job = (await w.orchestrator.getRun(w.world.projectId, run.id))
      .jobs[0]!;
    expect(job.queueReason).toBe(
      "Waits for its machine: builder (its Bay is too old for exclusive jobs).",
    );
    // Its ordinary job's spec does not name the field at all.
    const spec = await w.scheduler.buildCiSpec(
      (await w.alepha
        .inject(HostJobs)
        .get((await w.ci(ordinary.ids[0]!)).hostJobId!))!,
      "http://localhost:3000",
    );
    expect("exclusive" in spec).toBe(false);

    await w.end((await w.ci(ordinary.ids[0]!)).hostJobId!);
    await setTestRunners(w.alepha, w.builder.id, { exclusive: true });
    await w.scheduler.schedule();
    const started = await w.ci(ids[0]!);
    expect(started.status).toBe("running");
    const exclusive = await w.scheduler.buildCiSpec(
      (await w.alepha.inject(HostJobs).get(started.hostJobId!))!,
      "http://localhost:3000",
    );
    expect(exclusive.exclusive).toBe(true);
  });
});
