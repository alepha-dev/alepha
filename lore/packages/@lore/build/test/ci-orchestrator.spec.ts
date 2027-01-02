import { join } from "node:path";

import {
  HostJobService,
  HostJobSpecService,
  MachineCommandTransport,
  MachineConsoleService,
  ProjectController,
  ProjectRepositoryService,
  ForgePushWebhookService,
  type WorkflowRunChange,
} from "@lore/core/api";
import {
  hostJobs,
  type Machine,
  machineCommands,
  projects,
} from "@lore/core/schemas";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { AuditService } from "alepha/api/audits";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  CiSchedulerService,
  CiSecretService,
  codeCiJobs,
  codeCiRuns,
  codeCommitStatuses,
  GitRepositoryService,
  LoreCodeForgeProvider,
} from "../src/api/index.ts";
import type { CiPipelineJob } from "../src/api/schemas/ciPipelineJobSchema.ts";
import { ciDispatched } from "../src/testing/index.ts";
import {
  bootCodeRepo,
  type CodeRepoContext,
  GitHistory,
} from "./fixtures/codeRepo.ts";

class RecordingTransport extends MachineCommandTransport {
  public readonly pushed: Array<{ machineId: string; frame: unknown }> = [];
  override async push(
    machine: Machine,
    frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    this.pushed.push({ machineId: machine.id, frame });
    return true;
  }
}

class OrchestratorProbe {
  public readonly runs = $repository(codeCiRuns);
  public readonly ciJobs = $repository(codeCiJobs);
  public readonly hostJobs = $repository(hostJobs);
  public readonly commands = $repository(machineCommands);
  public readonly projects = $repository(projects);
  public readonly statuses = $repository(codeCommitStatuses);
}

type MachineRunnersPart = Parameters<typeof setTestRunners>[2];

async function bootCiWorld(): Promise<
  CodeRepoContext & { probe: OrchestratorProbe }
> {
  const ctx = await bootCodeRepo({
    probes: [OrchestratorProbe],
    providers: [{ provide: MachineCommandTransport, use: RecordingTransport }],
  });
  return { ...ctx, probe: ctx.alepha.inject(OrchestratorProbe) };
}

