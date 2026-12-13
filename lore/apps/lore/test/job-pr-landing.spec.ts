import { generateKeyPairSync } from "node:crypto";

import {
  AgentJobs,
  type AgentJobRequest,
  GitHubDeliveryService,
  GitHubTransport,
  GitHubWebhookSignature,
  HostJobController,
  JobPullRequestLander,
  ProjectController,
} from "@lore/core/api";
import {
  githubDeliveries,
  hostJobs,
  machines,
  projectRepositories,
  projects,
  pullRequests,
} from "@lore/core/schemas";
import { MemoryGitHubTransport } from "@lore/core/testing";
import { quests } from "@lore/plan/schemas";
import { AgentRunPreamble } from "@lore/prompts/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  deliveries = $repository(githubDeliveries);
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  projects = $repository(projects);
  quests = $repository(quests);
  machines = $repository(machines);
  jobs = $repository(hostJobs);
}

/**
 * The agent job port, as a spec sees it: every request recorded, and a
 * running job row written for it, so the lander counts its follow-ups.
 */
class RecordingAgentJobs extends AgentJobs {
  public readonly started: AgentJobRequest[] = [];
  public machineId?: string;
  /**
   * What `start` throws instead, as the real port does with no Agent host
   * or Prompts off.
   */
  public refusal?: Error;
  protected readonly rows = $repository(hostJobs);

  override async start(request: AgentJobRequest) {
    if (this.refusal) throw this.refusal;
    this.started.push(request);
    const row = await this.rows.create({
      projectId: request.projectId,
      machineId: this.machineId!,
      kind: "agent",
      status: "running",
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: request.source!.branch! },
      },
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      queuedAt: new Date().toISOString(),
    });
    return { id: row.id } as never;
  }
}

const SECRET = "webhook-secret";
const HEAD = "a".repeat(40);

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const REPO = {
  id: 101,
  full_name: "acme/web",
  name: "web",
  owner: { login: "acme" },
};

