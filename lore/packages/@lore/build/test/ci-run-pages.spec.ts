import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiPipelineController,
  CiPipelineService,
  CiRunController,
  codeCiRuns,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class Probe {
  public readonly runs = $repository(codeCiRuns);
}

/**
 * The runs list is paged by the server (#Q6129), so a run past the hundred one
 * answer may hold is still reached, and a caller that asks for no page (the
 * CLI, MCP) gets the answer it always had.
 */
describe("paged CI runs (#Q6129)", () => {
  let ctx: CodeRepoContext | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  const boot = async (count: number) => {
    const world = await bootCodeRepo({ probes: [Probe] });
    ctx = world;
    await world.alepha.inject(Probe).runs.createMany(
      Array.from({ length: count }, (_, i) => ({
        projectId: world.projectId,
        repositoryId: world.repository.id,
        runNumber: i + 1,
        pipelineSlug: i % 2 === 0 ? "verify" : "release",
        pipelineName: i % 2 === 0 ? "Verify" : "Release",
        event: "push" as const,
        ref: i === 0 ? "feat/first" : "main",
        sha: (i + 1).toString(16).padStart(8, "0").repeat(5),
        snapshot: {},
        status: "succeeded" as const,
      })),
    );
    const controller = world.alepha.inject(CiRunController);
    return (
      query: NonNullable<
        Parameters<typeof controller.listCiRuns.run>[0]
      >["query"],
    ) =>
      controller.listCiRuns.run(
        { params: { projectId: world.projectId }, query },
        { user: world.owner },
      );
  };

  it("reaches the runs past the first hundred, and counts them all", async ({
    expect,
  }) => {
    const list = await boot(130);

    const first = await list({ page: 0, limit: 100 });
    expect(first.total).toBe(130);
    expect(first.runs).toHaveLength(100);
    expect(first.runs[0]!.runNumber).toBe(130);

    const second = await list({ page: 1, limit: 100 });
    expect(second.total).toBe(130);
    expect(second.runs.map((run) => run.runNumber)).toEqual(
      Array.from({ length: 30 }, (_, i) => 30 - i),
    );

    // No page: the latest runs alone, and no key the CLI and MCP never had.
    const plain = await list({ limit: 100 });
    expect(Object.keys(plain)).toEqual(["runs"]);
    expect(plain.runs).toEqual(first.runs);
    expect((await list({})).runs).toHaveLength(50);
  });

  it("filters, searches and sorts a page", async ({ expect }) => {
    const list = await boot(12);
    const numbers = async (query: Parameters<typeof list>[0]) =>
      (await list({ page: 0, ...query })).runs.map((run) => run.runNumber);

    expect(await numbers({ pipeline: "release", limit: 2 })).toEqual([12, 10]);
    expect((await list({ page: 0, pipeline: "release" })).total).toBe(6);
    expect(await numbers({ sort: "runNumber", limit: 3 })).toEqual([1, 2, 3]);
    expect(await numbers({ sort: "pipelineName", limit: 7 })).toEqual([
      12, 10, 8, 6, 4, 2, 11,
    ]);

    // The ref filter is exact, the search is not.
    expect(await numbers({ ref: "feat" })).toEqual([]);
    expect(await numbers({ ref: "feat/first" })).toEqual([1]);
    expect(await numbers({ search: "first" })).toEqual([1]);
    expect(await numbers({ search: "#7" })).toEqual([7]);
    expect(await numbers({ search: "0000000C" })).toEqual([12]);
    expect(await numbers({ search: "RELEASE", limit: 1 })).toEqual([12]);
    expect(await numbers({ search: "100%" })).toEqual([]);
  });

  it("takes several statuses, and refuses one it does not know (#Q6206)", async ({
    expect,
  }) => {
    const list = await boot(4);
    const probe = ctx!.alepha.inject(Probe).runs;
    for (const [runNumber, status] of [
      [2, "running"],
      [3, "queued"],
      [4, "failed"],
    ] as const) {
      await probe.updateOne({ runNumber: { eq: runNumber } }, { status });
    }
    const numbers = async (status: string) =>
      (await list({ page: 0, status })).runs.map((run) => run.runNumber);

    expect(await numbers("queued,running")).toEqual([3, 2]);
    expect(await numbers("failed")).toEqual([4]);
    await expect(numbers("failed,late")).rejects.toThrow();
  });

  it("lists each pipeline with its latest run (#Q6206)", async ({ expect }) => {
    const world = await bootCodeRepo({ probes: [Probe] });
    ctx = world;
    const pipelines = world.alepha.inject(CiPipelineService);
    const create = (slug: string) =>
      pipelines.create(
        world.projectId,
        {
          slug,
          name: slug,
          triggers: { dispatch: {} },
          jobs: { a: { steps: [{ name: "A", run: "true" }] } },
        },
        world.owner,
      );
    const verify = await create("verify");
    const release = await create("release");
    await create("unused");
    const run = (
      runNumber: number,
      pipeline: { id: string; slug: string } | undefined,
      status: "succeeded" | "failed",
    ) => ({
      projectId: world.projectId,
      repositoryId: world.repository.id,
      ...(pipeline ? { pipelineId: pipeline.id } : {}),
      runNumber,
      pipelineSlug: pipeline?.slug ?? "unused",
      pipelineName: pipeline?.slug ?? "unused",
      event: "dispatch" as const,
      ref: "main",
      sha: "a".repeat(40),
      snapshot: {},
      status,
    });
    await world.alepha.inject(Probe).runs.createMany([
      run(1, verify, "succeeded"),
      run(2, release, "succeeded"),
      run(3, verify, "failed"),
      // Of a deleted pipeline whose slug was taken again.
      run(4, undefined, "succeeded"),
    ]);

    const listed = await world.alepha
      .inject(CiPipelineController)
      .listCiPipelines.run(
        { params: { projectId: world.projectId } },
        { user: world.owner },
      );
    expect(
      listed.pipelines.map((it) => [
        it.slug,
        it.lastRun?.runNumber,
        it.lastRun?.status,
      ]),
    ).toEqual([
      ["release", 2, "succeeded"],
      ["unused", undefined, undefined],
      ["verify", 3, "failed"],
    ]);
  });
});
