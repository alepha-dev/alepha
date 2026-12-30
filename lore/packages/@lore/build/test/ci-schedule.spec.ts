import { projects } from "@lore/core/schemas";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  type CiPipelineCreate,
  CiPipelineService,
  CiSchedule,
  CiSchedulerService,
  codeCiPipelines,
  type CodeCiRunRow,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class ScheduleProbe {
  public readonly pipelines = $repository(codeCiPipelines);
  public readonly projects = $repository(projects);
}

/**
 * Runs a tick between a save's read of the pipeline and its write.
 */
class TickDuringSave extends CiPipelineService {
  public tick?: () => Promise<unknown>;

  protected override async requireRepo(
    ...args: Parameters<CiPipelineService["requireRepo"]>
  ) {
    const repo = await super.requireRepo(...args);
    const tick = this.tick;
    this.tick = undefined;
    if (tick) {
      const findOne = this.pipelines.findOne.bind(this.pipelines);
      this.pipelines.findOne = (async (query: never) => {
        const row = await findOne(query);
        this.pipelines.findOne = findOne as never;
        await tick();
        return row;
      }) as never;
    }
    return repo;
  }
}

/**
 * Whether a run gets what a push to the default branch gets.
 */
class OpenScheduler extends CiSchedulerService {
  public isProtected(run: CodeCiRunRow, repo: CodeRepoContext["repository"]) {
    return this.isProtectedRun(run, repo);
  }
}

