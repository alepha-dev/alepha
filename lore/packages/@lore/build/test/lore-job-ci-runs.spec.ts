import { randomUUID } from "node:crypto";

import { JobCiRunController } from "@lore/core/api";
import { hostJobLogs, hostJobs } from "@lore/core/schemas";
import { createTestMachine } from "@lore/core/testing/machines";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import { codeCiJobs, codeCiRuns, codeRepositories } from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class Probe {
  public readonly repositories = $repository(codeRepositories);
  public readonly runs = $repository(codeCiRuns);
  public readonly ciJobs = $repository(codeCiJobs);
  public readonly hostJobs = $repository(hostJobs);
  public readonly logs = $repository(hostJobLogs);
}

type World = CodeRepoContext & { probe: Probe };

const at = (seconds: number) =>
  new Date(
    Date.parse("2026-12-30T10:00:00.000Z") + seconds * 1000,
  ).toISOString();

/**
 * What a session reads of the Lore CI runs its job started (#Q6571): the
 * steps while they run, from the log, and what is to come from the last run
 * that passed.
 */
describe("The Lore CI runs of an agent job", () => {
  let w: World | undefined;

  afterEach(async () => {
    await w?.stop();
    w = undefined;
  });

  const boot = async (): Promise<World> => {
    const ctx = await bootCodeRepo({ probes: [Probe] });
    return Object.assign(ctx, { probe: ctx.alepha.inject(Probe) });
  };

  const startRun = async (
    world: World,
    options: {
      number: number;
      status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
      startedByJobId?: string;
      log?: string[];
      from: number;
      to?: number;
      stepsSummary?: unknown;
    },
  ) => {
    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: `ci-${options.number}`,
    });
    const repo = (await world.probe.repositories.findOne({
      where: { projectId: { eq: world.projectId } },
    }))!;
    const times = {
      ...(options.status === "queued" ? {} : { startedAt: at(options.from) }),
      ...(options.to !== undefined ? { endedAt: at(options.to) } : {}),
    };
    const run = await world.probe.runs.create({
      projectId: world.projectId,
      repositoryId: repo.id,
      runNumber: options.number,
      pipelineSlug: "release",
      pipelineName: "Release",
      event: "dispatch",
      ref: "main",
      sha: "a".repeat(40),
      ...(options.startedByJobId
        ? { startedByJobId: options.startedByJobId }
        : {}),
      inputs: { version: "0.3.0" },
      snapshot: {
        release: {
          name: "release",
          steps: [
            { name: "Install", run: "bun install" },
            { name: "Build", run: "yarn build" },
            { name: "Push", run: "lore push" },
          ],
        },
      },
      status: options.status,
      ...times,
    });
    const hostJob = await world.probe.hostJobs.create({
      projectId: world.projectId,
      machineId: machine.id,
      kind: "ci",
      status: options.status === "queued" ? "queued" : "running",
      queuedAt: at(options.from),
      input: { lane: "write", timeoutSeconds: 600 },
    });
    if (options.log) {
      await world.probe.logs.create({
        jobId: hostJob.id,
        stream: "stdout",
        offset: 0,
        data: `${options.log.join("\n")}\n`,
      });
    }
    await world.probe.ciJobs.create({
      runId: run.id,
      jobKey: "release",
      name: "release",
      status: options.status,
      machineId: machine.id,
      hostJobId: hostJob.id,
      ...(options.stepsSummary
        ? { stepsSummary: options.stepsSummary as never }
        : {}),
      ...times,
    });
    return { run, hostJob };
  };

  const list = async (world: World, jobIds?: string[]) =>
    (
      await world.alepha.inject(JobCiRunController).listJobCiRuns.run(
        {
          params: { projectId: world.projectId },
          query: jobIds ? { jobIds: jobIds.join(",") } : {},
        },
        { user: world.owner },
      )
    ).runs;

  it("tells the steps of a running job from its log, and what is to come from the last passed run", async ({
    expect,
  }) => {
    w = await boot();
    const jobId = randomUUID();
    await startRun(w, {
      number: 1,
      status: "succeeded",
      from: 0,
      to: 70,
      log: [
        "::group::0:Install",
        "::endgroup::0:0:1000",
        "::group::1:Build",
        "::substep::start:client",
        "::substep::end:0:38000",
        "::substep::start:server",
        "::substep::end:0:8000",
        "::endgroup::1:0:47000",
        "::group::2:Push",
        "::endgroup::2:0:3000",
      ],
    });
    await startRun(w, {
      number: 2,
      status: "running",
      startedByJobId: jobId,
      from: 100,
      log: [
        "::group::0:Install",
        "262 packages",
        "::endgroup::0:0:2000",
        "::group::1:Build",
        "::substep::start:client",
        "one",
        "two",
        "three",
        "four",
      ],
    });

    const [run, ...others] = await list(w, [jobId]);
    expect(others).toEqual([]);
    expect(run).toMatchObject({
      ci: "lore",
      jobId,
      name: "Release",
      ref: "main",
      inputs: ["0.3.0"],
      status: "running",
      number: 2,
      usualMs: 70_000,
    });
    expect(run?.jobs[0]?.steps).toEqual([
      {
        name: "Install",
        state: "passed",
        startedAt: at(100),
        ms: 2000,
        usualMs: 1000,
        log: true,
      },
      {
        name: "Build",
        state: "running",
        startedAt: at(102),
        usualMs: 47_000,
        tasks: [
          {
            name: "client",
            state: "running",
            startedAt: at(102),
            usualMs: 38_000,
            log: true,
            lines: ["two", "three", "four"],
          },
          { name: "server", state: "pending", usualMs: 8000 },
        ],
      },
      { name: "Push", state: "pending", usualMs: 3000 },
    ]);

    // Without a job, only what moves: the passed one is not there.
    expect((await list(w)).map((it) => it.number)).toEqual([2]);
  });

  it("marks where a failed run stopped, and reads a step's log by its place", async ({
    expect,
  }) => {
    w = await boot();
    const jobId = randomUUID();
    const { run } = await startRun(w, {
      number: 1,
      status: "failed",
      startedByJobId: jobId,
      from: 0,
      to: 9,
      log: [
        "::group::0:Install",
        "262 packages",
        "::endgroup::0:0:1000",
        "::group::1:Build",
        "no such file",
        "::endgroup::1:1:8000",
      ],
    });
    const [read] = await list(w, [jobId]);
    expect(read?.status).toBe("failed");
    expect(read?.jobs[0]?.steps.map((it) => it.state)).toEqual([
      "passed",
      "failed",
      "skipped",
    ]);
    expect(read?.jobs[0]?.steps[1]?.lines).toEqual(["no such file"]);
    // Its steps have no usual time: nothing passed yet.
    expect(read?.usualMs).toBeUndefined();

    const ciJob = (await w.probe.ciJobs.findOne({
      where: { runId: { eq: run.id } },
    }))!;
    const log = await w.alepha.inject(JobCiRunController).getJobCiStepLog.run(
      {
        params: { projectId: w.projectId },
        query: { ci: "lore", ciJobId: ciJob.id, step: 0 },
      },
      { user: w.owner },
    );
    expect(log.lines).toEqual(["262 packages"]);
  });

  it("does not answer another project's runs", async ({ expect }) => {
    w = await boot();
    const jobId = randomUUID();
    const { run } = await startRun(w, {
      number: 1,
      status: "running",
      startedByJobId: jobId,
      from: 0,
      log: ["::group::0:Install"],
    });
    const ciJob = (await w.probe.ciJobs.findOne({
      where: { runId: { eq: run.id } },
    }))!;
    const other = { params: { projectId: w.projectId + 1 } };
    const controller = w.alepha.inject(JobCiRunController);
    await expect(
      controller.listJobCiRuns.run(
        { ...other, query: { jobIds: jobId } },
        { user: w.owner },
      ),
    ).rejects.toThrow();
    await expect(
      controller.getJobCiStepLog.run(
        { ...other, query: { ci: "lore", ciJobId: ciJob.id, step: 0 } },
        { user: w.owner },
      ),
    ).rejects.toThrow();
  });
});
