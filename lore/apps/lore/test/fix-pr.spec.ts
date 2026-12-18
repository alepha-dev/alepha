import {
  CodeForgeRegistry,
  HostJobController,
  JobPullRequestLander,
  LandingBatchService,
  ProjectStatusBarController,
  PromptRegistry,
} from "@lore/core/api";
import { CoreTestEntities, createTestMember } from "@lore/core/testing";
import { JobPullRequestAttention } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Built-in `fix-pr` prompt, `prepareFixPr` refusals and context, HTTP trigger
 * `fixProjectPullRequest`, status-bar flags, job-page `fixing` state, and
 * Needs You attention actions (#Q5545).
 */
describe("fix-pr built-in prompt and PR repair actions (#Q5545)", () => {
  let w: AutomationWorld;
  let jobs: HostJobController;
  let statusBar: ProjectStatusBarController;
  let batches: LandingBatchService;
  let attention: JobPullRequestAttention;

  beforeEach(async () => {
    w = await automationWorld();
    jobs = w.alepha.inject(HostJobController);
    statusBar = w.alepha.inject(ProjectStatusBarController);
    batches = w.alepha.inject(LandingBatchService);
    attention = w.alepha.inject(JobPullRequestAttention);
  }, 30_000);

  afterEach(async () => {
    await w?.stop();
  });

  const connectRepo = async () => {
    await w.entities.projects.updateById(w.projectId, {
      repositoryUrl: "https://github.com/acme/web",
    });
    return await w.repos.repositories.create({
      projectId: w.projectId,
      codeProvider: "github",
      baseUrl: "https://github.com",
      installationId: 42,
      repositoryId: 101,
      owner: "acme",
      name: "web",
      fullPath: "acme/web",
      defaultBranch: "main",
      connectedBy: w.owner.id,
      connectedAt: "2026-12-01T10:00:00.000Z",
    });
  };

  const createPr = async (
    over: Partial<Parameters<typeof w.repos.pullRequests.create>[0]> = {},
  ) => {
    const number = over.number ?? 669;
    return await w.repos.pullRequests.create({
      projectId: w.projectId,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 101,
      repository: "acme/web",
      externalId: 9000 + number,
      number,
      title: `PR #${number} runtime rules`,
      url: `https://github.com/acme/web/pull/${number}`,
      headRef: `lore/job-pr-${number}`,
      baseRef: "main",
      headSha: "a".repeat(40),
      state: "open",
      checks: "failing",
      review: "none",
      mergeableState: "dirty",
      failingChecks: [
        { id: 1, name: "lore-e2e", url: "https://github.com/acme/web/runs/1" },
        { id: 2, name: "lore-e2e", url: "https://github.com/acme/web/runs/2" },
        {
          id: 3,
          name: "lore-checks",
          url: "https://github.com/acme/web/runs/3",
        },
      ],
      ...over,
    });
  };

  const project = () =>
    w.entities.projects.getOne({ where: { id: { eq: w.projectId } } });

  it("checks out pr.headRef natively, appends PR context and skip reason, and starts via fixProjectPullRequest", async ({
    expect,
  }) => {
    await connectRepo();
    const pr = await createPr();
    const opened = await batches.open(w.projectId, [
      { pullRequestId: pr.id, headSha: pr.headSha, questIds: [] },
    ]);
    await batches.skip(
      opened!.batch.id,
      pr.id,
      "conflicts in migrations and 4 E2E failures",
    );
    await batches.end(opened!.batch.id, "merged");

    const started = await jobs.fixProjectPullRequest.run(
      { params: { projectId: w.projectId, number: pr.number } },
      { user: w.owner },
    );
    const created = await w.repos.jobs.getOne({
      where: { id: { eq: started.jobId } },
    });

    expect(created).toMatchObject({
      prompt: "fix-pr",
      status: "running",
      args: [
        {
          name: "pullRequest",
          type: "pullRequest",
          value: String(pr.number),
        },
      ],
    });
    expect(created.input.source).toEqual({
      mode: "write",
      branch: pr.headRef,
    });
    expect(created.input.workspace).toBe(`fix-pr-${pr.number}`);
    expect(created.input.timeoutSeconds).toBe(14_400);
    expect(created.input.prompt).toContain("## Pull request context");
    expect(created.input.prompt).toContain(`\`${pr.headRef}\` → \`main\``);
    expect(created.input.prompt).toContain("mergeable: `dirty`");
    expect(created.input.prompt).toContain(
      "Failing checks: lore-e2e, lore-checks",
    );
    expect(created.input.prompt).toContain(
      "Landing skip reason: conflicts in migrations and 4 E2E failures",
    );

    // A second fix-pr for the same PR is refused while the first is in flight.
    await expect(
      jobs.fixProjectPullRequest.run(
        { params: { projectId: w.projectId, number: pr.number } },
        { user: w.owner },
      ),
    ).rejects.toThrow("already running");
  });

  it("refuses upfront when unconnected, unknown, closed/merged, fork, non-default base, lore/land, busy branch, or workflows", async ({
    expect,
  }) => {
    const prompt = w.alepha.inject(PromptRegistry).get("fix-pr")!;
    const prepare = (number: number) =>
      prompt.prepare!({
        projectId: w.projectId,
        startedBy: w.owner.id,
        prompt: {} as never,
        text: prompt.text,
        items: [
          {
            arg: { name: "pullRequest", type: "pullRequest" },
            value: String(number),
            item: { fields: { number } },
          },
        ],
        options: {},
        cause: { kind: "hand" },
        source: { mode: "write" },
      });

    // No connected repository
    await expect(prepare(10)).rejects.toThrow("not connected to a repository");

    await connectRepo();

    // Unknown PR
    await expect(prepare(999)).rejects.toThrow("not one Lore knows");

    // Merged and closed PRs
    await createPr({ number: 11, state: "merged" });
    await expect(prepare(11)).rejects.toThrow("is merged");
    await createPr({ number: 12, state: "closed" });
    await expect(prepare(12)).rejects.toThrow("is closed");

    // Landing PR (lore/land)
    await createPr({ number: 13, headRef: "lore/land" });
    await expect(prepare(13)).rejects.toThrow("landing pull request");

    // Fork PR
    await createPr({ number: 14, headRef: "someone:feat/fork" });
    await expect(prepare(14)).rejects.toThrow("comes from a fork");

    // Non-default target branch
    await createPr({ number: 15, baseRef: "release/1.x" });
    await expect(prepare(15)).rejects.toThrow("targets release/1.x");

    // Active write job already queued/running on pr.headRef
    await createPr({ number: 16, headRef: "lore/job-busy" });
    await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "running",
      input: {
        prompt: "working",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: "lore/job-busy" },
      },
      queuedAt: "2026-12-01T10:00:00.000Z",
    });
    await expect(prepare(16)).rejects.toThrow(
      "already queued or running on branch lore/job-busy",
    );

    // Modifies .github/workflows/*: allowed when workflows: write is granted,
    // refused when the installation lacks workflows: write (#Q5570).
    await createPr({ number: 17, workflows: true });
    const wfPlan = await prepare(17);
    expect(wfPlan.source).toEqual({ mode: "write", branch: "lore/job-pr-17" });
    const githubForge = w.alepha.inject(CodeForgeRegistry).require("github");
    const restoreCanWriteWorkflows = githubForge.canWriteWorkflows;
    githubForge.canWriteWorkflows = async () => false;
    try {
      await expect(prepare(17)).rejects.toThrow("modifies .github/workflows/");
    } finally {
      githubForge.canWriteWorkflows = restoreCanWriteWorkflows;
    }

    // Currently held by an open landing batch
    const batchedPr = await createPr({ number: 18, headRef: "lore/job-18" });
    await batches.open(w.projectId, [
      { pullRequestId: batchedPr.id, headSha: batchedPr.headSha, questIds: [] },
    ]);
    await expect(prepare(18)).rejects.toThrow("open landing batch");
  });

  it("blocks lander and manual Land on non-lore/* branches while fix-pr runs, supports pull/<n>/head jobs, and gates Needs You by quest:update", async ({
    expect,
  }) => {
    await connectRepo();
    const lander = w.alepha.inject(JobPullRequestLander);

    // Non-lore/* member PR with active fix-pr: excluded from lander ready() and refused by Land.
    const memberPr = await createPr({
      number: 301,
      headRef: "feat/member-branch",
      checks: "passing",
      mergeableState: "dirty",
    });
    const fixStarted = await jobs.fixProjectPullRequest.run(
      { params: { projectId: w.projectId, number: memberPr.number } },
      { user: w.owner },
    );
    expect(
      (await lander.ready(w.projectId)).map((it) => it.row.number),
    ).not.toContain(301);
    await expect(
      jobs.landProjectPullRequest.run(
        { params: { projectId: w.projectId, number: 301 }, body: {} },
        { user: w.owner },
      ),
    ).rejects.toThrow("still working on feat/member-branch");

    // Status bar hides canLand while fix-pr is active on #301.
    const bar = await statusBar.getProjectStatusBar.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const bar301 = bar.pullRequests?.items.find((it) => it.number === 301);
    expect(bar301?.fixJobId).toBe(fixStarted.jobId);
    expect(bar301?.canLand).toBe(false);

    // A review-pr job using source.ref = "pull/301/head" still resolves fixing + skipped on getJob.
    const opened = await batches.open(w.projectId, [
      { pullRequestId: memberPr.id, headSha: memberPr.headSha, questIds: [] },
    ]);
    await batches.skip(opened!.batch.id, memberPr.id, "conflicts");
    await batches.end(opened!.batch.id, "merged");
    const reviewJob = await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "succeeded",
      prompt: "review-pr",
      input: {
        prompt: "Review PR #301",
        timeoutSeconds: 1800,
        source: { mode: "read", ref: "pull/301/head" },
      },
      queuedAt: "2026-12-01T09:00:00.000Z",
      endedAt: "2026-12-01T10:00:00.000Z",
    });
    const reviewView = await jobs.getJob.run(
      { params: { jobId: reviewJob.id } },
      { user: w.owner },
    );
    expect(reviewView.fixing).toEqual([
      {
        number: 301,
        jobId: fixStarted.jobId,
        sessionRoomId: expect.any(String),
      },
    ]);
    expect(reviewView.pullRequests?.[0]?.skipped).toBe(true);
    expect(reviewView.defaultBranch).toBe("main");

    // Needs You omits Fix PR action for a viewer lacking quest:update.
    const proj = await project();
    const skippedPr = await createPr({
      number: 302,
      headRef: "lore/job-302",
      checks: "failing",
      mergeableState: "dirty",
    });
    await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "succeeded",
      input: {
        prompt: "work",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: skippedPr.headRef },
      },
      queuedAt: "2026-12-01T09:00:00.000Z",
      endedAt: "2026-12-01T10:00:00.000Z",
    });
    const b2 = await batches.open(w.projectId, [
      {
        pullRequestId: skippedPr.id,
        headSha: skippedPr.headSha,
        questIds: [],
      },
    ]);
    await batches.skip(b2!.batch.id, skippedPr.id, "failing");
    await batches.end(b2!.batch.id, "merged");
    const viewerUser = await CoreTestEntities.of(w.alepha).users.create({});
    const viewer = await createTestMember(w.alepha, proj, viewerUser.id, {
      rank: "viewer",
    });
    const attViewer = await attention.read(proj, undefined, viewer.userId);
    expect(
      attViewer.items.find((it) => it.row.id === "#302")?.row.action,
    ).toBeUndefined();
    const attOwner = await attention.read(proj, undefined, w.owner.id);
    expect(
      attOwner.items.find((it) => it.row.id === "#302")?.row.action,
    ).toMatchObject({ kind: "fixPr", number: 302 });
  });

  it("exposes Fix PR state in status bar, job detail (fixing + skipped), and Needs You attention", async ({
    expect,
  }) => {
    await connectRepo();

    const skippedPr = await createPr({
      number: 201,
      headRef: "lore/job-201",
      checks: "passing",
      mergeableState: "clean",
    });
    const dirtyPr = await createPr({
      number: 202,
      headRef: "feat/conflict",
      checks: "passing",
      mergeableState: "dirty",
    });
    const cleanPr = await createPr({
      number: 203,
      headRef: "feat/clean",
      checks: "passing",
      mergeableState: "clean",
    });
    const wfPr = await createPr({
      number: 204,
      headRef: "feat/wf",
      checks: "failing",
      mergeableState: "clean",
      workflows: true,
    });
    const forkPr = await createPr({
      number: 205,
      headRef: "contributor:patch",
      checks: "failing",
      mergeableState: "clean",
    });
    const draftPr = await createPr({
      number: 206,
      headRef: "feat/draft",
      state: "draft",
      checks: "failing",
      mergeableState: "dirty",
    });

    // Skip #201 via a landing batch and link an ended job to it.
    const endedJob = await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "succeeded",
      input: {
        prompt: "work",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: skippedPr.headRef },
      },
      queuedAt: "2026-12-01T09:00:00.000Z",
      endedAt: "2026-12-01T10:00:00.000Z",
    });
    const opened = await batches.open(w.projectId, [
      {
        pullRequestId: skippedPr.id,
        headSha: skippedPr.headSha,
        questIds: [],
      },
    ]);
    await batches.skip(opened!.batch.id, skippedPr.id, "rebase conflict");
    await batches.end(opened!.batch.id, "merged");

    // Status bar before starting fix-pr
    const bar = await statusBar.getProjectStatusBar.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const byNum = new Map(
      (bar.pullRequests?.items ?? []).map((it) => [it.number, it]),
    );
    expect(byNum.get(201)).toMatchObject({ skipped: true, canFix: true });
    expect(byNum.get(202)).toMatchObject({ canFix: true });
    expect(byNum.get(203)?.canFix).toBeUndefined();
    expect(byNum.get(203)?.fixDisabledReason).toBeUndefined();
    // With workflows: write granted, #204 is fixable and landable (#Q5570).
    expect(byNum.get(204)?.canFix).toBe(true);
    expect(byNum.get(204)?.canLand).toBe(true);
    expect(byNum.get(204)?.fixDisabledReason).toBeUndefined();
    expect(byNum.get(205)?.canFix).toBeUndefined();
    expect(byNum.get(205)?.fixDisabledReason).toBe("fork");
    expect(byNum.get(206)?.canFix).toBeUndefined();
    expect(byNum.get(206)?.fixDisabledReason).toBeUndefined();
    expect(dirtyPr.number).toBe(202);
    expect(cleanPr.number).toBe(203);
    expect(wfPr.number).toBe(204);
    expect(forkPr.number).toBe(205);
    expect(draftPr.number).toBe(206);

    // When the installation lacks workflows: write, status bar disables #204
    // with reason "workflows", job detail sets workflowsBlocked, and Needs You
    // omits Fix PR for #204.
    const wfJob = await w.repos.jobs.create({
      projectId: w.projectId,
      machineId: w.machineId,
      kind: "agent",
      status: "succeeded",
      input: {
        prompt: "work",
        timeoutSeconds: 1800,
        source: { mode: "write", branch: wfPr.headRef },
      },
      queuedAt: "2026-12-01T09:00:00.000Z",
      endedAt: "2026-12-01T10:00:00.000Z",
    });
    const wfJobPermitted = await jobs.getJob.run(
      { params: { jobId: wfJob.id } },
      { user: w.owner },
    );
    expect(wfJobPermitted.workflowsBlocked).toBeUndefined();

    const githubForge = w.alepha.inject(CodeForgeRegistry).require("github");
    const restoreCanWriteWorkflows = githubForge.canWriteWorkflows;
    githubForge.canWriteWorkflows = async () => false;
    try {
      const barBlocked = await statusBar.getProjectStatusBar.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
      const blocked204 = barBlocked.pullRequests?.items.find(
        (it) => it.number === 204,
      );
      expect(blocked204?.canFix).toBeUndefined();
      expect(blocked204?.canLand).toBe(false);
      expect(blocked204?.fixDisabledReason).toBe("workflows");

      const wfJobBlocked = await jobs.getJob.run(
        { params: { jobId: wfJob.id } },
        { user: w.owner },
      );
      expect(wfJobBlocked.workflowsBlocked).toBe(true);

      const attBlocked = await attention.read(await project());
      const att204Blocked = attBlocked.items.find((it) => it.row.id === "#204");
      expect(att204Blocked?.row.action).toBeUndefined();
    } finally {
      githubForge.canWriteWorkflows = restoreCanWriteWorkflows;
    }

    // Job detail before starting fix-pr reports skipped: true and no fixing job
    const jobBefore = await jobs.getJob.run(
      { params: { jobId: endedJob.id } },
      { user: w.owner },
    );
    expect(jobBefore.pullRequests?.[0]).toMatchObject({
      number: 201,
      skipped: true,
    });
    expect(jobBefore.fixing).toBeUndefined();

    // Needs You attention includes Fix PR action for #201 (skipped)
    const proj = await project();
    const attBefore = await attention.read(proj);
    const att201 = attBefore.items.find((it) => it.row.id === "#201");
    expect(att201?.row.action).toEqual({
      kind: "fixPr",
      projectId: w.projectId,
      number: 201,
      projectSlug: proj.slug,
    });

    // Start fix-pr on #201
    const started = await jobs.fixProjectPullRequest.run(
      { params: { projectId: w.projectId, number: 201 } },
      { user: w.owner },
    );

    // Status bar now links to the active fix-pr job instead of offering Fix PR
    const barActive = await statusBar.getProjectStatusBar.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const item201 = barActive.pullRequests?.items.find(
      (it) => it.number === 201,
    );
    expect(item201?.fixJobId).toBe(started.jobId);
    expect(item201?.canFix).toBeUndefined();

    // Job detail reports `fixing` (and not `landing`) for the active fix-pr job
    const jobActive = await jobs.getJob.run(
      { params: { jobId: endedJob.id } },
      { user: w.owner },
    );
    expect(jobActive.fixing).toEqual([
      {
        number: 201,
        jobId: started.jobId,
        sessionRoomId: expect.any(String),
      },
    ]);
    expect(jobActive.landing).toBeUndefined();

    // While fix-pr runs natively on pr.headRef, Needs You clears #201 because
    // an agent job is actively working on its branch.
    const attActive = await attention.read(proj);
    expect(attActive.items.find((it) => it.row.id === "#201")).toBeUndefined();
  });
});