/**
 * Lore lands the pull requests its agent jobs leave open (#Q4690), driven
 * by signed deliveries over HTTP and GitHub's scripted answers.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-job-pr-landing-spec",
      GITHUB_APP_ID: "4242",
      GITHUB_APP_SLUG: "lore-acme",
      GITHUB_APP_CLIENT_ID: "Iv1.acme",
      GITHUB_APP_CLIENT_SECRET: "client-secret",
      GITHUB_APP_WEBHOOK_SECRET: SECRET,
      GITHUB_APP_PRIVATE_KEY: pkcs1,
    },
  });
  alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
  alepha.with({ provide: AgentJobs, use: RecordingAgentJobs });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.inject(TestEntityRepositories);
  const rows = alepha.inject(Rows);
  const lander = alepha.inject(JobPullRequestLander);
  await alepha.start();

  const project = await createTestProject(alepha, {
    title: "Acme web",
    capabilities: [{ key: "plan" }, { key: "prompts" }],
  });
  await rows.repositories.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    installationId: 7,
    repositoryId: 101,
    owner: "acme",
    name: "web",
    defaultBranch: "main",
    connectedBy: project.createdBy,
    connectedAt: "2026-11-28T10:00:00.000Z",
  });
  const quest5 = await createTestQuest(alepha, project, { shortId: 5 });
  const machine = await rows.machines.create({
    projectId: project.id,
    createdBy: project.createdBy!,
    slug: "nfo1",
  });
  const agentJobs = alepha.inject(RecordingAgentJobs);
  agentJobs.machineId = machine.id;

  const github = alepha.inject(MemoryGitHubTransport);
  github.on("POST", /^\/app\/installations\/7\/access_tokens$/, {
    status: 201,
    json: {
      token: "ghs_team",
      expires_at: "2099-01-01T00:00:00Z",
      permissions: {},
    },
  });
  github.on("GET", /^\/repos\/acme\/web\/collaborators\/([^/]+)\/permission$/, {
    json: { permission: "write", role_name: "write" },
  });
  github.on("GET", /^\/users\/lore-acme\[bot\]$/, {
    json: { id: 123456, login: "lore-acme[bot]" },
  });
  // GitHub's own view of each pull request, as a spec sets it.
  const live = new Map<number, Record<string, unknown>>();
  github.on("GET", /^\/repos\/acme\/web\/pulls\/(\d+)$/, (_request, match) => ({
    json: live.get(Number(match[1])) ?? {},
  }));
  github.on("PUT", /^\/repos\/acme\/web\/pulls\/(\d+)\/merge$/, {
    json: { merged: true, sha: "f".repeat(40) },
  });

  const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
  const signer = alepha.inject(GitHubWebhookSignature);
  let n = 0;
  const deliver = async (event: string, payload: Record<string, unknown>) => {
    const body = JSON.stringify({
      installation: { id: 7 },
      repository: REPO,
      ...payload,
    });
    const delivery = `d-${++n}`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": delivery,
        "x-hub-signature-256": await signer.sign(body, SECRET),
      },
      body,
    });
    if (response.status !== 202) {
      throw new Error(`Delivery refused: ${response.status}`);
    }
    await alepha.inject(GitHubDeliveryService).handle(delivery);
    for (let i = 0; i < 200; i++) {
      const [row] = await rows.deliveries.findMany({
        where: { id: { eq: delivery } },
      });
      if (row && row.status !== "pending" && row.status !== "handling") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const pr = (over: Record<string, unknown> = {}) => ({
    id: 9001,
    number: 118,
    title: "Fix the login redirect (#Q5)",
    body: "",
    state: "open",
    draft: false,
    merged: false,
    html_url: "https://github.com/acme/web/pull/118",
    user: { login: "lore-acme[bot]", id: 123456 },
    head: { ref: "lore/q5", sha: HEAD, repo: { id: 101 } },
    base: { ref: "main" },
    ...over,
  });
  /**
   * A pull request opened, with its checks green, as GitHub reports it.
   */
  const open = async (
    over: Record<string, unknown> = {},
    mergeable = "clean",
  ) => {
    const data = pr(over);
    live.set(data.number as number, { ...data, mergeable_state: mergeable });
    await deliver("pull_request", { action: "opened", pull_request: data });
    await deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 77,
        head_sha: (data.head as { sha: string }).sha,
        status: "completed",
        conclusion: "success",
      },
    });
  };
  const job = (
    status: "running" | "succeeded" | "failed" | "cancelled",
    branch = "lore/q5",
  ) =>
    rows.jobs.create({
      projectId: project.id,
      machineId: machine.id,
      kind: "agent",
      status,
      startedBy: project.createdBy!,
      input: { timeoutSeconds: 600, source: { mode: "write", branch } },
      queuedAt: new Date().toISOString(),
      ...(status === "running" ? {} : { endedAt: new Date().toISOString() }),
    });
  const merges = () =>
    github.sent("PUT", /^\/repos\/acme\/web\/pulls\/\d+\/merge$/);
  return {
    alepha,
    rows,
    lander,
    project,
    quest5,
    github,
    live,
    deliver,
    pr,
    open,
    job,
    merges,
    agentJobs,
  };
};

