import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CodePullRequestService,
  GitRepositoryService,
  LocalGitBackend,
  LoreCodeForgeProvider,
} from "@lore/build/api";
import {
  JobPullRequestLander,
  LandingBatchService,
  ProjectController,
  ProjectRepositoryService,
  PullRequestStateService,
} from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { EpicWorkflowService } from "@lore/plan/api";
import { epics, quests } from "@lore/plan/schemas";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import { GitHistory } from "../../../packages/@lore/build/test/fixtures/codeRepo.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import {
  TestEntityRepositories,
  createTestEpic,
  createTestQuest,
} from "./fixtures/entities.ts";

class LanderProbe {
  public readonly projects = $repository(projects);
  public readonly quests = $repository(quests);
  public readonly epics = $repository(epics);
}

describe("Lore PR Lander integration (#Q5443)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function bootFixture() {
    const dir = mkdtempSync(join(tmpdir(), "lore-pr-lander-"));
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    bootLore(alepha);
    const probe = alepha.inject(LanderProbe);
    alepha.inject(TestEntityRepositories);
    await alepha.start();
    cleanups.push(async () => {
      await alepha.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
    const faker = alepha.inject(FakeProvider);
    const makeUser = async () => {
      const fake = faker.generate(
        z.object({ username: z.string(), email: z.email() }),
      );
      const created = await alepha
        .inject(AdminUserController)
        .createUser.fetch(
          { body: { ...fake, roles: ["user"] } },
          { user: adminUser },
        );
      return { id: created.data.id, roles: created.data.roles };
    };
    const owner = await makeUser();
    const reviewer = await makeUser();

    const project = await alepha.inject(ProjectController).createProject.fetch(
      {
        body: {
          title: `Lander ${crypto.randomUUID().slice(0, 8)}`,
          capabilities: [{ key: "plan" }, { key: "build" }, { key: "prompts" }],
        },
      },
      { user: owner },
    );
    const projectId = project.data.id;
    const projectSlug = project.data.slug!;

    const repo = await alepha.inject(GitRepositoryService).create({
      projectId,
      slug: "app",
      createdBy: owner.id,
    });
    const origin = alepha.inject(ServerProvider).hostname;
    const forge = alepha.inject(LoreCodeForgeProvider);
    const repoInfo = await forge.getProjectRepository(
      projectId,
      { id: repo.id },
      { baseUrl: origin },
    );
    const projectRepos = alepha.inject(ProjectRepositoryService);
    await projectRepos.connectAccountless({
      projectId,
      user: owner,
      provider: "lore",
      baseUrl: origin,
      repository: repoInfo,
      cloneUrl: `${origin}/${projectSlug}/${repo.slug}.git`,
    });
    const connection = (await projectRepos.connectionOf(projectId))!;

    const backend = alepha.inject(LocalGitBackend);
    const history = new GitHistory(
      join(dir, "work"),
      backend.pathOf(repo.backendRef),
    );
    history.commit("init", { "README.md": "hello\n" });
    history.git("push", "--quiet", history.remote, "main");

    return {
      alepha,
      probe,
      owner,
      reviewer,
      project: project.data,
      projectId,
      repo,
      connection,
      origin,
      forge,
      backend,
      history,
      prs: alepha.inject(CodePullRequestService),
      prStates: alepha.inject(PullRequestStateService),
      lander: alepha.inject(JobPullRequestLander),
      batches: alepha.inject(LandingBatchService),
      epicWorkflow: alepha.inject(EpicWorkflowService),
    };
  }

  it("lands single Lore PRs with checks: none or passing, gates on pending/failing/changes_requested, and falls back under github policy", async ({
    expect,
  }) => {
    const ctx = await bootFixture();
    const quest = await createTestQuest(ctx.alepha, ctx.project as any, {
      title: "Ship lone PR",
    });

    // 1. Clean PR with zero commit statuses (checks: "none") lands via FF.
    ctx.history.checkout("-b", "feat/one");
    const sha1 = ctx.history.commit(`feat: finish #Q${quest.shortId}`, {
      "one.ts": "export const one = 1;\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/one");

    const pr1 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: `Finish #Q${quest.shortId}`,
        headRef: "feat/one",
      },
      { baseUrl: ctx.origin },
    );
    expect(pr1.checks).toBe("none");

    // Mark quest landing as if completed while PR #1 is open.
    const now = new Date().toISOString();
    await ctx.probe.quests.updateById(quest.id, {
      completedAt: now,
      completedBy: ctx.owner.id,
      landingAt: now,
    });

    const land1 = await ctx.lander.land(ctx.projectId);
    expect(land1.outcome).toBe("merged");

    const pr1After = await ctx.prs.get(ctx.repo, pr1.number);
    expect(pr1After.state).toBe("merged");
    expect(pr1After.mergeStrategy).toBe("ff");
    expect(pr1After.mergeCommitSha).toBe(sha1);
    expect(
      await ctx.backend.resolve(ctx.repo.backendRef, "refs/heads/main"),
    ).toBe(sha1);

    const questAfter = await ctx.probe.quests.findById(quest.id);
    expect(questAfter?.landingAt).toBeUndefined();
    expect(questAfter?.commits?.some((c) => c.sha === sha1)).toBe(true);

    // 2. Checks & review gating on PR #2.
    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", sha1);
    ctx.history.checkout("-b", "feat/two");
    const sha2 = ctx.history.commit("feat: gated PR", {
      "two.ts": "export const two = 2;\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/two");

    const pr2 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: "Gated PR",
        headRef: "feat/two",
      },
      { baseUrl: ctx.origin },
    );

    // Pending status waits (no merge).
    await ctx.prs.setStatus(ctx.repo, sha2, ctx.owner, {
      context: "ci/verify",
      state: "pending",
    });
    const pendingRes = await ctx.lander.land(ctx.projectId);
    expect(pendingRes.outcome).toBe("waiting");
    expect((await ctx.prs.get(ctx.repo, pr2.number)).state).toBe("open");

    // Failing status does not auto-merge directly (attempts landing work, fails cleanly with no host).
    await ctx.prs.setStatus(ctx.repo, sha2, ctx.owner, {
      context: "ci/verify",
      state: "failing",
    });
    const failingRes = await ctx.lander.land(ctx.projectId);
    expect(failingRes.outcome).not.toBe("merged");
    expect((await ctx.prs.get(ctx.repo, pr2.number)).state).toBe("open");

    // Passing status + changes_requested review blocks landing.
    await ctx.prs.setStatus(ctx.repo, sha2, ctx.owner, {
      context: "ci/verify",
      state: "passing",
    });
    await ctx.prs.createReview(ctx.repo, pr2.number, ctx.reviewer, {
      state: "changes_requested",
      body: "Please tighten edge case",
    });
    const blockedRes = await ctx.lander.land(ctx.projectId);
    expect(blockedRes.outcome).toBe("nothing");
    expect((await ctx.prs.get(ctx.repo, pr2.number)).state).toBe("open");

    const pr2StateRow = await ctx.prStates.byNumber(ctx.connection, pr2.number);
    const blockedIncludeRes = await ctx.lander.land(ctx.projectId, {
      include: pr2StateRow!.id,
    });
    expect(blockedIncludeRes.outcome).toBe("nothing");
    await expect(
      ctx.lander.landPullRequestByHand({
        projectId: ctx.projectId,
        number: pr2.number,
      }),
    ).rejects.toThrow(/changes requested/i);
    expect((await ctx.prs.get(ctx.repo, pr2.number)).state).toBe("open");

    // Reviewer approves -> Lander merges PR #2.
    await ctx.prs.createReview(ctx.repo, pr2.number, ctx.reviewer, {
      state: "approved",
      body: "Looks good",
    });
    const approvedRes = await ctx.lander.land(ctx.projectId);
    expect(approvedRes.outcome).toBe("merged");
    expect((await ctx.prs.get(ctx.repo, pr2.number)).state).toBe("merged");

    // 3. jobMergePolicy: "github" falls through cleanly to direct Lore FF merge.
    await ctx.probe.projects.updateById(ctx.projectId, {
      jobMergePolicy: "github",
    });
    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", sha2);
    ctx.history.checkout("-b", "feat/three");
    const sha3 = ctx.history.commit("feat: github policy fallback", {
      "three.ts": "export const three = 3;\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/three");

    const pr3 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: "GitHub policy fallback",
        headRef: "feat/three",
      },
      { baseUrl: ctx.origin },
    );
    const fallbackRes = await ctx.lander.land(ctx.projectId);
    expect(fallbackRes.outcome).toBe("merged");
    expect((await ctx.prs.get(ctx.repo, pr3.number)).mergeCommitSha).toBe(sha3);
  });

  it("lands a multi-PR batch, completes quests/epic, records commit trail, closes/comments sources, and deletes merged lore/* branches", async ({
    expect,
  }) => {
    const ctx = await bootFixture();
    const epic = await createTestEpic(ctx.alepha, ctx.project as any, {
      title: "Batch epic",
      status: "landing",
    });
    const q1 = await createTestQuest(ctx.alepha, ctx.project as any, {
      title: "Quest one",
      epicId: epic.id,
    });
    const q2 = await createTestQuest(ctx.alepha, ctx.project as any, {
      title: "Quest two",
      epicId: epic.id,
    });
    const q3 = await createTestQuest(ctx.alepha, ctx.project as any, {
      title: "Skipped quest",
    });

    const baseSha = (await ctx.backend.resolve(
      ctx.repo.backendRef,
      "refs/heads/main",
    ))!;

    // Push 3 job branches.
    ctx.history.checkout("-b", `lore/q${q1.shortId}`);
    ctx.history.commit(`feat: first #Q${q1.shortId}`, {
      "a.ts": "export const a = 1;\n",
    });
    ctx.history.git(
      "push",
      "--quiet",
      ctx.history.remote,
      `lore/q${q1.shortId}`,
    );

    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", baseSha);
    ctx.history.checkout("-b", `lore/q${q2.shortId}`);
    ctx.history.commit(`feat: second #Q${q2.shortId}`, {
      "b.ts": "export const b = 2;\n",
    });
    ctx.history.git(
      "push",
      "--quiet",
      ctx.history.remote,
      `lore/q${q2.shortId}`,
    );

    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", baseSha);
    ctx.history.checkout("-b", `lore/q${q3.shortId}`);
    ctx.history.commit(`feat: skipped #Q${q3.shortId}`, {
      "c.ts": "export const c = 3;\n",
    });
    ctx.history.git(
      "push",
      "--quiet",
      ctx.history.remote,
      `lore/q${q3.shortId}`,
    );

    const pr1 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: `Work #Q${q1.shortId}`,
        headRef: `lore/q${q1.shortId}`,
      },
      { baseUrl: ctx.origin },
    );
    const pr2 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: `Work #Q${q2.shortId}`,
        headRef: `lore/q${q2.shortId}`,
      },
      { baseUrl: ctx.origin },
    );
    const pr3 = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: `Work #Q${q3.shortId}`,
        headRef: `lore/q${q3.shortId}`,
      },
      { baseUrl: ctx.origin },
    );

    const now = new Date().toISOString();
    for (const q of [q1, q2, q3]) {
      await ctx.probe.quests.updateById(q.id, {
        completedAt: now,
        completedBy: ctx.owner.id,
        landingAt: now,
      });
    }

    const row1 = (await ctx.prStates.byNumber(ctx.connection, pr1.number))!;
    const row2 = (await ctx.prStates.byNumber(ctx.connection, pr2.number))!;
    const row3 = (await ctx.prStates.byNumber(ctx.connection, pr3.number))!;

    const opened = await ctx.batches.open(ctx.projectId, [
      {
        pullRequestId: row1.id,
        headSha: row1.headSha,
        questIds: [q1.id],
        epicIds: [epic.id],
      },
      {
        pullRequestId: row2.id,
        headSha: row2.headSha,
        questIds: [q2.id],
        epicIds: [epic.id],
      },
      { pullRequestId: row3.id, headSha: row3.headSha, questIds: [q3.id] },
    ]);
    expect(opened).toBeDefined();
    await ctx.batches.skip(opened!.batch.id, row3.id, "Conflict in c.ts");

    // Simulate the landing job stacking q1 + q2 onto lore/land.
    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", baseSha);
    ctx.history.checkout("-b", "lore/land");
    const landedSha1 = ctx.history.commit(`feat: first #Q${q1.shortId}`, {
      "a.ts": "export const a = 1;\n",
    });
    const landedSha2 = ctx.history.commit(`feat: second #Q${q2.shortId}`, {
      "b.ts": "export const b = 2;\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "lore/land");

    // Set github policy to verify checkLanding does NOT lie "auto-merge" while pending.
    await ctx.probe.projects.updateById(ctx.projectId, {
      jobMergePolicy: "github",
    });
    await ctx.prs.setStatus(ctx.repo, landedSha2, ctx.owner, {
      context: "ci/verify",
      state: "pending",
    });

    const landingPr = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      {
        title: "Land batch",
        headRef: "lore/land",
      },
      { baseUrl: ctx.origin },
    );

    // Pending under github policy -> returns "waiting", not "auto-merge".
    expect(await ctx.lander.checkLanding(ctx.projectId)).toBe("waiting");

    // Request changes BEFORE checks pass, so passing checks still wait on review.
    await ctx.prs.createReview(ctx.repo, landingPr.number, ctx.reviewer, {
      state: "changes_requested",
      body: "Hold",
    });
    await ctx.prs.setStatus(ctx.repo, landedSha2, ctx.owner, {
      context: "ci/verify",
      state: "passing",
    });
    expect((await ctx.prs.get(ctx.repo, landingPr.number)).state).toBe("open");
    expect(await ctx.lander.checkLanding(ctx.projectId)).toBe("waiting");

    // Approving clears the review block and triggers reactive checkLanding -> merged!
    await ctx.prs.createReview(ctx.repo, landingPr.number, ctx.reviewer, {
      state: "approved",
      body: "Ship it",
    });

    const landingAfter = await ctx.prs.get(ctx.repo, landingPr.number);
    expect(landingAfter.state).toBe("merged");
    expect(
      await ctx.backend.resolve(ctx.repo.backendRef, "refs/heads/main"),
    ).toBe(landedSha2);

    const batchAfter = await ctx.batches.get(opened!.batch.id);
    expect(batchAfter?.batch.status).toBe("merged");

    // Linked quests completed & commit trail recorded; epic completed.
    const q1After = await ctx.probe.quests.findById(q1.id);
    const q2After = await ctx.probe.quests.findById(q2.id);
    const q3After = await ctx.probe.quests.findById(q3.id);
    const epicAfter = await ctx.probe.epics.findById(epic.id);
    expect(q1After?.landingAt).toBeUndefined();
    expect(q2After?.landingAt).toBeUndefined();
    expect(q3After?.landingAt).toBeDefined();
    expect(epicAfter?.status).toBe("completed");
    expect(q1After?.commits?.some((c) => c.sha === landedSha1)).toBe(true);
    expect(q2After?.commits?.some((c) => c.sha === landedSha2)).toBe(true);

    // Landed sources closed, commented on, and their lore/* branches deleted.
    const pr1After = await ctx.prs.get(ctx.repo, pr1.number);
    const pr2After = await ctx.prs.get(ctx.repo, pr2.number);
    const pr3After = await ctx.prs.get(ctx.repo, pr3.number);
    expect(pr1After.state).toBe("closed");
    expect(pr2After.state).toBe("closed");
    expect(pr3After.state).toBe("open");
    expect(
      pr1After.comments.some((c) =>
        c.body.includes(`Landed in #${landingPr.number}`),
      ),
    ).toBe(true);
    expect(
      pr2After.comments.some((c) =>
        c.body.includes(`Landed in #${landingPr.number}`),
      ),
    ).toBe(true);
    expect(
      await ctx.backend.resolve(
        ctx.repo.backendRef,
        `refs/heads/lore/q${q1.shortId}`,
      ),
    ).toBeUndefined();
    expect(
      await ctx.backend.resolve(
        ctx.repo.backendRef,
        `refs/heads/lore/q${q2.shortId}`,
      ),
    ).toBeUndefined();
    expect(
      await ctx.backend.resolve(
        ctx.repo.backendRef,
        `refs/heads/lore/q${q3.shortId}`,
      ),
    ).toBeDefined();

    // Idempotent deleteBranch on already-deleted branch succeeds.
    await expect(
      ctx.forge.deleteBranch(ctx.connection, `lore/q${q1.shortId}`),
    ).resolves.toBeUndefined();
  });

  it("reports behind/dirty mergeableState & compareCommits trees, refuses behind rebase merges, and supports squash merges", async ({
    expect,
  }) => {
    const ctx = await bootFixture();
    const initSha = (await ctx.backend.resolve(
      ctx.repo.backendRef,
      "refs/heads/main",
    ))!;

    // Branch 1: clean 3-way merge, behind main.
    ctx.history.checkout("-b", "feat/behind");
    const behindSha = ctx.history.commit("feat: behind branch", {
      "feature.ts": "export const f = 1;\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/behind");

    // Branch 2: conflicts with main on README.md.
    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", initSha);
    ctx.history.checkout("-b", "feat/conflict");
    const conflictSha = ctx.history.commit("feat: conflict branch", {
      "README.md": "conflict from branch\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/conflict");

    // Advance main on README.md.
    ctx.history.checkout("main");
    ctx.history.git("reset", "--hard", initSha);
    ctx.history.commit("chore: advance main", {
      "README.md": "advanced on main\n",
    });
    ctx.history.git("push", "--quiet", ctx.history.remote, "main");

    const prBehind = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      { title: "Behind PR", headRef: "feat/behind" },
      { baseUrl: ctx.origin },
    );
    const prConflict = await ctx.prs.create(
      ctx.repo,
      ctx.owner,
      { title: "Conflict PR", headRef: "feat/conflict" },
      { baseUrl: ctx.origin },
    );

    const freshBehind = await ctx.forge.getPullRequest(
      ctx.connection,
      prBehind.number,
    );
    const freshConflict = await ctx.forge.getPullRequest(
      ctx.connection,
      prConflict.number,
    );
    expect(freshBehind?.mergeableState).toBe("behind");
    expect(freshConflict?.mergeableState).toBe("dirty");

    const compared = await ctx.forge.compareCommits(
      ctx.connection,
      "main",
      behindSha,
    );
    expect(compared.aheadBy).toBe(1);
    expect(compared.behindBy).toBe(1);
    expect(compared.baseTreeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(compared.headTreeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(compared.mergeBaseTreeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(compared.baseTreeSha).not.toBe(compared.headTreeSha);

    // listPullRequests returns open + draft for "open".
    const openList = await ctx.forge.listPullRequests(ctx.connection, {
      state: "open",
    });
    expect(openList.map((it) => it.number).sort((a, b) => a - b)).toEqual([
      prBehind.number,
      prConflict.number,
    ]);

    // method: "rebase" maps to FF and refuses behind heads so Lander rebases via batch.
    const refusedBehind = await ctx.forge.mergePullRequest(
      ctx.connection,
      prBehind.number,
      {
        sha: behindSha,
        method: "rebase",
      },
    );
    expect(refusedBehind.status).toBe("refused");

    // Wrong expectedHeadSha is refused.
    const refusedWrongSha = await ctx.forge.mergePullRequest(
      ctx.connection,
      prBehind.number,
      {
        sha: initSha,
        method: "squash",
      },
    );
    expect(refusedWrongSha.status).toBe("refused");

    // Conflicting squash merge is refused.
    const refusedConflict = await ctx.forge.mergePullRequest(
      ctx.connection,
      prConflict.number,
      {
        sha: conflictSha,
        method: "squash",
      },
    );
    expect(refusedConflict.status).toBe("refused");

    // Clean behind PR succeeds with method: "squash".
    const squashed = await ctx.forge.mergePullRequest(
      ctx.connection,
      prBehind.number,
      {
        sha: behindSha,
        method: "squash",
      },
    );
    expect(squashed.status).toBe("merged");
    expect(squashed.status === "merged" ? squashed.sha : undefined).toMatch(
      /^[0-9a-f]{40}$/,
    );
  });
});
