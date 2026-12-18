import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  JobKeyService,
  ProjectController,
  ProjectMergeService,
  ProjectRepositoryService,
  type PullRequestChange,
  PullRequestStateService,
  type PushChange,
} from "@lore/core/api";
import { jobKeys, pullRequests } from "@lore/core/schemas";
import { ApiKeyController } from "alepha/api/keys";
import { $repository } from "alepha/orm";
import { ServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  CodeBrowserController,
  CodePullRequestController,
  CodePullRequestService,
  GitRepositoryService,
  LoreCodeForgeProvider,
  codeCommitStatuses,
  codePullRequestComments,
  codePullRequestReviews,
  codePullRequests,
} from "../src/api/index.ts";
import { bootCodeRepo } from "./fixtures/codeRepo.ts";

class PrProbe {
  public readonly pullRequests = $repository(pullRequests);
  public readonly jobKeys = $repository(jobKeys);
  public readonly codePullRequests = $repository(codePullRequests);
  public readonly comments = $repository(codePullRequestComments);
  public readonly reviews = $repository(codePullRequestReviews);
  public readonly statuses = $repository(codeCommitStatuses);
}

describe("Lore PR core (#Q5442)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  const setup = async (options?: { connect?: boolean }) => {
    const ctx = await bootCodeRepo({ probes: [PrProbe] });
    cleanups.push(ctx.stop);
    ctx.history.commit("initial commit", { "README.md": "# Hello\n" });
    ctx.history.push();
    const ctrl = ctx.alepha.inject(CodePullRequestController);
    const svc = ctx.alepha.inject(CodePullRequestService);
    const probe = ctx.alepha.inject(PrProbe);
    if (options?.connect) {
      const forge = ctx.alepha.inject(LoreCodeForgeProvider);
      const repos = ctx.alepha.inject(ProjectRepositoryService);
      const repoInfo = await forge.getProjectRepository(
        ctx.projectId,
        { id: ctx.repository.id },
        { baseUrl: "http://localhost" },
      );
      await repos.connectAccountless({
        projectId: ctx.projectId,
        user: ctx.owner,
        provider: "lore",
        baseUrl: "http://localhost",
        repository: repoInfo,
        cloneUrl: `http://localhost/${ctx.projectSlug}/${ctx.repository.slug}.git`,
      });
    }
    return { ctx, ctrl, svc, probe };
  };

  it("handles PR lifecycle, duplicate/empty guards, refs/pull/<n>/head, and permissions", async ({
    expect,
  }) => {
    const { ctx, ctrl } = await setup({ connect: true });
    const viewer = await ctx.addMember("viewer");

    // Refuses head === base.
    await expect(
      ctrl.createCodePullRequest.fetch(
        {
          params: { projectId: ctx.projectId, slug: ctx.repository.slug },
          body: { title: "Bad", headRef: "main", baseRef: "main" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/different/);

    // Branch with zero commits ahead is refused.
    ctx.history.checkout("-b", "empty-branch");
    ctx.history.push();
    await expect(
      ctrl.createCodePullRequest.fetch(
        {
          params: { projectId: ctx.projectId, slug: ctx.repository.slug },
          body: { title: "Empty", headRef: "empty-branch" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/no commits ahead/);

    // Create a feature commit and open a draft PR.
    const headSha = ctx.history.commit("feat: add widget", {
      "src/widget.ts": "export const widget = 1;\n",
    });
    ctx.history.push();

    // Viewer cannot create PRs.
    await expect(
      ctrl.createCodePullRequest.fetch(
        {
          params: { projectId: ctx.projectId, slug: ctx.repository.slug },
          body: { title: "Viewer PR", headRef: "empty-branch" },
        },
        { user: viewer },
      ),
    ).rejects.toThrow();

    const created = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: {
          title: "Add widget",
          body: "Implements widget.",
          headRef: "empty-branch",
          draft: true,
        },
      },
      { user: ctx.owner },
    );
    expect(created.data.number).toBe(1);
    expect(created.data.state).toBe("draft");
    expect(created.data.checks).toBe("none");
    expect(created.data.review).toBe("none");
    expect(created.data.mergeableState).toBe("clean");
    expect(created.data.headSha).toBe(headSha);

    // Server maintains refs/pull/1/head in the bare repository.
    const prRef = await ctx.backend.resolve(
      ctx.repository.backendRef,
      "refs/pull/1/head",
    );
    expect(prRef).toBe(headSha);

    // Duplicate open/draft PR for same headRef + baseRef is refused (409).
    await expect(
      ctrl.createCodePullRequest.fetch(
        {
          params: { projectId: ctx.projectId, slug: ctx.repository.slug },
          body: { title: "Dup", headRef: "empty-branch" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/already open/);

    // Viewer can read list & detail.
    const listed = await ctrl.listCodePullRequests.fetch(
      { params: { projectId: ctx.projectId, slug: ctx.repository.slug } },
      { user: viewer },
    );
    expect(listed.data.total).toBe(1);

    // Ready -> Draft -> Ready -> Close -> Reopen.
    const ready = await ctrl.setCodePullRequestReady.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: {},
      },
      { user: ctx.owner },
    );
    expect(ready.data.state).toBe("open");
    expect(ready.data.readyAt).toBeDefined();

    const backToDraft = await ctrl.setCodePullRequestReady.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { draft: true },
      },
      { user: ctx.owner },
    );
    expect(backToDraft.data.state).toBe("draft");

    const closed = await ctrl.closeCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: {},
      },
      { user: ctx.owner },
    );
    expect(closed.data.state).toBe("closed");

    const reopened = await ctrl.closeCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { reopen: true },
      },
      { user: ctx.owner },
    );
    expect(reopened.data.state).toBe("open");
  });

  it("supports inline comments, replies, resolve toggle, outdated badge, and review rollup", async ({
    expect,
  }) => {
    const { ctx, ctrl, probe } = await setup({ connect: true });
    const reviewer1 = await ctx.addMember("member");
    const reviewer2 = await ctx.addMember("member");

    ctx.history.checkout("-b", "feat/review");
    const sha1 = ctx.history.commit("feat: first", {
      "a.ts": "export const a = 1;\n",
    });
    ctx.history.push();

    await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "Review me", headRef: "feat/review" },
      },
      { user: ctx.owner },
    );

    // Inline comment + reply + resolve.
    const root = await ctrl.createCodePullRequestComment.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { body: "Rename `a`", path: "a.ts", side: "new", line: 1 },
      },
      { user: reviewer1 },
    );
    expect(root.data.outdated).toBe(false);
    expect(root.data.commitSha).toBe(sha1);

    const reply = await ctrl.createCodePullRequestComment.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { body: "Done!", parentId: root.data.id },
      },
      { user: ctx.owner },
    );
    expect(reply.data.parentId).toBe(root.data.id);
    expect(reply.data.path).toBe("a.ts");

    // Replying to a reply is refused.
    await expect(
      ctrl.createCodePullRequestComment.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 1,
          },
          body: { body: "Nested", parentId: reply.data.id },
        },
        { user: reviewer1 },
      ),
    ).rejects.toThrow(/root comment/);

    // Resolving a reply is refused; resolving root succeeds.
    await expect(
      ctrl.resolveCodePullRequestComment.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 1,
            commentId: reply.data.id,
          },
          body: { resolved: true },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/root/);

    const resolved = await ctrl.resolveCodePullRequestComment.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
          commentId: root.data.id,
        },
        body: { resolved: true },
      },
      { user: ctx.owner },
    );
    expect(resolved.data.resolvedAt).toBeDefined();

    // Self-approval and self-request-changes refused; commented allowed.
    await expect(
      ctrl.createCodePullRequestReview.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 1,
          },
          body: { state: "approved" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/own pull request/);

    await ctrl.createCodePullRequestReview.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { state: "commented", body: "Self note" },
      },
      { user: ctx.owner },
    );

    // Reviewer 1 approves -> approved.
    await ctrl.createCodePullRequestReview.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { state: "approved" },
      },
      { user: reviewer1 },
    );
    let coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.review).toBe("approved");

    // Reviewer 2 requests changes -> changes_requested beats approved.
    await ctrl.createCodePullRequestReview.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { state: "changes_requested", body: "Fix edge case" },
      },
      { user: reviewer2 },
    );
    coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.review).toBe("changes_requested");

    // Reviewer 2 later approves -> approved again; commented doesn't overwrite.
    await ctrl.createCodePullRequestReview.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { state: "approved" },
      },
      { user: reviewer2 },
    );
    await ctrl.createCodePullRequestReview.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: { state: "commented", body: "LGTM!" },
      },
      { user: reviewer2 },
    );
    const detail = await ctrl.getCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
      },
      { user: ctx.owner },
    );
    expect(detail.data.review).toBe("approved");
  });

  it("rolls up commit statuses (none/pending/passing/failing) and refuses job keys on setStatus and merge", async ({
    expect,
  }) => {
    const { ctx, ctrl, svc, probe } = await setup({ connect: true });
    ctx.history.checkout("-b", "feat/ci");
    const headSha = ctx.history.commit("feat: ci", { "ci.txt": "1\n" });
    ctx.history.push();

    await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "CI test", headRef: "feat/ci" },
      },
      { user: ctx.owner },
    );

    let coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.checks).toBe("none");

    // Pending status.
    await ctrl.setCodeCommitStatus.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          sha: headSha,
        },
        body: { context: "verify", state: "pending", description: "Running" },
      },
      { user: ctx.owner },
    );
    coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.checks).toBe("pending");

    // Failing beats pending/passing and populates failingChecks.
    await ctrl.setCodeCommitStatus.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          sha: headSha,
        },
        body: {
          context: "lint",
          state: "failing",
          targetUrl: "https://ci.example.app/1",
        },
      },
      { user: ctx.owner },
    );
    coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.checks).toBe("failing");
    expect(coreRow?.failingChecks).toHaveLength(1);
    expect(coreRow?.failingChecks?.[0]?.name).toBe("lint");

    // Upsert both to passing -> checks becomes passing.
    await ctrl.setCodeCommitStatus.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          sha: headSha,
        },
        body: { context: "verify", state: "passing" },
      },
      { user: ctx.owner },
    );
    await ctrl.setCodeCommitStatus.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          sha: headSha,
        },
        body: { context: "lint", state: "passing" },
      },
      { user: ctx.owner },
    );
    coreRow = await probe.pullRequests.findOne({
      where: { projectId: { eq: ctx.projectId }, number: { eq: 1 } },
    });
    expect(coreRow?.checks).toBe("passing");
    expect(coreRow?.failingChecks).toEqual([]);

    // Job key is refused on both setStatus and merge.
    const jobKeySvc = ctx.alepha.inject(JobKeyService);
    const jobId = crypto.randomUUID();
    await jobKeySvc.mint(
      {
        id: jobId,
        projectId: ctx.projectId,
        kind: "agent",
        startedBy: ctx.owner.id,
        input: { timeoutSeconds: 600 },
      } as any,
      {},
    );
    const jkRow = await probe.jobKeys.findOne({
      where: { jobId: { eq: jobId } },
    });
    const jobUser = {
      ...ctx.owner,
      credential: { type: "api-key", id: jkRow!.apiKeyId },
    };

    await expect(
      svc.setStatus(ctx.repository, headSha, jobUser as any, {
        context: "forged",
        state: "passing",
      }),
    ).rejects.toThrow(/agent job cannot set commit statuses/);

    await expect(
      svc.merge(ctx.repository, 1, jobUser as any, { strategy: "ff" }),
    ).rejects.toThrow(/agent job cannot merge pull requests/);
  });

  it("executes FF and squash merges under lock, detects conflicts, refuses behind FF, and emits push/PR notifications", async ({
    expect,
  }) => {
    const { ctx, ctrl } = await setup({ connect: true });
    const states = ctx.alepha.inject(PullRequestStateService);
    const prChanges: PullRequestChange[] = [];
    const pushChanges: PushChange[] = [];
    states.onPullRequest(async (change) => {
      prChanges.push(change);
    });
    states.onPush(async (change) => {
      pushChanges.push(change);
    });

    // PR 1: clean fast-forward merge.
    ctx.history.checkout("-b", "feat/ff");
    const ffSha = ctx.history.commit("feat: implement #Q1", {
      "ff.ts": "export const ff = true;\n",
    });
    ctx.history.push();

    await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: {
          title: "Implement widget (#Q1)",
          headRef: "feat/ff",
        },
      },
      { user: ctx.owner },
    );
    expect(prChanges.at(-1)?.actorId).toBe(ctx.owner.id);
    expect(prChanges.at(-1)?.action).toBe("opened");

    // Wrong expectedHeadSha is refused (409).
    await expect(
      ctrl.mergeCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 1,
          },
          body: {
            strategy: "ff",
            expectedHeadSha: "0".repeat(40),
          },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/head moved/);

    const ffResult = await ctrl.mergeCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 1,
        },
        body: {
          strategy: "ff",
          expectedHeadSha: ffSha,
          deleteBranch: true,
        },
      },
      { user: ctx.owner },
    );
    expect(ffResult.data.mergeCommitSha).toBe(ffSha);
    expect(ffResult.data.strategy).toBe("ff");
    expect(ffResult.data.branchDeleted).toBe(true);
    expect(ffResult.data.pullRequest.state).toBe("merged");

    // Reopening a merged PR is refused.
    await expect(
      ctrl.closeCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 1,
          },
          body: { reopen: true },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/merged/);

    // pushed() emitted with landed commits for commit trail sync!
    expect(pushChanges).toHaveLength(1);
    expect(pushChanges[0]?.ref).toBe("refs/heads/main");
    expect(pushChanges[0]?.commits.some((c) => c.sha === ffSha)).toBe(true);

    // PR 2: behind branch (non-conflicting) -> FF refused (409), squash succeeds!
    ctx.history.checkout("main");
    ctx.history.checkout("-b", "feat/squash");
    ctx.history.commit("wip 1", { "squash.ts": "export const s = 1;\n" });
    ctx.history.commit("wip 2", { "squash.ts": "export const s = 2;\n" });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/squash");

    const pr2 = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: {
          title: "Squash work #Q1",
          headRef: "feat/squash",
        },
      },
      { user: ctx.owner },
    );
    expect(pr2.data.mergeableState).toBe("behind");

    await expect(
      ctrl.mergeCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 2,
          },
          body: { strategy: "ff" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/behind/);

    const squashResult = await ctrl.mergeCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: 2,
        },
        body: { strategy: "squash" },
      },
      { user: ctx.owner },
    );
    expect(squashResult.data.strategy).toBe("squash");
    const squashCommit = await ctx.backend.commit(
      ctx.repository.backendRef,
      squashResult.data.mergeCommitSha,
    );
    expect(squashCommit?.subject).toBe("Squash work #Q1 (#2)");

    expect(pushChanges).toHaveLength(2);
    expect(pushChanges[1]?.commits[0]?.sha).toBe(
      squashResult.data.mergeCommitSha,
    );

    // PR 3: conflicting branch -> mergeableState dirty, squash fails with 409 naming file.
    ctx.history.checkout("main");
    ctx.history.checkout("-b", "feat/conflict");
    ctx.history.commit("conflict", { "ff.ts": "export const ff = false;\n" });
    ctx.history.git("push", "--quiet", ctx.history.remote, "feat/conflict");

    const pr3 = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "Conflict", headRef: "feat/conflict" },
      },
      { user: ctx.owner },
    );
    expect(pr3.data.mergeableState).toBe("dirty");

    await expect(
      ctrl.mergeCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: 3,
          },
          body: { strategy: "squash" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/ff\.ts/);
  });

  it("syncs PRs on HTTP push, refuses refs/pull/* client pushes, and auto-closes on branch delete", async ({
    expect,
  }) => {
    const { ctx, ctrl } = await setup({ connect: true });
    const server = ctx.alepha.inject(ServerProvider);
    const origin = server.hostname;
    const key = await ctx.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "git" } }, { user: ctx.owner });
    const httpUrl = `${origin.replace("://", `://lore:${key.data.token}@`)}/${ctx.projectSlug}/${ctx.repository.slug}.git`;

    const cloneDir = mkdtempSync(join(tmpdir(), "lore-pr-http-"));
    cleanups.push(async () => {
      rmSync(cloneDir, { recursive: true, force: true });
    });
    const git = async (...args: string[]) => {
      const { stdout } = await execFileAsync("git", args, {
        cwd: cloneDir,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: cloneDir,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_AUTHOR_NAME: "Ada",
          GIT_AUTHOR_EMAIL: "ada@example.com",
          GIT_COMMITTER_NAME: "Ada",
          GIT_COMMITTER_EMAIL: "ada@example.com",
        },
      });
      return stdout.trim();
    };

    await git("clone", "--quiet", httpUrl, ".");
    await git("checkout", "-b", "feat/http");
    writeFileSync(join(cloneDir, "f.txt"), "v1\n");
    await git("add", "-A");
    await git("commit", "-m", "v1");
    await git("push", "-u", "origin", "feat/http");

    // Client push to refs/pull/99/head is refused.
    await expect(
      git("push", "origin", "HEAD:refs/pull/99/head"),
    ).rejects.toThrow();

    const pr = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "HTTP sync", headRef: "feat/http" },
      },
      { user: ctx.owner },
    );

    // Inline comment on v1.
    await ctrl.createCodePullRequestComment.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: pr.data.number,
        },
        body: { body: "nit", path: "f.txt", side: "new", line: 1 },
      },
      { user: ctx.owner },
    );

    // Push v2 over HTTP -> updates headSha, refs/pull/<n>/head, marks inline comment outdated.
    writeFileSync(join(cloneDir, "f.txt"), "v2\n");
    await git("add", "-A");
    await git("commit", "-m", "v2");
    const sha2 = await git("rev-parse", "HEAD");
    await git("push", "origin", "feat/http");

    // Wait briefly for stream flush recorder.
    let updated = await ctrl.getCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: pr.data.number,
        },
      },
      { user: ctx.owner },
    );
    for (let i = 0; i < 20 && updated.data.headSha !== sha2; i++) {
      await new Promise((r) => setTimeout(r, 25));
      updated = await ctrl.getCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: pr.data.number,
          },
        },
        { user: ctx.owner },
      );
    }
    expect(updated.data.headSha).toBe(sha2);
    expect(updated.data.comments[0]?.outdated).toBe(true);
    expect(
      await ctx.backend.resolve(ctx.repository.backendRef, "refs/pull/1/head"),
    ).toBe(sha2);

    // Push to baseRef recomputes mergeableState on PR 1.
    await git("checkout", "main");
    writeFileSync(join(cloneDir, "other.txt"), "main change\n");
    await git("add", "-A");
    await git("commit", "-m", "main change");
    await git("push", "origin", "main");

    for (let i = 0; i < 20 && updated.data.mergeableState !== "behind"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      updated = await ctrl.getCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: pr.data.number,
          },
        },
        { user: ctx.owner },
      );
    }
    expect(updated.data.mergeableState).toBe("behind");

    // Delete head branch over HTTP -> auto-closes PR 1.
    await git("push", "origin", "--delete", "feat/http");
    for (let i = 0; i < 20 && updated.data.state !== "closed"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      updated = await ctrl.getCodePullRequest.fetch(
        {
          params: {
            projectId: ctx.projectId,
            slug: ctx.repository.slug,
            number: pr.data.number,
          },
        },
        { user: ctx.owner },
      );
    }
    expect(updated.data.state).toBe("closed");

    // UI branch deletion (CodeBrowserService.deleteBranch) also auto-closes PR 2.
    await git("checkout", "-b", "feat/ui-del");
    writeFileSync(join(cloneDir, "u.txt"), "u\n");
    await git("add", "-A");
    await git("commit", "-m", "ui del");
    await git("push", "origin", "feat/ui-del");

    const pr2 = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "UI branch delete", headRef: "feat/ui-del" },
      },
      { user: ctx.owner },
    );
    await ctx.alepha.inject(CodeBrowserController).deleteCodeBranch.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        query: { name: "feat/ui-del" },
      },
      { user: ctx.owner },
    );
    const afterUiDel = await ctrl.getCodePullRequest.fetch(
      {
        params: {
          projectId: ctx.projectId,
          slug: ctx.repository.slug,
          number: pr2.data.number,
        },
      },
      { user: ctx.owner },
    );
    expect(afterUiDel.data.state).toBe("closed");
  });

  it("moves code_pull_requests on project merge and cascades on repo delete", async ({
    expect,
  }) => {
    const { ctx, ctrl, probe } = await setup({ connect: false });
    ctx.history.checkout("-b", "feat/merge");
    ctx.history.commit("m", { "m.txt": "1\n" });
    ctx.history.push();

    const pr = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId: ctx.projectId, slug: ctx.repository.slug },
        body: { title: "Move me", headRef: "feat/merge" },
      },
      { user: ctx.owner },
    );
    // Unconnected repo does not mirror into core pull_requests.
    expect(
      await probe.pullRequests.findMany({
        where: { projectId: { eq: ctx.projectId } },
      }),
    ).toHaveLength(0);

    // Merge project into a target project -> code_pull_requests moves with repo.
    const target = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title: `Target ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "build" }],
          },
        },
        { user: ctx.owner },
      );
    await ctx.alepha
      .inject(ProjectMergeService)
      .merge(ctx.projectId, target.data.id);

    const moved = await probe.codePullRequests.findById(pr.data.id);
    expect(moved?.projectId).toBe(target.data.id);

    // Deleting the repo cascades PR rows.
    await ctx.alepha
      .inject(GitRepositoryService)
      .delete(target.data.id, ctx.repository.slug);
    expect(await probe.codePullRequests.findById(pr.data.id)).toBeUndefined();
  });
});