describe("Lore lands a job's pull request (#Q4690)", () => {
  it("rebase-merges a job's pull request once it is ready, green and clean, at the sha it checked", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/repos/acme/web/pulls/118/merge");
    expect(JSON.parse(sent[0]!.body as string)).toEqual({
      merge_method: "rebase",
      sha: HEAD,
    });
  });

  it("waits while the job still runs, and lands it on the sweep once it ended", async ({
    expect,
  }) => {
    const ctx = await setup();
    const running = await ctx.job("running");
    await ctx.open();
    expect(ctx.merges()).toHaveLength(0);
    await ctx.rows.jobs.updateById(running.id, {
      status: "succeeded",
      endedAt: new Date().toISOString(),
    });
    const counts = await ctx.lander.sweep();
    expect(counts.merged).toBe(1);
    expect(ctx.merges()).toHaveLength(1);
  });

  it("never merges a person's pull request, a draft, one with a red check or one GitHub does not call clean", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    // A person's branch, no job behind it.
    await ctx.open({
      id: 9002,
      number: 119,
      html_url: "https://github.com/acme/web/pull/119",
      user: { login: "alice", id: 555 },
      head: { ref: "fix/login", sha: "b".repeat(40), repo: { id: 101 } },
    });
    // A branch named like a job's that no job of the project worked.
    await ctx.open({
      id: 9003,
      number: 120,
      html_url: "https://github.com/acme/web/pull/120",
      head: {
        ref: "lore/job-deadbeef",
        sha: "c".repeat(40),
        repo: { id: 101 },
      },
    });
    // A fork naming its branch like the job's.
    await ctx.open({
      id: 9004,
      number: 121,
      html_url: "https://github.com/acme/web/pull/121",
      head: { ref: "lore/q5", sha: "d".repeat(40), repo: { id: 999 } },
    });
    // The job's own, still a draft, then blocked.
    await ctx.open({ draft: true });
    expect(ctx.merges()).toHaveLength(0);
    ctx.live.set(118, { ...ctx.pr(), mergeable_state: "blocked" });
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ctx.pr(),
    });
    expect(await ctx.lander.sweep()).toMatchObject({ merged: 0 });
    expect(ctx.merges()).toHaveLength(0);
    // A red check keeps it open, for Needs you.
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 78,
        head_sha: HEAD,
        status: "completed",
        conclusion: "failure",
      },
    });
    ctx.live.set(118, { ...ctx.pr(), mergeable_state: "clean" });
    expect(await ctx.lander.sweep()).toMatchObject({
      merged: 0,
      "kept-open": 1,
    });
    expect(ctx.merges()).toHaveLength(0);
  });

  it("never merges the pull request of a job that failed or was cancelled", async ({
    expect,
  }) => {
    const ctx = await setup();
    const failed = await ctx.job("failed");
    await ctx.open();
    expect(ctx.merges()).toHaveLength(0);
    await ctx.rows.jobs.updateById(failed.id, { status: "cancelled" });
    expect(await ctx.lander.sweep()).toMatchObject({
      merged: 0,
      "kept-open": 1,
    });
    expect(ctx.merges()).toHaveLength(0);
  });

  it("tells a write job how the project's pull requests land, above its prompt", async ({
    expect,
  }) => {
    const ctx = await setup();
    const preamble = ctx.alepha.inject(AgentRunPreamble);
    const write = {
      mode: "write" as const,
      branch: "lore/q5",
    };
    expect(preamble.render(write, "https://github.com/acme/web")).toContain(
      "Lore lands this project's job pull requests too",
    );
    expect(
      preamble.render(write, "https://github.com/acme/web", "review"),
    ).toContain("Never merge it and never turn on auto-merge");
    expect(
      preamble.render(write, "https://github.com/acme/web", "github"),
    ).toContain("If the repository refuses it, never merge it yourself");
    // A read job opens no pull request.
    expect(
      preamble.render({ mode: "read" }, "https://github.com/acme/web"),
    ).not.toContain("pull requests land");
  });

  it("merges nothing under the GitHub auto-merge and leave-for-review policies", async ({
    expect,
  }) => {
    const ctx = await setup();
    const controller = ctx.alepha.inject(ProjectController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: "review" } },
      { user },
    );
    await ctx.job("succeeded");
    await ctx.open();
    expect(ctx.merges()).toHaveLength(0);
    await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: "github" } },
      { user },
    );
    expect(await ctx.lander.sweep()).toMatchObject({ merged: 0 });
    expect(ctx.merges()).toHaveLength(0);
    // Back to the default, stored as no value: Lore merges.
    const reset = await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: null } },
      { user },
    );
    expect(reset.jobMergePolicy).toBeUndefined();
    expect(await ctx.lander.sweep()).toMatchObject({ merged: 1 });
  });

  it("starts a follow-up job that rebases a conflicting pull request, three at most, then keeps it open", async ({
    expect,
  }) => {
    const ctx = await setup();
    const started = ctx.agentJobs.started;
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    expect(ctx.merges()).toHaveLength(0);
    expect(started).toHaveLength(1);
    const request = started[0]!;
    expect(request).toMatchObject({
      projectId: ctx.project.id,
      source: { mode: "write", branch: "lore/q5" },
      subjectType: JobPullRequestLander.SUBJECT,
      startedBy: ctx.project.createdBy,
    });
    expect(request.prompt).toContain("rebase it onto the latest `origin/main`");
    expect(request.prompt).toContain("--force-with-lease");
    expect(request.prompt).toContain("Do not merge it");
    // The state the lander read is kept, for Needs you.
    const [stored] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 118 } },
    });
    expect(stored?.mergeableState).toBe("dirty");
    // While it runs, nothing more starts.
    await ctx.lander.sweep();
    expect(started).toHaveLength(1);
    // Each round ends still dirty: the third is the last.
    for (let round = 2; round <= 4; round++) {
      const followUps = await ctx.rows.jobs.findMany({
        where: { subjectType: { eq: JobPullRequestLander.SUBJECT } },
      });
      for (const it of followUps) {
        await ctx.rows.jobs.updateById(it.id, {
          status: "succeeded",
          endedAt: new Date().toISOString(),
        });
      }
      await ctx.lander.sweep();
    }
    expect(started).toHaveLength(3);
    expect(await ctx.lander.sweep()).toMatchObject({ "kept-open": 1 });
  });

  it("records on the quest the commit main received from a merge Lore made", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    expect(ctx.merges()).toHaveLength(1);
    // GitHub's push to main after the App's rebase merge.
    await ctx.deliver("push", {
      ref: "refs/heads/main",
      sender: { login: "lore-acme[bot]" },
      commits: [{ id: "f".repeat(40), message: "fix: the login redirect #Q5" }],
    });
    const quest = await ctx.rows.quests.findById(ctx.quest5.id);
    expect(quest!.commits).toEqual([
      expect.objectContaining({ sha: "f".repeat(40) }),
    ]);
  });
});

