import { createTestMachine, setTestRunners } from "@lore/core/testing/machines";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  CiSchedulerService,
  codeCiJobs,
  codeCiPipelines,
  codeCiRuns,
} from "../src/api/index.ts";
import { toCiPipelineForm } from "../src/web/app/components/project/code/ci/ciPipelineForm.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class OrderProbe {
  public readonly pipelines = $repository(codeCiPipelines);
  public readonly runs = $repository(codeCiRuns);
  public readonly ciJobs = $repository(codeCiJobs);
}

/**
 * The longest key first: `jsonb` sorts keys by length, so Postgres answers
 * this record the other way round. SQLite keeps the text as written, and can
 * fail none of these: run them with `--dialect postgres`.
 */
const KEYS = ["integration", "lint", "e2e"];

const jobsOf = (keys: string[]) =>
  Object.fromEntries(
    keys.map((key) => [key, { steps: [{ name: "Run", run: `echo ${key}` }] }]),
  );

describe("the order of a pipeline's jobs (#Q6890)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  const boot = async (files: Record<string, string> = {}) => {
    const world = await bootCodeRepo({ probes: [OrderProbe] });
    ctx = world;
    world.history.commit("init", { "README.md": "v1\n", ...files });
    world.history.push();
    const orchestrator = world.alepha.inject(CiOrchestratorService);
    const create = (keys: string[]) =>
      world.alepha.inject(CiPipelineService).create(
        world.projectId,
        {
          slug: "ordered",
          name: "Ordered",
          triggers: { dispatch: {} },
          jobs: jobsOf(keys),
        },
        world.owner,
      );
    return {
      world,
      create,
      orchestrator,
      pipelines: world.alepha.inject(CiPipelineService),
      probe: world.alepha.inject(OrderProbe),
      dispatch: (slug: string) =>
        orchestrator.dispatch(
          world.projectId,
          slug,
          { ref: "main" },
          world.owner,
        ),
      rerun: (runId: string) =>
        orchestrator.rerun(world.projectId, runId, {}, world.owner),
    };
  };

  const keysOf = (run: { jobs: Array<{ jobKey: string }> }) =>
    run.jobs.map((job) => job.jobKey);

  it("is read back, shown in the editor and started as it was written", async ({
    expect,
  }) => {
    const { world, create, pipelines, probe, dispatch } = await boot();
    await create(KEYS);

    const stored = await pipelines.get(world.projectId, "ordered");
    expect(Object.keys(stored.jobs)).toEqual(KEYS);
    expect(toCiPipelineForm(stored).jobs.map((job) => job.key)).toEqual(KEYS);
    const [listed] = await pipelines.list(world.projectId);
    expect(Object.keys(listed!.jobs)).toEqual(KEYS);

    const run = await dispatch("ordered");
    expect(keysOf(run)).toEqual(KEYS);

    // One free slot: the job written first takes it.
    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: "runner",
    });
    await setTestRunners(world.alepha, machine.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    expect(await world.alepha.inject(CiSchedulerService).schedule()).toBe(1);
    const started = await probe.ciJobs.findMany({
      where: { runId: { eq: run.id }, status: { eq: "running" } },
    });
    expect(started.map((job) => job.jobKey)).toEqual(["integration"]);
  });

  it("follows a save that moves a job, and stays when a save leaves the jobs alone", async ({
    expect,
  }) => {
    const { world, create, pipelines } = await boot();
    await create(KEYS);

    const renamed = await pipelines.update(
      world.projectId,
      "ordered",
      { name: "Renamed" },
      world.owner,
    );
    expect(Object.keys(renamed.jobs)).toEqual(KEYS);

    const moved = ["lint", "integration", "unit", "e2e"];
    await pipelines.update(
      world.projectId,
      "ordered",
      { jobs: jobsOf(moved) },
      world.owner,
    );
    const stored = await pipelines.get(world.projectId, "ordered");
    expect(Object.keys(stored.jobs)).toEqual(moved);
  });

  it("is kept by a rerun, and by the rerun of a rerun", async ({ expect }) => {
    const { create, dispatch, rerun } = await boot();
    await create(KEYS);
    const first = await dispatch("ordered");
    const second = await rerun(first.id);
    expect(keysOf(second)).toEqual(KEYS);
    expect(keysOf(await rerun(second.id))).toEqual(KEYS);
  });

  it("is kept by a rerun of the built-in Verify", async ({ expect }) => {
    const { dispatch, rerun } = await boot({
      "lore.json": JSON.stringify({
        verify: {
          integration: "yarn integration",
          lint: "yarn lint",
          e2e: "yarn e2e",
        },
      }),
    });
    const first = await dispatch("verify");
    expect(first.pipelineId).toBeNull();
    expect(keysOf(first)).toEqual(KEYS);
    expect(keysOf(await rerun(first.id))).toEqual(KEYS);
  });

  it("is the same at every read of a run, whatever order its rows are in", async ({
    expect,
  }) => {
    const { world, create, orchestrator, probe, dispatch } = await boot();
    await create(KEYS);
    const run = await dispatch("ordered");
    // An update moves a row to the end of its table on Postgres.
    for (const key of KEYS) {
      await probe.ciJobs.updateMany(
        { runId: { eq: run.id }, jobKey: { eq: key } },
        { name: `${key} again` },
      );
      const read = await orchestrator.getRun(world.projectId, run.id);
      expect(keysOf(read)).toEqual(KEYS);
    }
  });

  it("reads and runs a pipeline stored before its order was kept", async ({
    expect,
  }) => {
    const { world, pipelines, probe, dispatch, rerun } = await boot();
    await probe.pipelines.create({
      projectId: world.projectId,
      repositoryId: world.repository.id,
      slug: "ordered",
      name: "Ordered",
      enabled: true,
      triggers: { dispatch: {} },
      jobs: jobsOf(KEYS),
    });

    const stored = await pipelines.get(world.projectId, "ordered");
    expect(Object.keys(stored.jobs).toSorted()).toEqual(KEYS.toSorted());
    const run = await dispatch("ordered");
    expect(keysOf(run)).toEqual(Object.keys(stored.jobs));
    expect(keysOf(await rerun(run.id))).toEqual(keysOf(run));
  });
});