describe("Lore CI orchestrator, DAG scheduler & status sync (#Q5507)", () => {
  let ctx: (CodeRepoContext & { probe: OrchestratorProbe }) | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
  });

  async function finishHostJob(
    world: CodeRepoContext & { probe: OrchestratorProbe },
    hostJobId: string,
    status: "done" | "failed",
    extras?: {
      reason?: string;
      ciSteps?: Array<{
        index: number;
        name: string;
        status: "succeeded" | "failed" | "skipped" | "timed_out" | "cancelled";
        exitCode?: number;
        durationMs: number;
      }>;
    },
  ) {
    const row = await world.probe.hostJobs.getById(hostJobId);
    if (!row.commandId || !row.machineId) {
      throw new Error(`Host job ${hostJobId} has no commandId or machineId`);
    }
    await ackMachineCommand(world.alepha, row.machineId, {
      id: row.commandId,
      status: "running",
    });
    await ackMachineCommand(world.alepha, row.machineId, {
      id: row.commandId,
      status,
      ...(extras?.reason ? { reason: extras.reason } : {}),
      ...(extras?.ciSteps
        ? {
            outcome: {
              status: status === "done" ? "done" : "failed",
              exitCode: status === "done" ? 0 : 1,
              ciSteps: extras.ciSteps,
            },
          }
        : {}),
    });
  }

  async function connectRepo(world: CodeRepoContext) {
    const forge = world.alepha.inject(LoreCodeForgeProvider);
    const projectRepos = world.alepha.inject(ProjectRepositoryService);
    const repoInfo = await forge.getProjectRepository(
      world.projectId,
      { id: world.repository.id },
      { baseUrl: "http://localhost" },
    );
    await projectRepos.connectAccountless({
      projectId: world.projectId,
      user: world.owner,
      provider: "lore",
      baseUrl: "http://localhost",
      repository: repoInfo,
      cloneUrl: `http://localhost/${world.projectSlug}.git`,
    });
  }

  it("fans out parallel DAG jobs across 2 pool machines on the write lane, advances downstream needs, and syncs code_commit_statuses", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const forge = ctx.alepha.inject(LoreCodeForgeProvider);

    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-a",
    });
    const m2 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-b",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await setTestRunners(ctx.alepha, m2.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });

    const machineConsole = ctx.alepha.inject(MachineConsoleService);
    // The older machine is Spare: the Auto one takes the first job, and the
    // second, with the Auto one's slot given this pass, falls back (#Q6753).
    await machineConsole.setNewRuns(ctx.projectId, m1.id, "spare");

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.checkout("-b", "feat/dag");
    const headSha = ctx.history.commit("feat", {
      "src/app.ts": "export const x = 1;\n",
    });
    ctx.history.push();

    await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { pull_request: {}, dispatch: {} },
        jobs: {
          lint: { steps: [{ name: "Lint", run: "echo lint" }] },
          test: { steps: [{ name: "Test", run: "echo test" }] },
          package: {
            needs: ["lint", "test"],
            steps: [{ name: "Package", run: "echo pkg" }],
          },
        },
      },
      ctx.owner,
    );

    const conn = await ctx.alepha
      .inject(ProjectRepositoryService)
      .latestOf(ctx.projectId);
    expect(await forge.hasCiPipelines(conn!)).toBe(true);

    await orchestrator.dispatch(
      ctx.projectId,
      "verify",
      { ref: "feat/dag" },
      ctx.owner,
    );

    const runs = await orchestrator.listRuns(ctx.projectId, {});
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run.runNumber).toBe(1);
    expect(run.event).toBe("dispatch");
    expect(run.sha).toBe(headSha);

    const detail1 = await orchestrator.getRun(ctx.projectId, run.id);
    const lintJob = detail1.jobs.find((j) => j.jobKey === "lint")!;
    const testJob = detail1.jobs.find((j) => j.jobKey === "test")!;
    const pkgJob = detail1.jobs.find((j) => j.jobKey === "package")!;

    expect(lintJob.status).toBe("running");
    expect(testJob.status).toBe("running");
    expect(pkgJob.status).toBe("queued");
    expect(new Set([lintJob.machineId, testJob.machineId])).toEqual(
      new Set([m1.id, m2.id]),
    );
    expect(lintJob.machineId).toBe(m2.id);

    // Complete lint -> package stays queued until test finishes.
    await finishHostJob(ctx, lintJob.hostJobId!, "done", {
      ciSteps: [
        {
          index: 0,
          name: "Lint",
          status: "succeeded",
          exitCode: 0,
          durationMs: 120,
        },
      ],
    });
    const detail2 = await orchestrator.getRun(ctx.projectId, run.id);
    expect(detail2.jobs.find((j) => j.jobKey === "lint")?.status).toBe(
      "succeeded",
    );
    expect(
      detail2.jobs.find((j) => j.jobKey === "lint")?.stepsSummary,
    ).toHaveLength(1);
    expect(detail2.jobs.find((j) => j.jobKey === "package")?.status).toBe(
      "queued",
    );

    // Complete test -> package dispatches!
    await finishHostJob(ctx, testJob.hostJobId!, "done");
    const detail3 = await orchestrator.getRun(ctx.projectId, run.id);
    const pkgRunning = detail3.jobs.find((j) => j.jobKey === "package")!;
    expect(pkgRunning.status).toBe("running");
    expect(pkgRunning.hostJobId).toBeTruthy();

    // Complete package -> run succeeds and all 3 commit statuses are passing!
    await finishHostJob(ctx, pkgRunning.hostJobId!, "done");
    const detail4 = await orchestrator.getRun(ctx.projectId, run.id);
    expect(detail4.status).toBe("succeeded");
    const statusesFinal = await ctx.probe.statuses.findMany({
      where: { repositoryId: { eq: ctx.repository.id }, sha: { eq: headSha } },
    });
    expect(statusesFinal).toHaveLength(3);
    expect(statusesFinal.every((s) => s.state === "passing")).toBe(true);
    const expectedPrefix = `/${ctx.projectSlug}/settings/pipelines/runs/${run.id}?job=`;
    expect(
      statusesFinal.every((s) => s.targetUrl?.startsWith(expectedPrefix)),
    ).toBe(true);
  });

  it("supports parentJobId child CI dispatch, queued-run promotion, and refuses defaultBranch or non-running parent", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const hostJobsSvc = ctx.alepha.inject(HostJobService);
    const specService = ctx.alepha.inject(HostJobSpecService);

    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-child",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });

    const mainSha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.checkout("-b", "feat/child");
    const headSha = ctx.history.commit("child commit", { "a.txt": "hello\n" });
    ctx.history.push();

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "pr-check",
        name: "PR Check",
        triggers: { pull_request: {}, dispatch: {} },
        jobs: {
          check: { steps: [{ name: "Check", run: "echo ok" }] },
        },
      },
      ctx.owner,
    );

    const parent = await hostJobsSvc.start({
      projectId: ctx.projectId,
      machineId: m1.id,
      kind: "agent",
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "child-test",
        source: { mode: "write", branch: "feat/child" },
        prompt: "work feature",
        timeoutSeconds: 600,
      },
    });
    const parentRow = await ctx.probe.hostJobs.getById(parent.id);
    await ackMachineCommand(ctx.alepha, parentRow.machineId!, {
      id: parentRow.commandId!,
      status: "running",
    });

    // Dispatch a standalone run while m1's write lane is occupied -> stays queued.
    await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "feat/child" },
      ctx.owner,
    );
    const beforePromote = await orchestrator.listRuns(ctx.projectId, {});
    expect(beforePromote).toHaveLength(1);
    expect(beforePromote[0].status).toBe("queued");

    // runChild promotes the queued run instead of duplicating it!
    const promoted = await orchestrator.runChild({
      projectId: ctx.projectId,
      pipelineSlug: pipeline.slug,
      ref: "feat/child",
      sha: headSha,
      parentJobId: parent.id,
      user: ctx.owner,
    });
    expect(promoted.id).toBe(beforePromote[0].id);
    expect(promoted.parentJobId).toBe(parent.id);
    expect(promoted.jobs[0].status).toBe("running");
    expect(promoted.jobs[0].machineId).toBe(m1.id);
    expect(promoted.jobs[0].hostJobId).toBeTruthy();

    const childHostJob = await hostJobsSvc.getRow(promoted.jobs[0].hostJobId!);
    const spec = (await specService.spec(
      childHostJob,
      "http://localhost:3000",
    )) as Record<string, unknown>;
    expect(spec.kind).toBe("ci");
    expect(spec.parentCommandId).toBe(parentRow.commandId);
    expect(spec.lane).toBe("write");

    await expect(
      orchestrator.runChild({
        projectId: ctx.projectId,
        pipelineSlug: pipeline.slug,
        ref: "main",
        sha: mainSha,
        parentJobId: parent.id,
        user: ctx.owner,
      }),
    ).rejects.toThrow(/default branch/i);

    // A newer commit gets a run of its own, pending at once on the commit,
    // and leaves the older run alone (#Q6033).
    const nextSha = ctx.history.commit("next", { "a.txt": "again\n" });
    ctx.history.push();
    const next = await orchestrator.runChild({
      projectId: ctx.projectId,
      pipelineSlug: pipeline.slug,
      ref: "feat/child",
      parentJobId: parent.id,
      user: ctx.owner,
    });
    expect(next.id).not.toBe(promoted.id);
    expect(next.event).toBe("child");
    expect(next.sha).toBe(nextSha);
    const pending = await ctx.probe.statuses.findMany({
      where: { repositoryId: { eq: ctx.repository.id }, sha: { eq: nextSha } },
    });
    expect(pending.map((s) => s.state)).toEqual(["pending"]);
    const older = await orchestrator.getRun(ctx.projectId, promoted.id);
    expect(older.status).toBe("running");
  });

  it("skips a push no path filter matches, without creating commit statuses", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);

    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-c",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });

    const mainSha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    await pipelines.create(
      ctx.projectId,
      {
        slug: "src-verify",
        name: "Src Verify",
        triggers: {
          push: { branches: ["docs/*", "feat/*"], paths: ["src/**"] },
        },
        jobs: {
          test: { steps: [{ name: "Test", run: "echo test" }] },
        },
      },
      ctx.owner,
    );

    // 1. A docs-only push triggers 0 runs and 0 commit statuses.
    ctx.history.checkout("-b", "docs/readme");
    const docsSha = ctx.history.commit("docs", { "docs/guide.md": "hi\n" });
    ctx.history.push();
    await orchestrator.onPush(
      ctx.repository,
      [{ ref: "refs/heads/docs/readme", oldId: mainSha, newId: docsSha }],
      ctx.owner,
    );
    await ciDispatched(ctx.alepha);
    expect(await orchestrator.listRuns(ctx.projectId, {})).toHaveLength(0);
    expect(
      await ctx.probe.statuses.findMany({
        where: {
          repositoryId: { eq: ctx.repository.id },
          sha: { eq: docsSha },
        },
      }),
    ).toHaveLength(0);

    // 2. A push that changes src triggers a run.
    ctx.history.checkout("main");
    ctx.history.checkout("-b", "feat/code");
    const sha1 = ctx.history.commit("a", {
      "src/a.ts": "export const a = 1;\n",
    });
    ctx.history.push();
    await orchestrator.onPush(
      ctx.repository,
      [{ ref: "refs/heads/feat/code", oldId: mainSha, newId: sha1 }],
      ctx.owner,
    );
    await ciDispatched(ctx.alepha);
    const runs = await orchestrator.listRuns(ctx.projectId, {});
    expect(runs).toHaveLength(1);
    expect(runs[0].sha).toBe(sha1);
  });

  it("enforces protectedOnly secrets at pull time, supports rerunFailed, skips downstream jobs on failure, and emits workflow_run.failed on default branch", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const secrets = ctx.alepha.inject(CiSecretService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const specService = ctx.alepha.inject(HostJobSpecService);
    const hostJobsSvc = ctx.alepha.inject(HostJobService);
    const pushes = ctx.alepha.inject(ForgePushWebhookService);

    // Connect this Lore repo to the project so workflow_run.failed emits.
    await connectRepo(ctx);

    const workflowEvents: WorkflowRunChange[] = [];
    pushes.onWorkflowRun(async (change) => {
      workflowEvents.push(change);
    });

    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-sec",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });

    const mainSha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.checkout("-b", "feat/sec");
    ctx.history.commit("feat", { "x.txt": "x\n" });
    ctx.history.push();

    await secrets.set(
      ctx.projectId,
      "PUBLIC_TOKEN",
      { value: "pub-123", protectedOnly: false },
      ctx.owner,
    );
    await secrets.set(
      ctx.projectId,
      "DEPLOY_KEY",
      { value: "super-secret-456", protectedOnly: true },
      ctx.owner,
    );

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "release",
        name: "Release",
        triggers: {
          push: { branches: ["main"] },
          pull_request: {},
          dispatch: {},
        },
        jobs: {
          build: {
            secrets: ["PUBLIC_TOKEN"],
            steps: [{ name: "Build", run: "echo build" }],
          },
          deploy: {
            needs: ["build"],
            secrets: ["PUBLIC_TOKEN", "DEPLOY_KEY"],
            steps: [{ name: "Deploy", run: "echo deploy" }],
          },
        },
      },
      ctx.owner,
    );

    // 1. A branch run must NOT receive protectedOnly secret DEPLOY_KEY.
    const branchRun = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "feat/sec" },
      ctx.owner,
    );
    const branchBuildJob = branchRun.jobs.find((j) => j.jobKey === "build")!;
    await finishHostJob(ctx, branchBuildJob.hostJobId!, "done");

    const branchAfterBuild = await orchestrator.getRun(
      ctx.projectId,
      branchRun.id,
    );
    const branchDeployJob = branchAfterBuild.jobs.find(
      (j) => j.jobKey === "deploy",
    )!;
    const branchDeployHostJob = await hostJobsSvc.getRow(
      branchDeployJob.hostJobId!,
    );
    expect(JSON.stringify(branchDeployHostJob.input)).not.toContain("pub-123");
    expect(JSON.stringify(branchDeployHostJob.input)).not.toContain(
      "super-secret-456",
    );

    // Build job (non-protected secret only) receives PUBLIC_TOKEN.
    const branchBuildHostJob = await hostJobsSvc.getRow(
      branchBuildJob.hostJobId!,
    );
    const branchBuildSpec = (await specService.spec(
      branchBuildHostJob,
      "http://localhost:3000",
    )) as { secrets?: Record<string, string> };
    expect(branchBuildSpec.secrets).toEqual({ PUBLIC_TOKEN: "pub-123" });

    // Deploy job (references protectedOnly DEPLOY_KEY) MUST be refused on a branch!
    await expect(
      specService.spec(branchDeployHostJob, "http://localhost:3000"),
    ).rejects.toThrow(/protected/i);

    // 2. Default-branch push run DOES receive DEPLOY_KEY; failure emits workflow_run.failed.
    await orchestrator.onPush(
      ctx.repository,
      [{ ref: "refs/heads/main", oldId: "0".repeat(40), newId: mainSha }],
      ctx.owner,
    );
    await ciDispatched(ctx.alepha);
    const mainRuns = await orchestrator.listRuns(ctx.projectId, {
      pipelineSlug: pipeline.slug,
      event: "push",
    });
    const mainRun = mainRuns[0];
    const mainDetail1 = await orchestrator.getRun(ctx.projectId, mainRun.id);
    const mainBuild = mainDetail1.jobs.find((j) => j.jobKey === "build")!;
    await finishHostJob(ctx, mainBuild.hostJobId!, "done");

    const mainDetail2 = await orchestrator.getRun(ctx.projectId, mainRun.id);
    const mainDeploy = mainDetail2.jobs.find((j) => j.jobKey === "deploy")!;
    const mainDeployHostJob = await hostJobsSvc.getRow(mainDeploy.hostJobId!);
    const mainSpec = (await specService.spec(
      mainDeployHostJob,
      "http://localhost:3000",
    )) as { secrets?: Record<string, string> };
    expect(mainSpec.secrets).toEqual({
      PUBLIC_TOKEN: "pub-123",
      DEPLOY_KEY: "super-secret-456",
      // A protected run's own credentials (#Q5852).
      LORE_API_KEY: expect.stringMatching(/^ak_lorerun_/),
      LORE_GIT_TOKEN: expect.stringMatching(/^lgt_/),
    });

    await finishHostJob(ctx, mainDeploy.hostJobId!, "failed", {
      reason: "deploy failed",
    });
    const mainFailed = await orchestrator.getRun(ctx.projectId, mainRun.id);
    expect(mainFailed.status).toBe("failed");
    expect(workflowEvents).toHaveLength(1);
    expect(workflowEvents[0].conclusion).toBe("failure");
    expect(workflowEvents[0].id).toBe(mainRun.runNumber);

    // 3. rerunFailed creates a NEW run with rerunOfRunId, preserving build as succeeded!
    const rerun = await orchestrator.rerun(
      ctx.projectId,
      mainRun.id,
      { failedOnly: true },
      ctx.owner,
    );
    expect(rerun.id).not.toBe(mainRun.id);
    expect(rerun.rerunOfRunId).toBe(mainRun.id);
    expect(rerun.jobs.find((j) => j.jobKey === "build")?.status).toBe(
      "succeeded",
    );
    expect(rerun.jobs.find((j) => j.jobKey === "deploy")?.status).toBe(
      "running",
    );

    // Free the write slots from previous runs before dispatching.
    await finishHostJob(ctx, branchDeployJob.hostJobId!, "failed");
    await finishHostJob(
      ctx,
      rerun.jobs.find((j) => j.jobKey === "deploy")!.hostJobId!,
      "done",
    );

    // 4. Upstream failure skips downstream jobs.
    const dispatchRun = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    const dispatchBuild = dispatchRun.jobs.find((j) => j.jobKey === "build")!;
    await finishHostJob(ctx, dispatchBuild.hostJobId!, "failed");
    const dispatchAfter = await orchestrator.getRun(
      ctx.projectId,
      dispatchRun.id,
    );
    expect(dispatchAfter.status).toBe("failed");
    expect(dispatchAfter.jobs.find((j) => j.jobKey === "deploy")?.status).toBe(
      "skipped",
    );

    const scheduler = ctx.alepha.inject(CiSchedulerService);
    expect(await scheduler.schedule(ctx.projectId)).toBe(0);
  });

  it("dispatches a queued CI job immediately when machine:inventory arrives (#Q5628)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    // Machine connected (hello) before reporting any runners inventory.
    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "late-inventory-runner",
      runners: false,
    });

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "check",
        name: "Check",
        triggers: { dispatch: {} },
        jobs: {
          verify: { steps: [{ name: "Verify", run: "echo ok" }] },
        },
      },
      ctx.owner,
    );

    const dispatched = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    const queuedJob = dispatched.jobs.find((j) => j.jobKey === "verify")!;
    expect(queuedJob.status).toBe("queued");
    expect(queuedJob.machineId).toBeFalsy();

    // `machine:hello` without runners inventory leaves the job queued.
    await ctx.alepha.events.emit("machine:hello", { machineId: machine.id });
    const afterHello = await orchestrator.getRun(ctx.projectId, dispatched.id);
    expect(afterHello.jobs.find((j) => j.jobKey === "verify")?.status).toBe(
      "queued",
    );

    // Once runners inventory is persisted and `machine:inventory` fires,
    // CiSchedulerService dispatches the queued job immediately.
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await ctx.alepha.events.emit("machine:inventory", {
      machineId: machine.id,
    });

    const afterInventory = await orchestrator.getRun(
      ctx.projectId,
      dispatched.id,
    );
    const runningJob = afterInventory.jobs.find((j) => j.jobKey === "verify")!;
    expect(runningJob.status).toBe("running");
    expect(runningJob.machineId).toBe(machine.id);
    expect(runningJob.hostJobId).toBeTruthy();
  });

  it("dispatches queued CI for a borrower project as soon as a shared machine write slot frees on host:job:ended or host:job:busy (#Q5692)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const machineConsole = ctx.alepha.inject(MachineConsoleService);
    const hostJobsSvc = ctx.alepha.inject(HostJobService);
    const repoService = ctx.alepha.inject(GitRepositoryService);

    // Create a second project sharing the same machine via lending.
    const borrower = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title: `Borrower ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "build" as const }],
          },
        },
        { user: ctx.owner },
      );
    const borrowerProjectId = borrower.data.id;
    const borrowerRepo = await repoService.requireByProject(borrowerProjectId);

    const borrowerHistory = new GitHistory(
      join(ctx.dir, "work-borrower"),
      ctx.backend.pathOf(borrowerRepo.backendRef),
    );
    borrowerHistory.commit("init", { "README.md": "borrower\n" });
    borrowerHistory.push();

    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "shared-runner",
    });
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await machineConsole.lend(machine, borrowerProjectId, ctx.owner);

    const borrowerPipeline = await pipelines.create(
      borrowerProjectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { dispatch: {} },
        jobs: {
          check: { steps: [{ name: "Check", run: "echo ok" }] },
        },
      },
      ctx.owner,
    );

    // 1. Project A occupies the single write slot with a non-CI write job.
    const ownerJob = await hostJobsSvc.start({
      projectId: ctx.projectId,
      machineId: machine.id,
      kind: "agent",
      startedBy: ctx.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "owner-write-1",
        source: { mode: "write", branch: "feat/owner-1" },
        prompt: "work on project A",
        timeoutSeconds: 600,
      },
    });
    const ownerJobRow = await ctx.probe.hostJobs.getById(ownerJob.id);
    await ackMachineCommand(ctx.alepha, machine.id, {
      id: ownerJobRow.commandId!,
      status: "running",
    });

    // Project B dispatches CI -> stays queued because Project A holds the slot.
    const run1 = await orchestrator.dispatch(
      borrowerProjectId,
      borrowerPipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    expect(run1.jobs[0]!.status).toBe("queued");

    // Project A's write job ends -> host:job:ended wakes Project B's queued CI immediately.
    await finishHostJob(ctx, ownerJob.id, "done");

    const run1AfterEnd = await orchestrator.getRun(borrowerProjectId, run1.id);
    const run1Job = run1AfterEnd.jobs[0]!;
    expect(run1Job.status).toBe("running");
    expect(run1Job.machineId).toBe(machine.id);
    expect(run1Job.hostJobId).toBeTruthy();

    // Finish run 1 so the slot is free again.
    await finishHostJob(ctx, run1Job.hostJobId!, "done");

    // 2. Project A starts another write job, then Bay reports STEP_BUSY ->
    // host:job:busy must NOT re-dispatch back onto the busy machine, and must
    // immediately fail over to another free shared machine in the pool.
    const ownerBusyJob = await hostJobsSvc.start({
      projectId: ctx.projectId,
      machineId: machine.id,
      kind: "agent",
      startedBy: ctx.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "owner-write-2",
        source: { mode: "write", branch: "feat/owner-2" },
        prompt: "work on project A again",
        timeoutSeconds: 600,
      },
    });
    const busyRow = await ctx.probe.hostJobs.getById(ownerBusyJob.id);
    await ackMachineCommand(ctx.alepha, machine.id, {
      id: busyRow.commandId!,
      status: "running",
    });

    const run2 = await orchestrator.dispatch(
      borrowerProjectId,
      borrowerPipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    expect(run2.jobs[0]!.status).toBe("queued");

    // With only the busy machine in the pool, STEP_BUSY must not tight-loop onto it.
    await ackMachineCommand(ctx.alepha, machine.id, {
      id: busyRow.commandId!,
      status: "failed",
      step: "busy",
      reason: "write lane busy",
    });
    const run2StillQueued = await orchestrator.getRun(
      borrowerProjectId,
      run2.id,
    );
    expect(run2StillQueued.jobs[0]!.status).toBe("queued");

    // Add a second free shared machine; when machine reports STEP_BUSY on another
    // write job, borrower's queued CI immediately dispatches onto machine2.
    const machine2 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "shared-runner-2",
    });
    await setTestRunners(ctx.alepha, machine2.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await machineConsole.lend(machine2, borrowerProjectId, ctx.owner);

    const ownerBusyJob2 = await hostJobsSvc.start({
      projectId: ctx.projectId,
      machineId: machine.id,
      kind: "agent",
      startedBy: ctx.owner.id,
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "owner-write-3",
        source: { mode: "write", branch: "feat/owner-3" },
        prompt: "work on project A third time",
        timeoutSeconds: 600,
      },
    });
    const busyRow2 = await ctx.probe.hostJobs.getById(ownerBusyJob2.id);
    await ackMachineCommand(ctx.alepha, machine.id, {
      id: busyRow2.commandId!,
      status: "running",
    });
    await ackMachineCommand(ctx.alepha, machine.id, {
      id: busyRow2.commandId!,
      status: "failed",
      step: "busy",
      reason: "write lane busy",
    });

    const run2AfterFailover = await orchestrator.getRun(
      borrowerProjectId,
      run2.id,
    );
    expect(run2AfterFailover.jobs[0]!.status).toBe("running");
    expect(run2AfterFailover.jobs[0]!.machineId).toBe(machine2.id);
    expect(run2AfterFailover.jobs[0]!.hostJobId).toBeTruthy();
  });

  it("filters out pre-1.3.0 Bay runners and surfaces queue-wait diagnostic reasons (#Q5679)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { dispatch: {} },
        jobs: {
          test: { steps: [{ name: "Test", run: "echo test" }] },
        },
      },
      ctx.owner,
    );

    // 1. No attached runner -> queued with diagnostic reason.
    const run1 = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    expect(run1.status).toBe("queued");
    expect(run1.queueReason).toContain("No runner machine attached");

    // 2. Attach a pre-1.3.0 Bay runner (1.2.1): never dispatched, reason names it.
    const oldMachine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "old-bay-runner",
      version: "1.2.1",
    });
    await setTestRunners(ctx.alepha, oldMachine.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });
    await ctx.alepha.events.emit("machine:inventory", {
      machineId: oldMachine.id,
    });

    const afterOld = await orchestrator.getRun(ctx.projectId, run1.id);
    expect(afterOld.status).toBe("queued");
    expect(afterOld.jobs[0]!.status).toBe("queued");
    expect(afterOld.queueReason).toContain("1.3.0");
    expect(afterOld.queueReason).toContain("old-bay-runner (1.2.1)");

    const listedAfterOld = await orchestrator.listRuns(ctx.projectId, {});
    expect(listedAfterOld[0]!.queueReason).toContain("old-bay-runner (1.2.1)");

    // 3. Attach a Bay 1.3.0 runner with 1 write slot -> run1 dispatches,
    //    and a second queued run reports "1/1 write" busy.
    const newMachine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "new-bay-runner",
      version: "1.3.0",
    });
    await setTestRunners(ctx.alepha, newMachine.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await ctx.alepha.events.emit("machine:inventory", {
      machineId: newMachine.id,
    });

    const afterNew = await orchestrator.getRun(ctx.projectId, run1.id);
    expect(afterNew.status).toBe("running");
    expect(afterNew.jobs[0]!.machineId).toBe(newMachine.id);
    expect(afterNew.queueReason).toBeUndefined();

    const run2 = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    expect(run2.status).toBe("queued");
    expect(run2.queueReason).toContain("1/1 write");
  });

  /**
   * Two free machines, `runner-a` the one tried first, and a pipeline.
   */
  const twoRunners = async (
    jobs: Record<string, CiPipelineJob>,
    docker: {
      a?: MachineRunnersPart["docker"];
      b?: MachineRunnersPart["docker"];
    } = {},
  ) => {
    const world = await bootCiWorld();
    ctx = world;
    await connectRepo(world);
    world.history.commit("init", { "README.md": "v1\n" });
    world.history.push();
    const report = async (id: string, part: MachineRunnersPart) => {
      await setTestRunners(world.alepha, id, {
        lanes: { write: 1, read: 1, chat: 1 },
        ...part,
      });
    };
    const make = async (slug: string, it: MachineRunnersPart["docker"]) => {
      const machine = await createTestMachine(world.alepha, {
        projectId: world.projectId,
        slug,
        version: "1.3.0",
      });
      await report(machine.id, { docker: it });
      return machine;
    };
    const a = await make("runner-a", docker.a);
    const b = await make("runner-b", docker.b);
    const pipeline = await world.alepha.inject(CiPipelineService).create(
      world.projectId,
      {
        slug: "images",
        name: "Images",
        triggers: { dispatch: {}, pull_request: {} },
        jobs,
      },
      world.owner,
    );
    const orchestrator = world.alepha.inject(CiOrchestratorService);
    const start = () =>
      orchestrator.dispatch(
        world.projectId,
        pipeline.slug,
        { ref: "main" },
        world.owner,
      );
    return { world, a, b, report, orchestrator, start };
  };

  it("holds a job for the machine it names, says so, and lets the others go (#Q6725)", async ({
    expect,
  }) => {
    const { world, a, b, orchestrator, start } = await twoRunners({
      image: {
        machine: "runner-b",
        steps: [{ name: "Build", run: "docker build ." }],
      },
    });
    const first = await start();
    expect(first.jobs[0]).toMatchObject({
      status: "running",
      machineId: b.id,
    });

    // `runner-a` is free all along.
    const second = await start();
    expect(second.jobs[0]!.status).toBe("queued");
    const reason = "Waits for its machine: runner-b (busy, 1/1 write).";
    expect(second.queueReason).toBe(reason);
    expect(second.jobs[0]!.queueReason).toBe(reason);
    const [listed] = await orchestrator.listRuns(world.projectId, {});
    expect(listed!.queueReason).toBe(reason);
    await world.alepha.inject(CiSchedulerService).schedule();
    expect(
      (await orchestrator.getRun(world.projectId, second.id)).jobs[0]!.status,
    ).toBe("queued");

    await finishHostJob(world, first.jobs[0]!.hostJobId!, "done");
    const after = await orchestrator.getRun(world.projectId, second.id);
    expect(after.jobs[0]).toMatchObject({ status: "running", machineId: b.id });
    expect(after.jobs[0]!.queueReason).toBeUndefined();
    expect(after.jobs[0]!.machineId).not.toBe(a.id);
  });

  it("names the machine a job waits for when the project has none of that name, on a run already going (#Q6725)", async ({
    expect,
  }) => {
    const { start } = await twoRunners({
      check: { steps: [{ name: "Check", run: "true" }] },
      image: {
        machine: "gone",
        steps: [{ name: "Build", run: "docker build ." }],
      },
      publish: { needs: ["image"], steps: [{ name: "Push", run: "true" }] },
    });
    const run = await start();
    const by = new Map(run.jobs.map((it) => [it.jobKey, it]));
    expect(run.status).toBe("running");
    expect(run.queueReason).toBeUndefined();
    expect(by.get("check")!.status).toBe("running");
    expect(by.get("image")!.queueReason).toBe(
      'Waits for machine "gone", which is not attached to this project or runs no jobs.',
    );
    // It waits for a job, which its `needs` says.
    expect(by.get("publish")!.queueReason).toBeUndefined();
  });

  it("gives a job that uses Docker only to a machine whose jobs reach it (#Q6725)", async ({
    expect,
  }) => {
    const { world, a, b, report, orchestrator, start } = await twoRunners(
      {
        image: {
          docker: true,
          steps: [{ name: "Build", run: "docker build ." }],
        },
      },
      { a: { installed: true, jobs: false } },
    );
    const run = await start();
    expect(run.jobs[0]!.status).toBe("queued");
    expect(run.queueReason).toBe(
      "Waits for a machine whose jobs can use Docker: runner-a (Docker access is off for its jobs), runner-b (its Bay is too old to say if jobs reach Docker).",
    );

    await report(b.id, { docker: { installed: true, jobs: true } });
    await world.alepha.events.emit("machine:inventory", { machineId: b.id });
    const after = await orchestrator.getRun(world.projectId, run.id);
    expect(after.jobs[0]).toMatchObject({ status: "running", machineId: b.id });
    expect(after.jobs[0]!.machineId).not.toBe(a.id);
  });

  it("keeps a job with services off a machine without Docker, and asks no more of the others (#Q6725)", async ({
    expect,
  }) => {
    const services = { db: { image: "postgres:17", ports: [5432] } };
    const { a, b, start } = await twoRunners(
      { test: { services, steps: [{ name: "Test", run: "true" }] } },
      {
        a: { installed: false, jobs: false },
        // Bay starts the services: its jobs need no access of their own.
        b: { installed: true, jobs: false },
      },
    );
    const run = await start();
    expect(run.jobs[0]).toMatchObject({ status: "running", machineId: b.id });
    expect(run.jobs[0]!.machineId).not.toBe(a.id);
    expect((await start()).queueReason).toBe(
      "Waits for a machine with Docker, for its services: runner-b (busy, 1/1 write).",
    );
  });

  it("means the project's own machine by a slug a borrowed one has too (#Q6725)", async ({
    expect,
  }) => {
    const { world, b, start } = await twoRunners({
      image: {
        machine: "runner-b",
        steps: [{ name: "Build", run: "docker build ." }],
      },
    });
    const other = await world.alepha
      .inject(ProjectController)
      .createProject.fetch(
        { body: { title: `Lender ${crypto.randomUUID().slice(0, 8)}` } },
        { user: world.owner },
      );
    const borrowed = await createTestMachine(world.alepha, {
      projectId: other.data.id,
      slug: "runner-b",
      version: "1.3.0",
      lendTo: [world.projectId],
    });
    await setTestRunners(world.alepha, borrowed.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    const first = await start();
    expect(first.jobs[0]!.machineId).toBe(b.id);
    // The borrowed one is free, and is not the one meant.
    expect((await start()).queueReason).toBe(
      "Waits for its machine: runner-b (busy, 1/1 write).",
    );
  });

  it("refuses to run a job of another machine inside the job that asks (#Q6725)", async ({
    expect,
  }) => {
    const { world, a, orchestrator } = await twoRunners({
      image: {
        machine: "runner-b",
        steps: [{ name: "Build", run: "docker build ." }],
      },
    });
    const sha = world.history.commit("work", { "a.txt": "a\n" });
    world.history.push();
    const parent = await world.alepha.inject(HostJobService).start({
      projectId: world.projectId,
      machineId: a.id,
      kind: "agent",
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "child-test",
        source: { mode: "write", branch: "q/1" },
        prompt: "work",
        timeoutSeconds: 600,
      },
    });
    const { commandId } = await world.probe.hostJobs.getById(parent.id);
    await ackMachineCommand(world.alepha, a.id, {
      id: commandId!,
      status: "running",
    });
    await expect(
      orchestrator.runChild({
        projectId: world.projectId,
        pipelineSlug: "images",
        ref: "q/1",
        sha,
        parentJobId: parent.id,
        user: world.owner,
      }),
    ).rejects.toThrow('runs on machine "runner-b" only');
  });

  it("leaves a By name machine to the jobs that name it, saying so, and takes a Spare one (#Q6753, #E274)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const machineConsole = ctx.alepha.inject(MachineConsoleService);
    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();
    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { dispatch: {} },
        jobs: { test: { steps: [{ name: "Test", run: "echo test" }] } },
      },
      ctx.owner,
    );
    const box = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "named-box",
    });
    await setTestRunners(ctx.alepha, box.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });
    await machineConsole.setNewRuns(ctx.projectId, box.id, "named");

    const run = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    expect(run.status).toBe("queued");
    expect(run.queueReason).toContain(
      "named-box takes only the jobs that name it",
    );

    await machineConsole.setNewRuns(ctx.projectId, box.id, "spare");
    await ctx.alepha.events.emit("machine:inventory", { machineId: box.id });
    const after = await orchestrator.getRun(ctx.projectId, run.id);
    expect(after.status).toBe("running");
    expect(after.jobs[0]!.machineId).toBe(box.id);
  });

  it("gives a By name machine the pipeline job that names it, and no other (#Q6725, #Q6753)", async ({
    expect,
  }) => {
    const { world, a, b, start } = await twoRunners({
      check: { steps: [{ name: "Check", run: "true" }] },
      image: {
        machine: "runner-b",
        steps: [{ name: "Build", run: "docker build ." }],
      },
    });
    await world.alepha
      .inject(MachineConsoleService)
      .setNewRuns(world.projectId, b.id, "named");
    const run = await start();
    const by = new Map(run.jobs.map((it) => [it.jobKey, it]));
    expect(by.get("check")).toMatchObject({
      status: "running",
      machineId: a.id,
    });
    expect(by.get("image")).toMatchObject({
      status: "running",
      machineId: b.id,
    });
  });

  it("reschedules onto a second runner on STEP_BUSY instead of self-cancelling the run (#Q5728)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const runnerA = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-a",
      version: "1.3.0",
    });
    const runnerB = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-b",
      version: "1.3.0",
    });
    await setTestRunners(ctx.alepha, runnerA.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });
    await setTestRunners(ctx.alepha, runnerB.id, {
      lanes: { write: 1, read: 1, chat: 1 },
    });

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { dispatch: {} },
        jobs: {
          build: { steps: [{ name: "Build", run: "echo build" }] },
          test: {
            needs: ["build"],
            steps: [{ name: "Test", run: "echo test" }],
          },
        },
      },
      ctx.owner,
    );

    const run = await orchestrator.dispatch(
      ctx.projectId,
      pipeline.slug,
      { ref: "main" },
      ctx.owner,
    );
    const initialBuild = run.jobs.find((j) => j.jobKey === "build")!;
    expect(initialBuild.status).toBe("running");
    expect(initialBuild.hostJobId).toBeTruthy();
    const firstHostJobId = initialBuild.hostJobId!;
    const firstMachineId = initialBuild.machineId!;
    const otherMachineId =
      firstMachineId === runnerA.id ? runnerB.id : runnerA.id;

    // First runner refuses with STEP_BUSY -> old hostJob cancelled, CI job rescheduled on other runner.
    const firstHostJob = await ctx.probe.hostJobs.getById(firstHostJobId);
    await ackMachineCommand(ctx.alepha, firstHostJob.machineId!, {
      id: firstHostJob.commandId!,
      status: "failed",
      step: "busy",
      reason: "write slot full",
    });

    const afterBusy = await orchestrator.getRun(ctx.projectId, run.id);
    expect(afterBusy.status).toBe("running");
    const rescheduledBuild = afterBusy.jobs.find((j) => j.jobKey === "build")!;
    const downstreamTest = afterBusy.jobs.find((j) => j.jobKey === "test")!;
    expect(rescheduledBuild.status).toBe("running");
    expect(rescheduledBuild.machineId).toBe(otherMachineId);
    expect(rescheduledBuild.hostJobId).toBeTruthy();
    expect(rescheduledBuild.hostJobId).not.toBe(firstHostJobId);
    expect(downstreamTest.status).toBe("queued");

    // Completing the rescheduled build unlocks and runs downstream test -> full success.
    await finishHostJob(ctx, rescheduledBuild.hostJobId!, "done");
    const afterBuild = await orchestrator.getRun(ctx.projectId, run.id);
    const runningTest = afterBuild.jobs.find((j) => j.jobKey === "test")!;
    expect(runningTest.status).toBe("running");
    await finishHostJob(ctx, runningTest.hostJobId!, "done");

    const finalRun = await orchestrator.getRun(ctx.projectId, run.id);
    expect(finalRun.status).toBe("succeeded");
  });

  describe("a CI job moved to another machine (#Q6538)", () => {
    /**
     * A CI job sent to `runner-a`, whose host job is put back in the queue:
     * another job took the slot between the schedule and the start.
     */
    async function aQueuedCiJob(
      world: CodeRepoContext & { probe: OrchestratorProbe },
    ) {
      await connectRepo(world);
      world.history.commit("init", { "README.md": "v1\n" });
      world.history.push();
      await createTestMachine(world.alepha, {
        projectId: world.projectId,
        slug: "runner-a",
      });
      const pipeline = await world.alepha.inject(CiPipelineService).create(
        world.projectId,
        {
          slug: "verify",
          name: "Verify",
          triggers: { dispatch: {} },
          jobs: { build: { steps: [{ name: "Build", run: "echo build" }] } },
        },
        world.owner,
      );
      const run = await world.alepha
        .inject(CiOrchestratorService)
        .dispatch(world.projectId, pipeline.slug, { ref: "main" }, world.owner);
      const job = run.jobs[0]!;
      await world.probe.hostJobs.updateById(job.hostJobId!, {
        status: "queued",
        commandId: null as never,
        startedAt: null as never,
      });
      return { runId: run.id, job };
    }

    it("names the new machine on its run, and still ends the run", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const orchestrator = ctx.alepha.inject(CiOrchestratorService);
      const { runId, job } = await aQueuedCiJob(ctx);
      expect(job.machineSlug).toBe("runner-a");
      const target = await createTestMachine(ctx.alepha, {
        projectId: ctx.projectId,
        slug: "runner-b",
      });

      const moved = await ctx.alepha
        .inject(HostJobService)
        .move(job.hostJobId!, target.id);

      expect(moved.status).toBe("running");
      expect(moved.machineId).toBe(target.id);
      const after = (await orchestrator.getRun(ctx.projectId, runId)).jobs[0]!;
      expect(after.machineId).toBe(target.id);
      expect(after.machineSlug).toBe("runner-b");
      expect(after.hostJobId).toBe(job.hostJobId);

      await finishHostJob(ctx, job.hostJobId!, "done");
      expect((await orchestrator.getRun(ctx.projectId, runId)).status).toBe(
        "succeeded",
      );
    });

    it("names the new machine when it moves before its run knows its host job", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const { job } = await aQueuedCiJob(ctx);
      await ctx.probe.ciJobs.updateById(job.id, { hostJobId: null as never });
      const target = await createTestMachine(ctx.alepha, {
        projectId: ctx.projectId,
        slug: "runner-b",
      });

      await ctx.alepha.inject(HostJobService).move(job.hostJobId!, target.id);

      expect((await ctx.probe.ciJobs.getById(job.id)).machineId).toBe(
        target.id,
      );
    });

    it("is refused by a machine whose Bay is too old for CI, and stays where it was", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const { runId, job } = await aQueuedCiJob(ctx);
      const old = await createTestMachine(ctx.alepha, {
        projectId: ctx.projectId,
        slug: "runner-old",
        version: "1.2.9",
      });

      await expect(
        ctx.alepha.inject(HostJobService).move(job.hostJobId!, old.id),
      ).rejects.toThrow(
        /cannot run on "runner-old": .*runs Bay 1\.2\.9, which does not support CI \(requires Bay >= 1\.3\.0\)/,
      );

      const hostJob = await ctx.probe.hostJobs.getById(job.hostJobId!);
      expect(hostJob.status).toBe("queued");
      expect(hostJob.machineId).toBe(job.machineId);
      const run = await ctx.alepha
        .inject(CiOrchestratorService)
        .getRun(ctx.projectId, runId);
      expect(run.jobs[0]!.machineSlug).toBe("runner-a");
    });
  });

  it("prevents orphan hostJobs and cancelled-job resurrection during concurrent cancel-during-dispatch (#Q5728)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const scheduler = ctx.alepha.inject(CiSchedulerService);

    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "race-runner",
      version: "1.3.0",
    });
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });

    const pipeline = await pipelines.create(
      ctx.projectId,
      {
        slug: "race",
        name: "Race",
        triggers: { dispatch: {} },
        jobs: {
          job1: { steps: [{ name: "Run", run: "echo 1" }] },
        },
      },
      ctx.owner,
    );

    // Case A: cancel runs while hostJobsPort.start() is in flight -> started hostJob is cancelled.
    const hostJobsPort = (scheduler as any).hostJobsPort;
    const origStart = hostJobsPort.start.bind(hostJobsPort);
    const origCancel = hostJobsPort.cancel.bind(hostJobsPort);
    const cancelledHostJobs: string[] = [];
    let interceptMode: "cancel-then-resolve" | "cancel-then-throw" | "none" =
      "cancel-then-resolve";

    hostJobsPort.cancel = async (id: string, by?: string) => {
      cancelledHostJobs.push(id);
      return origCancel(id, by);
    };
    hostJobsPort.start = async (input: any) => {
      if (interceptMode === "cancel-then-resolve") {
        const started = await origStart(input);
        await ctx!.probe.ciJobs.updateById(input.subjectId, {
          status: "cancelled",
        });
        return started;
      }
      if (interceptMode === "cancel-then-throw") {
        await ctx!.probe.ciJobs.updateById(input.subjectId, {
          status: "cancelled",
        });
        throw new Error("simulated dispatch failure");
      }
      return origStart(input);
    };

    try {
      const runA = await orchestrator.dispatch(
        ctx.projectId,
        pipeline.slug,
        { ref: "main" },
        ctx.owner,
      );
      expect(cancelledHostJobs).toHaveLength(1);
      const jobA = await ctx.probe.ciJobs.getById(runA.jobs[0]!.id);
      expect(jobA.status).toBe("cancelled");
      expect(jobA.hostJobId).toBeUndefined();

      // Case B: cancel runs and hostJobsPort.start() throws -> cancelled job is NOT resurrected to queued.
      interceptMode = "cancel-then-throw";
      const runB = await orchestrator.dispatch(
        ctx.projectId,
        pipeline.slug,
        { ref: "main" },
        ctx.owner,
      );
      const jobB = await ctx.probe.ciJobs.getById(runB.jobs[0]!.id);
      expect(jobB.status).toBe("cancelled");
    } finally {
      interceptMode = "none";
      hostJobsPort.start = origStart;
      hostJobsPort.cancel = origCancel;
    }
  });

  /**
   * One runner with two `write` slots and a two-job pipeline, dispatched.
   */
  async function dispatchPair(
    world: CodeRepoContext & { probe: OrchestratorProbe },
    lanes = 2,
  ) {
    await connectRepo(world);
    world.history.commit("init", { "README.md": "v1\n" });
    world.history.push();
    const machine = await createTestMachine(world.alepha, {
      projectId: world.projectId,
      slug: "cancel-runner",
      version: "1.3.0",
    });
    await setTestRunners(world.alepha, machine.id, {
      lanes: { write: lanes, read: 1, chat: 1 },
    });
    const pipeline = await world.alepha.inject(CiPipelineService).create(
      world.projectId,
      {
        slug: "pair",
        name: "Pair",
        triggers: { dispatch: {} },
        jobs: {
          one: { steps: [{ name: "Run", run: "echo 1" }] },
          two: { steps: [{ name: "Run", run: "echo 2" }] },
        },
      },
      world.owner,
    );
    return world.alepha
      .inject(CiOrchestratorService)
      .dispatch(world.projectId, pipeline.slug, { ref: "main" }, world.owner);
  }

  /**
   * Plays something once, right before the cancel's first write to the CI
   * jobs: what another request does between its reads and its writes.
   */
  function beforeCancelWrites(
    world: CodeRepoContext,
    fn: () => Promise<unknown>,
  ) {
    let played = false;
    world.alepha.events.on("repository:update:before", async (event) => {
      const data = event.data as { status?: string };
      if (
        played ||
        event.tableName !== "code_ci_jobs" ||
        data.status !== "cancelled"
      ) {
        return;
      }
      played = true;
      await fn();
    });
    return () => played;
  }

  /**
   * Whether a host job was cancelled, or its machine told to stop it.
   */
  async function wasStopped(
    world: CodeRepoContext & { probe: OrchestratorProbe },
    hostJobId: string,
  ): Promise<boolean> {
    const hostJob = await world.probe.hostJobs.getById(hostJobId);
    if (hostJob.status === "cancelled") return true;
    const stops = await world.probe.commands.findMany({
      where: { kind: { eq: "job-cancel" } },
    });
    return stops.some(
      (stop) =>
        (stop.payload as { jobCommandId?: string }).jobCommandId ===
        hostJob.commandId,
    );
  }

  it("leaves an ended run as it stands when it is cancelled (#Q6417)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const run = await dispatchPair(ctx);
    await finishHostJob(ctx, run.jobs[0]!.hostJobId!, "done");
    await finishHostJob(ctx, run.jobs[1]!.hostJobId!, "failed");

    const read = async () => ({
      run: await ctx!.probe.runs.getById(run.id),
      jobs: await ctx!.probe.ciJobs.findMany({
        where: { runId: { eq: run.id } },
        orderBy: [{ column: "jobKey", direction: "asc" }],
      }),
    });
    const before = await read();
    expect(before.run.status).toBe("failed");

    const answered = await orchestrator.cancel(
      ctx.projectId,
      run.id,
      ctx.owner,
    );

    expect(answered.status).toBe("failed");
    expect(await read()).toEqual(before);
    const audits = await ctx.alepha
      .inject(AuditService)
      .find({ type: "ci", action: "cancel" });
    expect(audits.content).toHaveLength(0);
  });

  it("keeps the real result of a job that ends during a cancel (#Q6417)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const run = await dispatchPair(ctx);
    const [one, two] = run.jobs;
    const played = beforeCancelWrites(ctx, () =>
      finishHostJob(ctx!, one!.hostJobId!, "done"),
    );

    const answered = await orchestrator.cancel(
      ctx.projectId,
      run.id,
      ctx.owner,
    );

    expect(played()).toBe(true);
    expect(answered.status).toBe("cancelled");
    expect((await ctx.probe.ciJobs.getById(one!.id)).status).toBe("succeeded");
    expect((await ctx.probe.ciJobs.getById(two!.id)).status).toBe("cancelled");
  });

  it("gives a run whose last jobs end during its cancel their result (#Q6417)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const run = await dispatchPair(ctx);
    beforeCancelWrites(ctx, async () => {
      await finishHostJob(ctx!, run.jobs[0]!.hostJobId!, "done");
      await finishHostJob(ctx!, run.jobs[1]!.hostJobId!, "done");
    });

    const answered = await orchestrator.cancel(
      ctx.projectId,
      run.id,
      ctx.owner,
    );

    expect(answered.status).toBe("succeeded");
    expect(answered.jobs.map((job) => job.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
  });

  it("starts the jobs queued at the same instant in the order of their ids (#Q6889)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const scheduler = ctx.alepha.inject(CiSchedulerService);
    const crypto = ctx.alepha.inject(CryptoProvider);
    const now = ctx.alepha.inject(DateTimeProvider).now();
    const keys = ["one", "two", "three", "four", "five", "six"];
    const run = await ctx.probe.runs.create({
      projectId: ctx.projectId,
      repositoryId: ctx.repository.id,
      runNumber: 1000,
      pipelineSlug: "verify",
      pipelineName: "Verify",
      event: "dispatch",
      ref: "main",
      sha: "a".repeat(40),
      snapshot: Object.fromEntries(
        keys.map((key) => [key, { steps: [{ name: "Run", run: "echo 1" }] }]),
      ),
    });
    // Written last to first, so the order of the rows is not the answer. Only
    // Postgres can fail this one: SQLite reads the rows through their ids.
    await ctx.probe.ciJobs.createMany(
      keys
        .map((key) => ({
          id: crypto.randomUUIDv7(now.valueOf()),
          createdAt: now.toISOString(),
          runId: run.id,
          jobKey: key,
          name: key,
        }))
        .toReversed(),
    );
    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner",
    });
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 3, read: 1, chat: 1 },
    });

    expect(await scheduler.schedule()).toBe(3);

    const started = await ctx.probe.ciJobs.findMany({
      where: { runId: { eq: run.id }, status: { eq: "running" } },
    });
    expect(started.map((job) => job.jobKey).sort()).toEqual([
      "one",
      "three",
      "two",
    ]);
  });

  it("stops the host job of a job the scheduler claims during a cancel (#Q6417)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const scheduler = ctx.alepha.inject(CiSchedulerService);
    // One slot: the second job waits in the queue.
    const run = await dispatchPair(ctx, 1);
    const waiting = run.jobs.find((job) => job.status === "queued")!;
    expect(waiting.hostJobId).toBeFalsy();

    const machine = run.jobs.find((job) => job.machineId)!.machineId!;
    const played = beforeCancelWrites(ctx, async () => {
      await setTestRunners(ctx!.alepha, machine, {
        lanes: { write: 2, read: 1, chat: 1 },
      });
      await scheduler.schedule();
    });

    await orchestrator.cancel(ctx.projectId, run.id, ctx.owner);

    expect(played()).toBe(true);
    const job = await ctx.probe.ciJobs.getById(waiting.id);
    expect(job.status).toBe("cancelled");
    expect(job.hostJobId).toBeTruthy();
    expect(await wasStopped(ctx, job.hostJobId!)).toBe(true);
  });

  it("stops a host job that was started for a job and never attached to it (#Q6417)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const run = await dispatchPair(ctx);
    const lost = run.jobs[0]!;
    await ctx.probe.ciJobs.updateById(lost.id, { hostJobId: null as never });

    await orchestrator.cancel(ctx.projectId, run.id, ctx.owner);

    expect(await wasStopped(ctx, lost.hostJobId!)).toBe(true);
  });

  describe("queued jobs that can never start (#Q6748)", () => {
    /**
     * `count` runs of one queued job each, a year old, in `projectId`.
     */
    const queueOld = async (
      world: CodeRepoContext & { probe: OrchestratorProbe },
      projectId: number,
      count: number,
      job: { machine?: string } = {},
    ) => {
      const createdAt = world.alepha
        .inject(DateTimeProvider)
        .now()
        .subtract(1, "year")
        .toISOString();
      const [last] = await world.probe.runs.findMany({
        orderBy: [{ column: "runNumber", direction: "desc" }],
        limit: 1,
      });
      const first = (last?.runNumber ?? 0) + 1000;
      const runs = await world.probe.runs.createMany(
        Array.from({ length: count }, (_, i) => ({
          createdAt,
          projectId,
          repositoryId: world.repository.id,
          runNumber: first + i,
          pipelineSlug: "nightly",
          pipelineName: "Nightly",
          event: "schedule" as const,
          ref: "main",
          sha: "a".repeat(40),
          snapshot: {
            build: { ...job, steps: [{ name: "Run", run: "echo 1" }] },
          },
        })),
      );
      await world.probe.ciJobs.createMany(
        runs.map((run) => ({
          createdAt,
          runId: run.id,
          jobKey: "build",
          name: "build",
        })),
      );
    };

    const otherProject = async (
      world: CodeRepoContext & { probe: OrchestratorProbe },
    ) =>
      (
        await world.probe.projects.create({
          title: "Acme",
          slug: `acme-${crypto.randomUUID().slice(0, 8)}`,
          createdBy: world.owner.id,
        } as never)
      ).id;

    it("hold back no other project's job, nor a later one of their own", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      // One project with no machine at all, and one naming a machine it lost.
      await queueOld(ctx, await otherProject(ctx), 600);
      await queueOld(ctx, ctx.projectId, 150, { machine: "gone" });

      const run = await dispatchPair(ctx);

      expect(run.jobs.map((job) => job.status)).toEqual(["running", "running"]);
    });

    it("cost a pass the same queries however many they are", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const world = ctx;
      const scheduler = world.alepha.inject(CiSchedulerService);
      const machine = await createTestMachine(world.alepha, {
        projectId: world.projectId,
        slug: "runner",
      });
      await setTestRunners(world.alepha, machine.id, {
        lanes: { write: 2, read: 1, chat: 1 },
      });
      const provider = world.probe.runs.provider as unknown as {
        measured: (...args: unknown[]) => unknown;
      };
      const measured = provider.measured;
      let queries = 0;
      provider.measured = function (this: unknown, ...args: unknown[]) {
        queries++;
        return measured.apply(this, args);
      };
      const pass = async () => {
        queries = 0;
        expect(await scheduler.schedule()).toBe(0);
        return queries;
      };

      await queueOld(world, world.projectId, 1, { machine: "gone" });
      const few = await pass();
      expect(few).toBeGreaterThan(0);

      await queueOld(world, world.projectId, 120, { machine: "gone" });
      for (let i = 0; i < 4; i++) {
        await queueOld(world, await otherProject(world), 40);
      }
      expect(await pass()).toBe(few);
    });
  });

  describe("the sweep repairs running jobs that do not run (#Q6417)", () => {
    const longAgo = (world: CodeRepoContext) =>
      world.alepha
        .inject(DateTimeProvider)
        .now()
        .subtract(10, "minutes")
        .toISOString();

    it("queues again a job whose host job was never started", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const scheduler = ctx.alepha.inject(CiSchedulerService);
      const run = await dispatchPair(ctx, 1);
      const waiting = run.jobs.find((job) => job.status === "queued")!;
      const machineId = run.jobs.find((job) => job.machineId)!.machineId!;

      // Just claimed: a dispatch may be under way.
      await ctx.probe.ciJobs.updateById(waiting.id, {
        status: "running",
        machineId,
        startedAt: ctx.alepha.inject(DateTimeProvider).now().toISOString(),
      });
      expect(await scheduler.repairRunning()).toBe(0);

      await ctx.probe.ciJobs.updateById(waiting.id, {
        startedAt: longAgo(ctx),
      });
      expect(await scheduler.repairRunning()).toBe(1);
      const job = await ctx.probe.ciJobs.getById(waiting.id);
      expect(job.status).toBe("queued");
      expect(job.machineId).toBeUndefined();
      expect(job.startedAt).toBeUndefined();
    });

    it("gives a job back the host job that was started for it", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const scheduler = ctx.alepha.inject(CiSchedulerService);
      const run = await dispatchPair(ctx);
      const lost = run.jobs[0]!;
      await ctx.probe.ciJobs.updateById(lost.id, {
        hostJobId: null as never,
        startedAt: longAgo(ctx),
      });

      expect(await scheduler.repairRunning()).toBe(1);
      const job = await ctx.probe.ciJobs.getById(lost.id);
      expect(job.status).toBe("running");
      expect(job.hostJobId).toBe(lost.hostJobId);
    });

    it("cancels a job with no host job once its run has ended, and keeps the run", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const scheduler = ctx.alepha.inject(CiSchedulerService);
      const run = await dispatchPair(ctx, 1);
      const waiting = run.jobs.find((job) => job.status === "queued")!;
      const endedAt = longAgo(ctx);
      await ctx.probe.ciJobs.updateById(waiting.id, {
        status: "running",
        startedAt: endedAt,
      });
      await ctx.probe.runs.updateById(run.id, { status: "failed", endedAt });

      expect(await scheduler.repairRunning()).toBe(1);
      expect((await ctx.probe.ciJobs.getById(waiting.id)).status).toBe(
        "cancelled",
      );
      const after = await ctx.probe.runs.getById(run.id);
      expect(after.status).toBe("failed");
      expect(after.endedAt).toBe(endedAt);
    });

    it("ends a job whose host job ended without it, and its run with it", async ({
      expect,
    }) => {
      ctx = await bootCiWorld();
      const scheduler = ctx.alepha.inject(CiSchedulerService);
      const run = await dispatchPair(ctx);
      const [one, two] = run.jobs;
      const endedAt = longAgo(ctx);
      for (const job of [one!, two!]) {
        await ctx.probe.ciJobs.updateById(job.id, { startedAt: endedAt });
      }
      await ctx.probe.hostJobs.updateById(one!.hostJobId!, {
        status: "succeeded",
        exitCode: 0,
        endedAt,
      });
      // Ended this very second: its end is being handled.
      await ctx.probe.hostJobs.updateById(two!.hostJobId!, {
        status: "failed",
        exitCode: 2,
        endedAt: ctx.alepha.inject(DateTimeProvider).now().toISOString(),
      });

      expect(await scheduler.repairRunning()).toBe(1);
      const first = await ctx.probe.ciJobs.getById(one!.id);
      expect(first.status).toBe("succeeded");
      expect(first.endedAt).toBe(endedAt);
      expect((await ctx.probe.runs.getById(run.id)).status).toBe("running");

      await ctx.probe.hostJobs.updateById(two!.hostJobId!, { endedAt });
      expect(await scheduler.repairRunning()).toBe(1);
      const second = await ctx.probe.ciJobs.getById(two!.id);
      expect(second.status).toBe("failed");
      expect(second.exitCode).toBe(2);
      expect((await ctx.probe.runs.getById(run.id)).status).toBe("failed");
    });
  });

  it("emits workflow_run.failed once on parallel job completion and omits hostJobId on failedOnly reruns (#Q5728)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    await connectRepo(ctx);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const pushes = ctx.alepha.inject(ForgePushWebhookService);

    const sha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const machine = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "par-runner",
      version: "1.3.0",
    });
    await setTestRunners(ctx.alepha, machine.id, {
      lanes: { write: 4, read: 1, chat: 1 },
    });

    await pipelines.create(
      ctx.projectId,
      {
        slug: "par",
        name: "Parallel",
        triggers: { push: { branches: ["main"] } },
        jobs: {
          a: { steps: [{ name: "A", run: "echo a" }] },
          b: { steps: [{ name: "B", run: "echo b" }] },
        },
      },
      ctx.owner,
    );

    const notifications: WorkflowRunChange[] = [];
    const origNotify = pushes.notifyWorkflowRun.bind(pushes);
    pushes.notifyWorkflowRun = async (change: WorkflowRunChange) => {
      notifications.push(change);
      return origNotify(change);
    };

    try {
      await orchestrator.onPush(
        ctx.repository,
        [
          {
            oldId: "0".repeat(40),
            newId: sha,
            ref: "refs/heads/main",
          },
        ],
        ctx.owner,
      );
      await ciDispatched(ctx.alepha);
      const runs = await orchestrator.listRuns(ctx.projectId, {});
      expect(runs).toHaveLength(1);
      const detail = await orchestrator.getRun(ctx.projectId, runs[0]!.id);
      const jobA = detail.jobs.find((j) => j.jobKey === "a")!;
      const jobB = detail.jobs.find((j) => j.jobKey === "b")!;
      expect(jobA.status).toBe("running");
      expect(jobB.status).toBe("running");

      // Finish both parallel jobs concurrently: A succeeds, B fails.
      const hostA = await ctx.probe.hostJobs.getById(jobA.hostJobId!);
      const hostB = await ctx.probe.hostJobs.getById(jobB.hostJobId!);
      await Promise.all([
        finishHostJob(ctx, hostA.id, "done"),
        finishHostJob(ctx, hostB.id, "failed", { reason: "boom" }),
      ]);

      expect(notifications).toHaveLength(1);
      expect(notifications[0]?.conclusion).toBe("failure");

      // failedOnly rerun must NOT duplicate job A's hostJobId onto the new run.
      const rerun = await orchestrator.rerun(
        ctx.projectId,
        detail.id,
        { failedOnly: true },
        ctx.owner,
      );
      const rerunA = rerun.jobs.find((j) => j.jobKey === "a")!;
      const rerunB = rerun.jobs.find((j) => j.jobKey === "b")!;
      expect(rerunA.status).toBe("succeeded");
      expect(rerunA.hostJobId).toBeNull();
      expect(rerunB.status).toBe("running");

      const targets = await orchestrator.ciRunTargetsForJobs([hostA.id]);
      expect(targets.get(hostA.id)).toEqual({ runId: detail.id });

      // Rerun audit resourceId uses `${pipelineSlug}#${runNumber}` (no repo slug prefix, #Q5730).
      const rerunAudits = await ctx.alepha
        .inject(AuditService)
        .find({ type: "ci", action: "rerun" });
      expect(rerunAudits.content[0]?.resourceId).toBe(
        `${rerun.pipelineSlug}#${rerun.runNumber}`,
      );
    } finally {
      pushes.notifyWorkflowRun = origNotify;
    }
  });

  it("lazily ensures the default Lore Git repository in CiPipelineService and CiOrchestratorService (#Q5730)", async ({
    expect,
  }) => {
    ctx = await bootCiWorld();
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const gitRepos = ctx.alepha.inject(GitRepositoryService);

    // Remove the existing code_repositories row to simulate a project that
    // enabled Build before #Q5629 auto-created the default repo.
    await gitRepos.deleteAll(ctx.projectId);
    expect(await gitRepos.findByProject(ctx.projectId)).toBeUndefined();

    // CiPipelineService.list lazily creates the default repo instead of throwing 404.
    expect(await pipelines.list(ctx.projectId)).toEqual([]);
    const createdByPipelines = await gitRepos.findByProject(ctx.projectId);
    expect(createdByPipelines).toBeTruthy();

    // Delete again and verify CiOrchestratorService.listRuns also lazily ensures it.
    await gitRepos.deleteAll(ctx.projectId);
    expect(await gitRepos.findByProject(ctx.projectId)).toBeUndefined();
    expect(await orchestrator.listRuns(ctx.projectId, {})).toEqual([]);
    expect(await gitRepos.findByProject(ctx.projectId)).toBeTruthy();
  });
});