describe("Land the PR, by hand from the job's page (#Q4696)", () => {
  /**
   * A job's pull request whose checks went red after its job succeeded:
   * the case Lore keeps open on its own.
   */
  const red = async () => {
    const ctx = await setup();
    const ended = await ctx.job("succeeded");
    const data = ctx.pr();
    ctx.live.set(118, { ...data, mergeable_state: "unstable" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    await ctx.deliver("check_run", {
      action: "completed",
      check_run: {
        id: 5,
        name: "test",
        head_sha: HEAD,
        status: "completed",
        conclusion: "failure",
        check_suite: { id: 78 },
      },
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 78,
        head_sha: HEAD,
        status: "completed",
        conclusion: "failure",
      },
    });
    const controller = ctx.alepha.inject(HostJobController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    const land = (number: number, note?: string, jobId = ended.id) =>
      controller.landJobPullRequest.run(
        { params: { jobId, number }, body: note ? { note } : {} },
        { user },
      );
    return { ...ctx, ended, controller, user, land };
  };

  it("starts a follow-up on the pull request's branch that reads the red checks, with the member's note, and leaves the merge to Lore", async ({
    expect,
  }) => {
    const ctx = await red();
    expect(ctx.merges()).toHaveLength(0);
    // Red, Lore keeps it open on its own: nothing started.
    expect(ctx.agentJobs.started).toHaveLength(0);

    const answer = await ctx.land(
      118,
      "ignore the fee tiers spec, it is red on main too",
    );
    expect(ctx.agentJobs.started).toHaveLength(1);
    const request = ctx.agentJobs.started[0]!;
    expect(request).toMatchObject({
      projectId: ctx.project.id,
      source: { mode: "write", branch: "lore/q5" },
      lane: "write",
      workspace: "land-118",
      subjectType: JobPullRequestLander.SUBJECT,
      startedBy: ctx.project.createdBy,
      timeoutSeconds: 3_600,
    });
    expect(request.prompt).toContain(
      "> ignore the fee tiers spec, it is red on main too",
    );
    expect(request.prompt).toContain("gh pr checks 118");
    expect(request.prompt).toContain("gh run rerun");
    expect(request.prompt).toContain("red on `main` too");
    expect(request.prompt).toContain("rebase it onto the latest `origin/main`");
    expect(request.prompt).toContain(
      "Lore merges it once every check is green",
    );
    expect(request.prompt).toContain("round 1 of 3");

    // The job's page links to the follow-up instead of offering it again.
    const job = await ctx.controller.getJob.run(
      { params: { jobId: ctx.ended.id } },
      { user: ctx.user },
    );
    expect(job.landing).toEqual([{ number: 118, jobId: answer.jobId }]);
    await expect(ctx.land(118)).rejects.toThrow(
      "A follow-up job is already landing pull request #118",
    );
    expect(ctx.agentJobs.started).toHaveLength(1);
  });

  it("tells a project that leaves its pull requests for review to stop at green", async ({
    expect,
  }) => {
    const ctx = await red();
    await ctx.alepha
      .inject(ProjectController)
      .updateProjectById.run(
        { params: { id: ctx.project.id }, body: { jobMergePolicy: "review" } },
        { user: ctx.user },
      );
    await ctx.land(118);
    const prompt = ctx.agentJobs.started[0]!.prompt;
    expect(prompt).toContain("stop once every check is green");
    expect(prompt).not.toContain("The member who started this run adds");
  });

  it("refuses with the reason: not the job's pull request, a job still running, follow-ups spent, no Agent host", async ({
    expect,
  }) => {
    const ctx = await red();
    await expect(ctx.land(119)).rejects.toThrow(
      "Pull request #119 is not this job's",
    );
    const running = await ctx.job("running");
    await expect(ctx.land(118, undefined, running.id)).rejects.toThrow(
      "still running",
    );
    // Another job of the shared lore/q5 branch at work: it lands its own,
    // and the ended job's page links to it instead.
    await expect(ctx.land(118)).rejects.toThrow(
      "A job is still working on lore/q5",
    );
    const page = await ctx.controller.getJob.run(
      { params: { jobId: ctx.ended.id } },
      { user: ctx.user },
    );
    expect(page.landing).toEqual([{ number: 118, jobId: running.id }]);
    await ctx.rows.jobs.deleteById(running.id);

    ctx.agentJobs.refusal = new Error(
      "This project has no Agent host: make one of its hosts an Agent host first",
    );
    await expect(ctx.land(118)).rejects.toThrow("no Agent host");
    ctx.agentJobs.refusal = undefined;

    for (let round = 1; round <= 3; round++) {
      await ctx.land(118);
      const followUps = await ctx.rows.jobs.findMany({
        where: { subjectType: { eq: JobPullRequestLander.SUBJECT } },
      });
      for (const it of followUps) {
        await ctx.rows.jobs.updateById(it.id, {
          status: "succeeded",
          endedAt: new Date().toISOString(),
        });
      }
    }
    expect(ctx.agentJobs.started).toHaveLength(3);
    await expect(ctx.land(118)).rejects.toThrow("already had 3 follow-up jobs");
  });
});

describe("Land the PR by its number, from the MCP and the CLI (#Q5087)", () => {
  it("finds the job of the pull request's branch and starts the same follow-up, refusing a pull request no job left open", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    const data = ctx.pr();
    ctx.live.set(118, { ...data, mergeable_state: "dirty" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    ctx.agentJobs.started.length = 0;
    await ctx.rows.jobs.deleteMany({
      subjectType: { eq: JobPullRequestLander.SUBJECT },
    });
    const controller = ctx.alepha.inject(HostJobController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    const land = (number: number, note?: string) =>
      controller.landProjectPullRequest.run(
        {
          params: { projectId: ctx.project.id, number },
          body: note ? { note } : {},
        },
        { user },
      );

    await expect(land(119)).rejects.toThrow(
      "Pull request #119 is not a job's pull request left open",
    );
    const answer = await land(118, "the conflict is in the fee tiers");
    expect(answer.jobId).toBeTruthy();
    expect(ctx.agentJobs.started).toHaveLength(1);
    expect(ctx.agentJobs.started[0]).toMatchObject({
      projectId: ctx.project.id,
      source: { mode: "write", branch: "lore/q5" },
      workspace: "land-118",
      subjectType: JobPullRequestLander.SUBJECT,
      startedBy: ctx.project.createdBy,
    });
    expect(ctx.agentJobs.started[0]!.prompt).toContain(
      "> the conflict is in the fee tiers",
    );
  });
});