describe("A pipeline's schedule (#Q6613)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  const boot = async () => {
    ctx = await bootCodeRepo({
      probes: [ScheduleProbe],
      providers: [
        { provide: CiSchedulerService, use: OpenScheduler },
        { provide: CiPipelineService, use: TickDuringSave },
      ],
    });
    const world = ctx;
    const pipelines = world.alepha.inject(CiPipelineService);
    const orchestrator = world.alepha.inject(CiOrchestratorService);
    return {
      world,
      pipelines,
      orchestrator,
      create: (
        triggers: CiPipelineCreate["triggers"],
        more: Partial<CiPipelineCreate> = {},
      ) =>
        pipelines.create(
          world.projectId,
          {
            slug: "nightly",
            name: "Nightly",
            triggers,
            jobs: { test: { steps: [{ name: "Test", run: "yarn test" }] } },
            ...more,
          },
          world.owner,
        ),
      nextRunAt: async (slug = "nightly") =>
        (
          await world.alepha
            .inject(ScheduleProbe)
            .pipelines.findOne({ where: { slug: { eq: slug } } })
        )?.nextRunAt,
    };
  };

  it("reads its cron in UTC, whatever the machine's time zone", ({
    expect,
  }) => {
    const schedule = new CiSchedule();
    const next = (cron: string, from: string) =>
      schedule.nextRunAfter(cron, Date.parse(from));
    expect(next("0 3 * * *", "2026-07-01T02:59:59.000Z")).toBe(
      "2026-07-01T03:00:00.000Z",
    );
    // At its own time it names the one after.
    expect(next("0 3 * * *", "2026-07-01T03:00:00.000Z")).toBe(
      "2026-07-02T03:00:00.000Z",
    );
    // The hour Europe skips in March.
    expect(next("30 2 * * *", "2026-03-29T00:00:00.000Z")).toBe(
      "2026-03-29T02:30:00.000Z",
    );
    expect(next("0 4 * * 1", "2026-12-30T00:00:00.000Z")).toBe(
      "2027-01-04T04:00:00.000Z",
    );
  });

  it("starts once per tick, on the default branch, as a protected run", async ({
    expect,
  }) => {
    const it = await boot();
    const sha = it.world.history.commit("init", { "a.txt": "1\n" });
    it.world.history.push();
    await it.create({ schedule: { cron: "0 3 * * *" } });
    const due = (await it.nextRunAt())!;
    expect(due).toMatch(/T03:00:00\.000Z$/);

    const early = new Date(Date.parse(due) - 1000).toISOString();
    expect(await it.orchestrator.runDue(early)).toEqual([]);

    // Two ticks at once, as two servers would.
    const both = await Promise.all([
      it.orchestrator.runDue(due),
      it.orchestrator.runDue(due),
    ]);
    const started = both.flat();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      event: "schedule",
      ref: it.world.repository.defaultBranch,
      sha,
      pipelineSlug: "nightly",
    });
    expect(
      await (
        it.world.alepha.inject(CiSchedulerService) as OpenScheduler
      ).isProtected(started[0]!, it.world.repository),
    ).toBe(true);
    expect(await it.nextRunAt()).toBe(
      new Date(Date.parse(due) + 86_400_000).toISOString(),
    );

    // Lore was down for three nights: one run, then the next night.
    const late = new Date(Date.parse(due) + 3.5 * 86_400_000).toISOString();
    expect(await it.orchestrator.runDue(late)).toHaveLength(1);
    expect(await it.orchestrator.runDue(late)).toEqual([]);
  });

  it("with skipUnchanged, starts nothing until the branch has a new commit", async ({
    expect,
  }) => {
    const it = await boot();
    it.world.history.commit("init", { "a.txt": "1\n" });
    it.world.history.push();
    await it.create({
      schedule: { cron: "0 3 * * *", skipUnchanged: true },
      dispatch: {},
    });
    const night = async () => it.orchestrator.runDue((await it.nextRunAt())!);

    const [first] = await night();
    expect(first).toBeDefined();
    expect(await night()).toEqual([]);
    // A run started by hand is not a scheduled one.
    await it.orchestrator.dispatch(
      it.world.projectId,
      "nightly",
      {},
      it.world.owner,
    );
    expect(await night()).toEqual([]);

    const sha = it.world.history.commit("more", { "a.txt": "2\n" });
    it.world.history.push();
    expect((await night()).map((run) => run.sha)).toEqual([sha]);

    // A rerun of the first night, on its old commit, changes nothing.
    await it.orchestrator.rerun(
      it.world.projectId,
      first!.id,
      {},
      it.world.owner,
    );
    expect(await night()).toEqual([]);
  });

  it("moves with the pipeline: disabled, rescheduled, or edited beside it", async ({
    expect,
  }) => {
    const it = await boot();
    await it.create({ schedule: { cron: "0 3 * * *" } });
    const save = (body: Parameters<CiPipelineService["update"]>[2]) =>
      it.pipelines.update(it.world.projectId, "nightly", body, it.world.owner);
    const due = await it.nextRunAt();

    // An empty repository loses that run, not the next, and stops no other.
    expect(await it.orchestrator.runDue(due!)).toEqual([]);
    const next = await it.nextRunAt();
    expect(next! > due!).toBe(true);

    await save({ name: "Every night" });
    expect(await it.nextRunAt()).toBe(next);
    await save({ triggers: { schedule: { cron: "0 5 * * *" } } });
    expect(await it.nextRunAt()).toMatch(/T05:00:00\.000Z$/);
    await save({ enabled: false });
    expect(await it.nextRunAt()).toBeFalsy();
    await save({ enabled: true });
    expect(await it.nextRunAt()).toMatch(/T05:00:00\.000Z$/);
    await save({ triggers: { dispatch: {} } });
    expect(await it.nextRunAt()).toBeFalsy();
  });

  it("saved during a tick, does not run that night twice", async ({
    expect,
  }) => {
    const it = await boot();
    it.world.history.commit("init", { "a.txt": "1\n" });
    it.world.history.push();
    await it.create({ schedule: { cron: "0 3 * * *" } });
    const due = (await it.nextRunAt())!;

    let started = 0;
    const service = it.pipelines as TickDuringSave;
    service.tick = async () => {
      started += (await it.orchestrator.runDue(due)).length;
    };
    await service.update(
      it.world.projectId,
      "nightly",
      { name: "Renamed" },
      it.world.owner,
    );
    expect(started).toBe(1);

    const minuteLater = new Date(Date.parse(due) + 60_000).toISOString();
    expect(await it.orchestrator.runDue(minuteLater)).toEqual([]);
  });

  it("starts nothing in an archived project, and again once it is back", async ({
    expect,
  }) => {
    const it = await boot();
    it.world.history.commit("init", { "a.txt": "1\n" });
    it.world.history.push();
    await it.create({ schedule: { cron: "0 3 * * *" } });
    const { projects } = it.world.alepha.inject(ScheduleProbe);
    await projects.updateById(it.world.projectId, {
      archivedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(await it.orchestrator.runDue((await it.nextRunAt())!)).toEqual([]);
    await projects.updateById(it.world.projectId, { archivedAt: null });
    expect(await it.orchestrator.runDue((await it.nextRunAt())!)).toHaveLength(
      1,
    );
  });

  it("refuses a schedule that never runs", async ({ expect }) => {
    const it = await boot();
    for (const cron of ["99 3 * * *", "0 0 31 2 *"]) {
      await expect(it.create({ schedule: { cron } })).rejects.toThrow(
        "is not a cron expression that ever runs",
      );
    }
  });
});
